import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { readJson, readText, parseFrontmatter, approxTokens, maskSecrets, isInside, toPosix } from './util.js';

const LISTING_LIMIT = 1536; // Claude Code cuts a skill's listing text at this many characters.

async function list(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return await Promise.all(
      entries.map(async (e) => {
        const abs = path.join(dir, e.name);
        let isDir = e.isDirectory();
        let isFile = e.isFile();
        if (e.isSymbolicLink()) {
          const st = await fs.stat(abs).catch(() => null);
          isDir = !!st?.isDirectory();
          isFile = !!st?.isFile();
        }
        return { name: e.name, abs, isDir, isFile, link: e.isSymbolicLink() };
      }),
    );
  } catch {
    return [];
  }
}

/** Find SKILL.md files. Stops going down once a skill is found. */
async function findSkills(dir, depth = 0) {
  if (depth > 5) return [];
  const entries = await list(dir);
  if (entries.some((e) => e.isFile && e.name === 'SKILL.md')) return [dir];
  const out = [];
  for (const e of entries) {
    if (e.isDir && e.name !== '.trash' && e.name !== 'node_modules' && e.name !== '.git') out.push(...(await findSkills(e.abs, depth + 1)));
  }
  return out;
}

async function findMarkdown(dir, depth = 0) {
  if (depth > 4) return [];
  const out = [];
  for (const e of await list(dir)) {
    if (e.isDir && !e.name.startsWith('.')) out.push(...(await findMarkdown(e.abs, depth + 1)));
    else if (e.isFile && /\.md$/i.test(e.name) && !/^readme\.md$/i.test(e.name)) out.push(e.abs);
  }
  return out;
}

function makeItem(root, kind, name, file, source, text, extra = {}) {
  const { meta, body } = parseFrontmatter(text?.text ?? '');
  const listing = [meta.description, meta.when_to_use].filter(Boolean).join(' ').slice(0, LISTING_LIMIT);
  const manualOnly = meta['disable-model-invocation'] === 'true';
  const rel = isInside(root, file) ? toPosix(path.relative(root, file)) : null;
  return {
    id: `${kind}:${source.id}:${name}`,
    kind, name, source,
    description: maskSecrets(meta.description || '').slice(0, 2000),
    file: rel,
    model: meta.model || null,
    tools: meta.tools || meta['allowed-tools'] || null,
    manualOnly,
    listingTokens: manualOnly ? 0 : approxTokens(`${name}: ${listing}`),
    bodyTokens: approxTokens(body),
    lines: body.trim() ? body.trim().split('\n').length : 0,
    noDescription: !meta.description,
    unreadable: !text,
    aliases: [...new Set([name, ...(extra.aliases || []), source.plugin ? null : meta.name].filter(Boolean).map((s) => String(s).toLowerCase()))],
  };
}

async function skillsIn(root, dir, source, prefix = '') {
  const out = [];
  for (const d of await findSkills(dir)) {
    const text = await readText(path.join(d, 'SKILL.md'));
    const base = path.basename(d);
    const fm = parseFrontmatter(text?.text ?? '').meta.name;
    const own = prefix && fm ? (fm.startsWith(prefix) ? fm.slice(prefix.length) : fm) : base;
    out.push(makeItem(root, 'skill', prefix + own, path.join(d, 'SKILL.md'), source, text, { aliases: [prefix + base] }));
  }
  return out;
}

async function filesIn(root, dir, kind, source, prefix = '') {
  const out = [];
  for (const f of await findMarkdown(dir)) {
    const text = await readText(f);
    // Notes can sit next to agents. Claude Code only loads files that start with a name and description.
    if (kind === 'agent' && text && !Object.keys(parseFrontmatter(text.text).meta).length) continue;
    const parts = toPosix(path.relative(dir, f)).replace(/\.md$/i, '').split('/');
    const base = parts.at(-1);
    const fm = parseFrontmatter(text?.text ?? '').meta.name;
    const name = kind === 'agent' ? prefix + (fm || base) : prefix + parts.join(':');
    out.push(makeItem(root, kind, name, f, source, text, { aliases: [prefix + base] }));
  }
  return out;
}

/**
 * The claude.ai sync keeps earlier copies of a plugin next to the current one: name, name~g2, name~g3.
 * manifest.json says which copy is current. Without it, the highest number is.
 */
async function currentCopies(bucket) {
  const dirs = (await list(bucket)).filter((d) => d.isDir);
  const split = (name) => /^(.*?)(?:~g(\d+))?$/.exec(name);
  const listed = (await readJson(path.join(bucket, 'manifest.json'))).data?.plugins;
  const wanted = Array.isArray(listed) ? new Map(listed.map((p) => [String(p?.name), Number(p?.generation) || 1])) : null;
  const best = new Map();
  for (const d of dirs) {
    const [, base, n] = split(d.name);
    if (wanted && !wanted.has(base)) continue;
    const gen = Number(n) || 1;
    const old = best.get(base);
    const current = wanted?.get(base) === gen;
    if (!old || current || (!old.current && gen > old.gen)) best.set(base, { gen, current, dir: d });
  }
  return [...best.values()].map((b) => b.dir);
}

/** Files that an instructions file pulls in with @path. Only files in this folder are read. */
async function importsOf(root, file, text, seen) {
  const out = [];
  const plain = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  for (const [, ref] of plain.matchAll(/(?:^|\s)@([^\s@]+\.md)\b/g)) {
    const abs = ref.startsWith('~/') ? path.join(os.homedir(), ref.slice(2)) : path.resolve(path.dirname(file), ref);
    if (seen.has(abs) || seen.size > 20 || !isInside(root, abs)) continue;
    seen.add(abs);
    const t = await readText(abs);
    if (!t) continue;
    out.push({ file: toPosix(path.relative(root, abs)), label: 'Imported instructions', tokens: approxTokens(t.text), lines: t.text.trim().split('\n').length, always: true });
    out.push(...(await importsOf(root, abs, t.text, seen)));
  }
  return out;
}

/** Plugins from installed_plugins.json (both known shapes) and the claude.ai sync folder. */
async function findPlugins(root, enabled) {
  const found = [];
  const rec = await readJson(path.join(root, 'plugins', 'installed_plugins.json'));
  for (const [id, value] of Object.entries(rec.data?.plugins ?? {})) {
    const installs = (Array.isArray(value) ? value : [value]).filter((v) => v && typeof v === 'object');
    if (!installs.length) continue;
    const at = id.lastIndexOf('@');
    const name = at > 0 ? id.slice(0, at) : id;
    const market = at > 0 ? id.slice(at + 1) : '';
    const last = installs.at(-1);
    let dir = typeof last.installPath === 'string' ? last.installPath : null;
    if (!dir || !(await fs.stat(dir).catch(() => null))) {
      dir = path.join(root, 'plugins', 'cache', market, name, String(last.version ?? ''));
    }
    found.push({ id, name, market, version: String(last.version ?? ''), dir, enabled: enabled?.[id] ?? null, scope: last.scope ?? null });
  }
  for (const bucket of await list(path.join(root, 'plugins', 'synced'))) {
    if (!bucket.isDir) continue;
    for (const p of [bucket, ...(await currentCopies(bucket.abs))]) {
      const manifest = await readJson(path.join(p.abs, '.claude-plugin', 'plugin.json'));
      if (!manifest.data) continue;
      const name = String(manifest.data.name || p.name);
      found.push({ id: `${name}@synced`, name, market: 'claude.ai', version: String(manifest.data.version ?? ''), dir: p.abs, enabled: enabled?.[`${name}@synced`] ?? true, scope: 'account' });
    }
  }
  return found;
}

function readHooks(settings) {
  const out = [];
  for (const [event, groups] of Object.entries(settings?.hooks ?? {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        out.push({ event, matcher: String(g.matcher ?? '') || 'everything', type: String(h?.type ?? 'command'), run: maskSecrets(h?.command ?? h?.url ?? h?.prompt ?? '').slice(0, 300) });
      }
    }
  }
  return out;
}

/** Everything a person can set up: skills, commands, subagents, plugins, MCP servers, hooks, instructions. */
export async function readInventory(root, stateFile) {
  const settings = await readJson(path.join(root, 'settings.json'));
  const state = await readJson(stateFile);
  const yours = { id: 'you', label: 'Yours' };
  const account = { id: 'account', label: 'claude.ai' };

  const items = [];
  for (const s of await skillsIn(root, path.join(root, 'skills'), yours)) {
    if (s.file?.startsWith('skills/synced/')) Object.assign(s, { source: account, id: `skill:account:${s.name}`, aliases: [...s.aliases, `anthropic-skills:${s.name.toLowerCase()}`] }); // Recorded with this prefix.
    items.push(s);
  }
  items.push(...(await filesIn(root, path.join(root, 'commands'), 'command', yours)));
  items.push(...(await filesIn(root, path.join(root, 'agents'), 'agent', yours)));

  const plugins = [];
  for (const p of await findPlugins(root, settings.data?.enabledPlugins)) {
    const manifest = (await readJson(path.join(p.dir, '.claude-plugin', 'plugin.json'))).data ?? {};
    const source = { id: `plugin:${p.id}`, label: p.name, plugin: p.id };
    const prefix = `${manifest.name || p.name}:`;
    const parts = [
      ...(await skillsIn(root, path.join(p.dir, 'skills'), source, prefix)),
      ...(await filesIn(root, path.join(p.dir, 'commands'), 'command', source, prefix)),
      ...(await filesIn(root, path.join(p.dir, 'agents'), 'agent', source, prefix)),
    ];
    const off = p.enabled === false;
    for (const i of parts) if (off) Object.assign(i, { off: true, listingTokens: 0 });
    items.push(...parts);
    plugins.push({
      id: p.id, name: p.name, market: p.market, version: p.version, enabled: p.enabled, scope: p.scope,
      description: maskSecrets(manifest.description ?? '').slice(0, 600),
      skills: parts.filter((i) => i.kind === 'skill').length,
      commands: parts.filter((i) => i.kind === 'command').length,
      agents: parts.filter((i) => i.kind === 'agent').length,
      missing: !(await fs.stat(p.dir).catch(() => null)),
    });
  }

  // The same plugin can come from a marketplace and from claude.ai. Claude Code offers each name once, so list it once.
  const byName = new Map();
  for (const i of items) {
    const key = i.source.plugin ? `${i.kind}:${i.name.toLowerCase()}` : i.id;
    const old = byName.get(key);
    if (!old || (old.off && !i.off)) byName.set(key, i);
  }

  // MCP servers: names and connection type only. Addresses, arguments and environment values stay unread by the page.
  const mcp = new Map();
  const addServers = (servers, where) => {
    for (const [name, cfg] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
      const prev = mcp.get(name);
      if (prev) prev.where = prev.where === where ? where : 'several places';
      else mcp.set(name, { name, type: String(cfg?.type ?? (cfg?.url ? 'http' : 'local program')), where });
    }
  };
  addServers(state.data?.mcpServers, 'all projects');
  for (const p of Object.values(state.data?.projects ?? {})) addServers(p?.mcpServers, 'one project');

  const instructions = [];
  for (const [file, label] of [['CLAUDE.md', 'Global instructions'], ['AGENTS.md', 'Agent instructions']]) {
    const t = await readText(path.join(root, file));
    if (!t) continue;
    instructions.push({ file, label, tokens: approxTokens(t.text), lines: t.text.trim().split('\n').length, always: true });
    for (const i of await importsOf(root, path.join(root, file), t.text, new Set([path.join(root, file)]))) if (!instructions.some((x) => x.file === i.file)) instructions.push(i);
  }
  for (const f of await findMarkdown(path.join(root, 'rules'))) {
    const t = await readText(f);
    const { meta, body } = parseFrontmatter(t?.text ?? '');
    instructions.push({ file: toPosix(path.relative(root, f)), label: 'Rule', tokens: approxTokens(body), lines: body.trim().split('\n').length, always: !meta.paths });
  }

  return {
    items: [...byName.values()], plugins, instructions,
    mcp: [...mcp.values()],
    hooks: readHooks(settings.data),
    settings: {
      status: settings.error ?? 'ok',
      model: typeof settings.data?.model === 'string' ? settings.data.model : null,
      cleanupDays: Number.isInteger(settings.data?.cleanupPeriodDays) ? settings.data.cleanupPeriodDays : null,
      allow: settings.data?.permissions?.allow?.length ?? 0,
      deny: settings.data?.permissions?.deny?.length ?? 0,
    },
    counters: { status: state.error ?? 'ok', skills: state.data?.skillUsage ?? {} },
  };
}
