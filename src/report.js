import path from 'node:path';
import { scanFolder, publicNode } from './folder.js';
import { readInventory } from './inventory.js';
import { readUsage } from './usage.js';
import { estimate, isClean, WEIGHTS, MIN_RUNS } from './score.js';
import { dayKey } from './util.js';

const DAY = 86400000;
const KEPT_DAYS = 30; // Claude Code's default for cleanupPeriodDays

const mcpKey = (s) => s.replace(/[^A-Za-z0-9_-]/g, '_').toLowerCase();
const rank = (i) => (i.source.id === 'you' ? 0 : i.source.id === 'account' ? 1 : i.off ? 3 : 2);

/** Find which installed item a recorded name refers to. */
export function makeResolver(items) {
  const exact = new Map();
  const bare = new Map();
  const put = (map, group, key, item) => {
    const k = `${group}:${key}`;
    const old = map.get(k);
    if (!old || rank(item) < rank(old)) map.set(k, item);
  };
  for (const item of items) {
    const group = item.kind === 'agent' ? 'agent' : 'run';
    for (const a of item.aliases) {
      put(exact, group, a, item);
      if (a.includes(':')) put(bare, group, a.split(':').at(-1), item);
    }
  }
  return (group, name) => exact.get(`${group}:${name}`) ?? bare.get(`${group}:${name}`) ?? null;
}

function usageOf(runs, { counter = null, typed = null, out = 0, listedIn = null, now }) {
  const spark = new Array(30).fill(0);
  const today = new Date(now).setHours(12, 0, 0, 0);
  const by = { you: 0, claude: 0, subagent: 0 };
  for (const r of runs) {
    by[r.by]++;
    if (!r.ts) continue;
    const ago = Math.round((today - new Date(r.ts).setHours(12, 0, 0, 0)) / DAY);
    if (ago >= 0 && ago < 30) spark[29 - ago]++;
  }
  const lastRun = runs.reduce((m, r) => Math.max(m, r.ts ?? 0), 0);
  // The three records overlap and each can miss some, so take the highest and never add them up.
  const uses = Math.max(runs.length, counter?.count ?? 0, typed?.count ?? 0);
  return {
    uses,
    records: { transcripts: runs.length, counter: counter?.count ?? null, typed: typed?.count ?? null },
    last: Math.max(lastRun, counter?.last ?? 0, typed?.last ?? 0) || null,
    sessions: new Set(runs.map((r) => r.session)).size,
    projects: new Set(runs.map((r) => r.project).filter(Boolean)).size,
    by, spark, out, perUse: runs.length ? Math.round(out / runs.length) : 0, listedIn,
    trouble: {
      failed: runs.filter((r) => r.failed).length,
      interrupted: runs.filter((r) => r.interrupted).length,
      declined: runs.filter((r) => r.declined).length,
      corrected: runs.filter((r) => r.corrected).length,
      clean: runs.filter(isClean).length,
    },
    estimate: !runs.length && uses ? { state: 'old', runs: 0 } : estimate(runs, now),
  };
}

function insights({ items, usage, inventory, folder, now }) {
  const out = [];
  const add = (level, title, text, link = null) => out.push({ level, title, text, link });
  const days = usage.from ? Math.max(1, Math.round((now - usage.from) / DAY)) : 0;

  if (inventory.settings.status === 'invalid') add('problem', 'settings.json is not valid JSON', 'Claude Code skips a settings file it can\'t read. Run claude doctor to see the exact problem.', '#/folder/settings.json');
  const own = items.filter((i) => ['skill', 'agent', 'command'].includes(i.kind) && !i.off);
  const unused = own.filter((i) => i.usage.uses === 0);
  if (unused.length && days >= 7) {
    const cost = unused.reduce((s, i) => s + i.listingTokens, 0);
    add('idea', `${unused.length} of ${own.length} skills, commands and agents have no recorded use`, `Their descriptions add about ${cost.toLocaleString('en')} tokens to what Claude reads in each session. The records go back ${days} days.`, '#/tools?show=unused');
  }
  const noDesc = own.filter((i) => i.noDescription && i.kind !== 'command');
  if (noDesc.length) add('problem', `${noDesc.length} without a description`, `Claude decides when to use a skill or agent from its description: ${noDesc.slice(0, 4).map((i) => i.name).join(', ')}${noDesc.length > 4 ? '…' : ''}.`, '#/tools');
  for (const i of items.filter((x) => x.usage.estimate.runs >= MIN_RUNS && x.usage.trouble.failed / x.usage.estimate.runs >= 0.3).slice(0, 3)) {
    add('problem', `${i.name} often fails`, `${i.usage.trouble.failed} of ${i.usage.estimate.runs} recorded runs ended in an error.`, `#/tools/${encodeURIComponent(i.id)}`);
  }
  const main = inventory.instructions.find((i) => i.file === 'CLAUDE.md');
  if (main && main.lines > 200) add('idea', `CLAUDE.md is ${main.lines} lines long`, `It is read in every session, at about ${main.tokens.toLocaleString('en')} tokens. The Claude Code docs suggest staying under 200 lines and moving detailed steps into skills.`, '#/folder/CLAUDE.md');
  const legacy = (folder.children ?? []).filter((c) => ['todos', 'statsig', 'logs', 'image-cache'].includes(c.name) && c.size > 1024 * 1024);
  if (legacy.length) add('idea', 'Old folders are taking up space', `${legacy.map((l) => l.name).join(', ')}: current versions of Claude Code no longer write here.`, `#/folder/${legacy[0].name}`);
  return out;
}

/** Read everything and build what the page shows. Contains counts, names and descriptions, never message text. */
export async function buildReport({ root, stateFile, cache, onProgress, demo = false, now = Date.now() }) {
  const [{ tree, problems }, inventory, usage] = await Promise.all([
    scanFolder(root),
    readInventory(root, stateFile),
    readUsage(root, { cache, onProgress }),
  ]);
  if (!tree) throw new Error(`Can't read ${root}`);

  const resolve = makeResolver(inventory.items);
  const runsFor = new Map();
  const elsewhere = new Map();
  const otherCommands = new Map();
  const mcpRuns = new Map();
  const push = (map, key, r) => (map.get(key) ?? map.set(key, []).get(key)).push(r);
  for (const r of usage.runs) {
    if (r.kind === 'mcp') push(mcpRuns, mcpKey(r.name), r);
    else {
      const item = resolve(r.kind === 'agent' ? 'agent' : 'run', r.name);
      if (item) push(runsFor, item, r);
      else if (r.kind === 'slash') push(otherCommands, r.name, r);
      else push(elsewhere, `${r.kind}:${r.name}`, r);
    }
  }

  const counters = new Map();
  for (const [name, c] of Object.entries(inventory.counters.skills ?? {})) {
    const item = resolve('run', name.toLowerCase());
    const count = Number(c?.usageCount) || 0;
    if (!item || !count) continue;
    const prev = counters.get(item);
    counters.set(item, { count: (prev?.count ?? 0) + count, last: Math.max(prev?.last ?? 0, Number(c.lastUsedAt) || 0) });
  }
  const typed = new Map();
  for (const [name, t] of Object.entries(usage.history.typed)) {
    const item = resolve('run', name);
    if (!item) continue;
    const prev = typed.get(item);
    typed.set(item, { count: (prev?.count ?? 0) + t.count, last: Math.max(prev?.last ?? 0, t.last ?? 0) });
  }
  const outFor = new Map();
  for (const [group, key] of [['run', 'skill'], ['agent', 'agent']]) {
    for (const [name, out] of Object.entries(usage.attributed[key])) {
      const item = resolve(group, name);
      if (item) outFor.set(item, (outFor.get(item) ?? 0) + out);
    }
  }
  const withList = usage.sessions.filter((s) => s.listed.size);

  const items = inventory.items.map((i) => ({
    ...i,
    aliases: undefined,
    usage: usageOf(runsFor.get(i) ?? [], {
      counter: counters.get(i), typed: typed.get(i), out: outFor.get(i) ?? 0, now,
      listedIn: i.kind === 'agent' || !withList.length ? null : withList.filter((s) => i.aliases.some((a) => s.listed.has(a))).length,
    }),
  }));

  const blank = { file: null, model: null, tools: null, manualOnly: false, listingTokens: 0, bodyTokens: 0, lines: 0, noDescription: false, unreadable: false };
  const known = new Set();
  for (const s of inventory.mcp) {
    const key = mcpKey(s.name);
    known.add(key);
    items.push({ ...blank, id: `mcp:${key}`, kind: 'mcp', name: s.name, source: { id: 'you', label: 'Yours' }, description: `MCP server (${s.type}), set up for ${s.where}.`, usage: usageOf(mcpRuns.get(key) ?? [], { now }) });
  }
  for (const [key, runs] of mcpRuns) {
    if (known.has(key)) continue;
    items.push({ ...blank, id: `mcp:${key}`, kind: 'mcp', name: key, source: { id: 'other', label: 'Elsewhere' }, description: 'MCP server that was used, but is not set up in ~/.claude.json. It may come from a project, a plugin or claude.ai.', usage: usageOf(runs, { now }) });
  }
  for (const [key, runs] of elsewhere) {
    const [kind, ...rest] = key.split(':');
    // Failed calls to a name that never worked are typos, not tools.
    if (runs.every((r) => r.failed)) continue;
    items.push({ ...blank, id: `other:${key}`, kind, name: rest.join(':'), source: { id: 'other', label: 'Elsewhere' }, description: `This ${kind} was used, but it is not in this folder. It is built into Claude Code, belongs to a project, or was removed.`, usage: usageOf(runs, { now }) });
  }

  const summary = {
    size: tree.size, files: tree.files, recent: tree.recent,
    sessions: usage.sessions.length, prompts: usage.prompts,
    projects: new Set(usage.sessions.map((s) => s.cwd).filter(Boolean)).size,
    activeDays: Object.values(usage.days).filter((d) => d.prompts).length,
    skillRuns: usage.runs.filter((r) => (r.kind === 'skill' && (!r.failed || resolve('run', r.name))) || (r.kind === 'slash' && resolve('run', r.name))).length,
    agentRuns: usage.runs.filter((r) => r.kind === 'agent').length,
    out: Object.values(usage.models).reduce((s, m) => s + m.out, 0),
  };

  // The last 90 days, with empty days filled in so that gaps are visible.
  const daily = [];
  for (let d = 89; d >= 0; d--) {
    const date = new Date(now);
    date.setDate(date.getDate() - d);
    const key = dayKey(date.getTime());
    daily.push({ day: key, prompts: 0, sessions: 0, out: 0, ...usage.days[key] });
  }

  const projects = new Map();
  for (const s of usage.sessions) {
    const p = projects.get(s.cwd ?? 'unknown') ?? { path: s.cwd ?? 'unknown', sessions: 0, prompts: 0, last: 0 };
    p.sessions++;
    p.prompts += s.prompts;
    p.last = Math.max(p.last, s.last ?? 0);
    projects.set(p.path, p);
  }

  const report = {
    version: 1, demo, root, generatedAt: now, summary, daily,
    window: { from: usage.from, to: usage.to, keptDays: inventory.settings.cleanupDays ?? KEPT_DAYS, historyFrom: usage.history.first },
    items: items.sort((a, b) => b.usage.uses - a.usage.uses || a.name.localeCompare(b.name)),
    plugins: inventory.plugins, instructions: inventory.instructions, hooks: inventory.hooks, settings: inventory.settings,
    projects: [...projects.values()].sort((a, b) => b.prompts - a.prompts).slice(0, 50).map((p) => ({ ...p, name: path.basename(p.path) || p.path })),
    models: Object.entries(usage.models).map(([name, m]) => ({ name, ...m })).sort((a, b) => b.out - a.out),
    tools: Object.entries(usage.tools).filter(([n]) => !n.startsWith('mcp__')).map(([name, t]) => ({ name, ...t })).sort((a, b) => b.calls - a.calls).slice(0, 25),
    otherCommands: [...otherCommands].map(([name, r]) => ({ name, count: r.length })).sort((a, b) => b.count - a.count).slice(0, 20),
    folder: { ...publicNode(tree), children: tree.children.map(publicNode) },
    records: {
      transcripts: usage.files, unreadable: usage.unreadable, badLines: usage.bad,
      counter: inventory.counters.status, history: usage.history.found, historyPrompts: usage.history.count,
      skipped: problems.length,
    },
    method: { weights: WEIGHTS, minRuns: MIN_RUNS },
  };
  report.insights = insights({ items, usage, inventory, folder: tree, now });
  return { report, tree };
}
