import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { dayKey, mapLimit, maskSecrets } from './util.js';

const MAX_LINE = 64 * 1024 * 1024;
const has = (buf, s) => buf.includes(s);

/** Call onLine(Buffer) for each line without ever holding the whole file. Returns the number of lines that were too long. */
export async function eachLine(file, onLine) {
  let parts = [];
  let held = 0;
  let skipped = 0;
  const flush = (tail) => {
    if (held + tail.length > MAX_LINE) skipped++;
    else if (held + tail.length) onLine(parts.length ? Buffer.concat([...parts, tail]) : tail);
    parts = [];
    held = 0;
  };
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) {
    let from = 0;
    for (let nl; (nl = chunk.indexOf(10, from)) !== -1; from = nl + 1) flush(chunk.subarray(from, nl));
    if (from < chunk.length) {
      const rest = chunk.subarray(from);
      held += rest.length;
      if (held <= MAX_LINE) parts.push(rest);
      else parts = [];
    }
  }
  if (held) flush(Buffer.alloc(0));
  return skipped;
}

/**
 * Does a message read like "that went wrong"? A plain word check on the opening words, English only.
 * It is a hint, and the app says so. The text itself is never stored or shown.
 */
export function soundsLikeCorrection(text) {
  const t = String(text).trim().toLowerCase();
  if (/^no[, ]+(problem|worries|need|thanks|thank you|rush|issues?|changes?|idea|further)\b/.test(t)) return false;
  return /^(no\b|nope\b|wrong\b|incorrect\b|undo\b|revert\b|stop\b|not (what|like|that|right|quite)\b|(that|this|it)('s| is| was)? ?(not|wrong|incorrect|broken)\b|(that|this|it) (did|does)(n'?t| not) (work|help)|(did|does)(n'?t| not) work|still (not|broken|fail|wrong|the same)|you (missed|forgot|broke|ignored|didn'?t)|why did you\b|try again\b)/.test(t);
}

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
      : '';

/**
 * Was the call stopped before it started, by a permission rule, a hook, auto mode or a skill that only a person may start?
 * That says nothing about the tool, so it is neither a use nor an error. Being declined by the person is counted separately.
 */
const neverRan = (kind, said) =>
  (typeof kind === 'string' && !['user-rejected', 'cancelled'].includes(kind)) || /^(<tool_use_error>)?Skill \S+ cannot be used with Skill tool/.test(said);

const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Read one transcript. Everything but `title` and `talk` is counts and names. Those two hold text for the session
 * search: what was typed and answered, with likely secrets hidden, and never tool output. They stay out of the report.
 */
export async function readTranscript(file, { subagent = null } = {}) {
  const out = { session: null, cwd: null, first: null, last: null, prompts: [], runs: [], messages: [], tools: {}, listed: [], listing: null, bad: 0, title: null, talk: [], lastCwd: null, branch: null, prs: [], sub: !!subagent };
  const byId = new Map();
  const listed = new Set();
  let open = []; // runs since the last message from the person

  const endTurn = (mark) => {
    if (mark) for (const r of open) r[mark] = true;
    open = [];
  };
  const addRun = (run) => {
    out.runs.push(run);
    open.push(run);
    return run;
  };

  let named = false;
  const say = (who, text) => { if (!subagent) out.talk.push({ who, text: maskSecrets(text.slice(0, 20000)) }); };

  const onRow = (o) => {
    if (o.type === 'custom-title' || o.type === 'ai-title') {
      const t = o.customTitle ?? o.aiTitle;
      if (typeof t === 'string' && t && (o.type === 'custom-title' || !named)) out.title = maskSecrets(t.slice(0, 300));
      if (o.type === 'custom-title') named = !!t;
      return;
    }
    if (o.type === 'pr-link') {
      const url = String(o.prUrl ?? '');
      if (/^https:\/\/[^\s"'<>]+$/.test(url) && !out.prs.includes(url)) out.prs.push(url);
      return;
    }
    const ts = Date.parse(o.timestamp) || null;
    if (ts) {
      out.first = out.first === null ? ts : Math.min(out.first, ts);
      out.last = out.last === null ? ts : Math.max(out.last, ts);
    }
    if (typeof o.sessionId === 'string') out.session ??= o.sessionId;
    if (typeof o.cwd === 'string') {
      out.cwd ??= o.cwd;
      out.lastCwd = o.cwd;
    }
    if (typeof o.gitBranch === 'string' && o.gitBranch && o.gitBranch !== 'HEAD') out.branch = o.gitBranch;
    const side = !!subagent || !!o.isSidechain;

    if (o.type === 'attachment') {
      const names = o.attachment?.type === 'skill_listing' ? o.attachment.names : null;
      if (!Array.isArray(names)) return;
      for (const n of names) if (typeof n === 'string') listed.add(n.toLowerCase());
      // How long the list really was. Claude Code shortens it to fit, so adding up the skill files gives far too much.
      if (!side && o.attachment.isInitial !== false && typeof o.attachment.content === 'string') out.listing = { ts, chars: o.attachment.content.length, skills: names.length };
      return;
    }

    const content = o.message?.content;
    if (o.type === 'assistant') {
      const u = o.message?.usage;
      if (u && o.message.model !== '<synthetic>') {
        out.messages.push({
          id: o.message.id || o.uuid, ts, model: String(o.message.model || 'unknown'),
          out: num(u.output_tokens), in: num(u.input_tokens) + num(u.cache_creation_input_tokens), cached: num(u.cache_read_input_tokens),
          skill: typeof o.attributionSkill === 'string' ? o.attributionSkill.toLowerCase() : null,
          agent: typeof o.attributionAgent === 'string' ? o.attributionAgent.toLowerCase() : subagent,
        });
      }
      const answer = side ? '' : textOf(content).trim();
      if (answer) say('claude', answer);
      for (const b of Array.isArray(content) ? content : []) {
        if (b?.type !== 'tool_use' || typeof b.name !== 'string' || byId.has(b.id)) continue;
        const t = (out.tools[b.name] ??= { ids: [], errors: 0 });
        t.ids.push(b.id);
        const by = side ? 'subagent' : 'claude';
        let run = null;
        if (b.name === 'Skill') {
          const name = String(b.input?.skill ?? b.input?.command ?? '').replace(/^\//, '').toLowerCase();
          // Typing /name and Claude then opening the same skill in that turn is one use, not two.
          const typed = open.find((r) => r.by === 'you' && r.name === name && !r.merged);
          if (typed) typed.merged = true;
          else if (name) run = addRun({ kind: 'skill', name, id: b.id, ts, by });
        } else if (b.name === 'Agent' || b.name === 'Task') {
          run = addRun({ kind: 'agent', name: String(b.input?.subagent_type ?? 'general-purpose').toLowerCase(), id: b.id, ts, by });
        } else if (b.name.startsWith('mcp__')) {
          run = addRun({ kind: 'mcp', name: b.name.split('__')[1].toLowerCase(), id: b.id, ts, by });
        }
        byId.set(b.id, { run, tool: t });
      }
      return;
    }

    if (o.type !== 'user') return;
    let hadResult = false;
    for (const b of Array.isArray(content) ? content : []) {
      if (b?.type !== 'tool_result') continue;
      hadResult = true;
      const hit = byId.get(b.tool_use_id);
      if (!hit || !b.is_error) continue;
      const said = textOf(b.content);
      if (neverRan(o.toolDenialKind, said)) {
        if (hit.run) hit.run.blocked = true;
        continue;
      }
      const declined = /user (doesn't|does not) want to (proceed|take this action)|user rejected/i.test(said);
      if (!declined) hit.tool.errors++;
      if (hit.run) hit.run[declined ? 'declined' : 'failed'] = true;
    }
    const text = textOf(content).trim();
    if (text.startsWith('[Request interrupted by user')) return endTurn('interrupted');
    if (hadResult || side || o.isMeta || o.isCompactSummary || !text) return;

    const cmd = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(text);
    if (cmd) {
      endTurn();
      addRun({ kind: 'slash', name: cmd[1].toLowerCase(), id: o.uuid, ts, by: 'you' });
      out.prompts.push({ id: o.uuid, ts });
      say('you', `/${cmd[1]} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? ''}`.trim());
      return;
    }
    if (/^<(local-command|task-notification|system-reminder|bash-|user-memory)/.test(text)) return;
    out.prompts.push({ id: o.uuid, ts });
    say('you', text);
    endTurn(soundsLikeCorrection(text) ? 'corrected' : null);
  };

  const tooLong = await eachLine(file, (line) => {
    // Cheap check first: most of a transcript's bytes are rows this app has no use for.
    if (!has(line, '"type":"assistant"') && !has(line, '"type":"user"') && !has(line, '"skill_listing"') && !has(line, '"type":"ai-title"') && !has(line, '"type":"custom-title"') && !has(line, '"type":"pr-link"')) return;
    if (line.subarray(0, 24).toString('latin1').startsWith('{"type":"api-request')) return;
    let row;
    try {
      row = JSON.parse(line.toString('utf8'));
    } catch {
      out.bad++;
      return;
    }
    if (!row || typeof row !== 'object') return;
    try {
      onRow(row);
    } catch {
      out.bad++;
    }
  });
  out.bad += tooLong;
  out.runs = out.runs.filter((r) => !r.blocked);
  out.listed = [...listed];
  return out;
}

async function transcriptFiles(root) {
  const base = path.join(root, 'projects');
  const files = [];
  const walk = async (dir, depth) => {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 6 && !['memory', 'tool-results', 'mcp-tasks', 'connector-downloads'].includes(e.name)) await walk(abs, depth + 1);
      } else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const sub = path.relative(base, abs).split(path.sep).includes('subagents');
        // A file directly in projects/ or a sidecar log is not a transcript.
        if (depth >= 1 && (sub ? e.name.startsWith('agent-') : depth === 1)) files.push({ abs, sub });
      }
    }
  };
  await walk(base, 0);
  return files;
}

/** Slash commands from the prompt history. This record outlives the transcripts. */
async function readHistory(root) {
  const typed = {};
  let first = null;
  let count = 0;
  try {
    await eachLine(path.join(root, 'history.jsonl'), (line) => {
      let o;
      try {
        o = JSON.parse(line.toString('utf8'));
      } catch {
        return;
      }
      if (!o || typeof o !== 'object') return;
      count++;
      const ts = Number(o.timestamp) || null;
      if (ts && (first === null || ts < first)) first = ts;
      const m = /^\/([A-Za-z0-9][\w:.-]*)(?:\s|$)/.exec(String(o.display ?? ''));
      if (!m) return;
      const t = (typed[m[1].toLowerCase()] ??= { count: 0, last: null });
      t.count++;
      if (ts) t.last = Math.max(t.last ?? 0, ts);
    });
  } catch {
    return { found: false, typed: {}, first: null, count: 0 };
  }
  return { found: true, typed, first, count };
}

/** Read every transcript and combine the counts. `cache` lets a refresh skip files that did not change. */
export async function readUsage(root, { cache = new Map(), onProgress = () => {} } = {}) {
  const files = await transcriptFiles(root);
  let done = 0;
  let unreadable = 0;
  const parsed = await mapLimit(files, 4, async ({ abs, sub }) => {
    let result = null;
    try {
      const st = await fsp.stat(abs);
      const key = `${st.size}:${st.mtimeMs}`;
      const hit = cache.get(abs);
      if (hit?.key === key) result = hit.result;
      else {
        let subagent = null;
        if (sub) {
          const meta = await fsp.readFile(abs.replace(/\.jsonl$/, '.meta.json'), 'utf8').then(JSON.parse).catch(() => null);
          subagent = String(meta?.agentType ?? 'unknown').toLowerCase();
        }
        result = await readTranscript(abs, { subagent });
        cache.set(abs, { key, result });
      }
    } catch {
      unreadable++;
    }
    onProgress(++done, files.length);
    return result;
  });
  const talks = files.map((f, i) => (parsed[i] && !f.sub ? { ...parsed[i], id: path.basename(f.abs, '.jsonl') } : null)).filter(Boolean);
  return { ...combine(parsed.filter(Boolean)), talks, history: await readHistory(root), files: files.length, unreadable };
}

/** Merge per-file counts. Resumed and forked sessions repeat rows, so everything is counted once by its id. */
export function combine(parsed) {
  const seen = { prompt: new Set(), run: new Set(), msg: new Map() };
  const sessions = new Map();
  const days = {};
  const tools = {};
  const runs = [];
  let bad = 0;
  let listing = null;
  const day = (ts) => (days[dayKey(ts)] ??= { prompts: 0, sessions: new Set(), out: 0 });

  // Oldest first, so that a repeated row is credited to the session it first appeared in.
  for (const f of [...parsed].sort((a, b) => (a.first ?? 0) - (b.first ?? 0))) {
    bad += f.bad;
    if (f.listing && (!listing || (f.listing.ts ?? 0) >= (listing.ts ?? 0))) listing = f.listing;
    const sid = f.session ?? 'unknown';
    if (!f.sub && (f.prompts.length || f.messages.length)) {
      const s = sessions.get(sid) ?? { cwd: f.cwd, first: f.first, last: f.last, prompts: 0, listed: new Set() };
      if (f.last && (!s.last || f.last > s.last)) s.last = f.last;
      for (const n of f.listed) s.listed.add(n);
      sessions.set(sid, s);
    }
    for (const p of f.prompts) {
      if (seen.prompt.has(p.id)) continue;
      seen.prompt.add(p.id);
      const s = sessions.get(sid);
      if (s) s.prompts++;
      if (p.ts) {
        const d = day(p.ts);
        d.prompts++;
        d.sessions.add(sid);
      }
    }
    for (const m of f.messages) {
      // One reply is written as several rows that share an id and repeat the same totals.
      const prev = seen.msg.get(m.id);
      if (!prev) seen.msg.set(m.id, { ...m });
      else if (m.out > prev.out) Object.assign(prev, { out: m.out, in: m.in, cached: m.cached });
      if (prev && !prev.skill) prev.skill = m.skill;
    }
    for (const r of f.runs) {
      if (seen.run.has(r.id)) continue;
      seen.run.add(r.id);
      runs.push({ ...r, session: sid, project: f.cwd });
    }
    for (const [name, t] of Object.entries(f.tools)) {
      const agg = (tools[name] ??= { ids: new Set(), errors: 0 });
      const before = agg.ids.size;
      for (const id of t.ids) agg.ids.add(id);
      if (agg.ids.size > before) agg.errors += t.errors;
    }
  }

  const models = {};
  const attributed = { skill: {}, agent: {} };
  for (const m of seen.msg.values()) {
    const agg = (models[m.model] ??= { replies: 0, out: 0, in: 0, cached: 0 });
    agg.replies++;
    agg.out += m.out;
    agg.in += m.in;
    agg.cached += m.cached;
    if (m.ts) day(m.ts).out += m.out;
    if (m.skill) attributed.skill[m.skill] = (attributed.skill[m.skill] ?? 0) + m.out;
    if (m.agent) attributed.agent[m.agent] = (attributed.agent[m.agent] ?? 0) + m.out;
  }

  const starts = [...sessions.values()].map((s) => s.first).filter(Boolean);
  const ends = [...sessions.values()].map((s) => s.last).filter(Boolean);
  const min = (a) => a.reduce((x, y) => Math.min(x, y), Infinity);
  const max = (a) => a.reduce((x, y) => Math.max(x, y), -Infinity);
  return {
    sessions: [...sessions.values()],
    prompts: seen.prompt.size,
    days: Object.fromEntries(Object.entries(days).map(([k, d]) => [k, { prompts: d.prompts, sessions: d.sessions.size, out: d.out }])),
    tools: Object.fromEntries(Object.entries(tools).map(([k, t]) => [k, { calls: t.ids.size, errors: t.errors }])),
    models, runs, attributed, bad, listing,
    from: starts.length ? min(starts) : null,
    to: ends.length ? max(ends) : null,
  };
}
