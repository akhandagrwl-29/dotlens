import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Small seeded random generator, so that the sample looks the same each time. */
function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const md = (meta, body) => `---\n${Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${body}\n`;
const filler = (title, n) => `# ${title}\n\n${Array.from({ length: n }, (_, i) => `${i + 1}. Step ${i + 1} of this made-up sample. Read the files involved, then write down what you found.`).join('\n')}`;

// name, description, body length, chance per session, trouble rate, tokens written per use
const SKILLS = [
  ['commit-message', 'Writes a clear commit message from the staged changes. Use when the user asks to commit.', 14, 0.55, 0.04, 420],
  ['review-pull-request', 'Reviews a pull request for bugs, missing tests and unclear names. Use when the user shares a pull request or asks for a review.', 40, 0.34, 0.08, 2600],
  ['sql-explain', 'Explains a slow SQL query and suggests an index. Use when a query is slow or the user pastes a query plan.', 26, 0.16, 0.12, 1500],
  ['release-notes', 'Turns merged pull requests into release notes grouped by change type.', 22, 0.07, 0.1, 1900],
  ['log-triage', 'Groups error logs by cause and finds the first failing request. Use when the user pastes logs.', 60, 0.14, 0.55, 3800],
  ['api-docs', 'Writes reference docs for an HTTP endpoint from its handler code.', 34, 0.035, 0.2, 2100],
  ['slide-outline', 'Drafts an outline for a talk or a slide deck, with speaker notes and timing for each section.', 48, 0, 0, 0],
  ['regex-builder', 'Builds and tests a regular expression from examples of what should and should not match.', 18, 0, 0, 0],
];
const AGENTS = [
  ['test-runner', 'Runs the test suite and reports only the failures. Use after code changes.', 'Bash, Read', 0.4, 0.1, 900],
  ['code-explorer', 'Finds where something is implemented and summarises how it works.', 'Read, Grep, Glob', 0.3, 0.05, 2400],
  ['docs-writer', 'Writes and updates Markdown docs.', 'Read, Write', 0, 0, 0],
];
const COMMANDS = [['standup', 'Summarise what changed since yesterday', 0.3], ['ship', 'Run the checks, then open a pull request', 0.18], ['db/migrate', 'Write and test a database migration', 0.03]];
const PLUGIN_SKILLS = [['accessibility-check', 'Checks a page for contrast, labels and keyboard use.', 30, 0.1, 0.05, 1300], ['design-tokens', 'Replaces hard-coded colours with design tokens.', 24, 0, 0, 0]];
const PROJECTS = ['storefront', 'billing-api', 'mobile-app', 'dotfiles'];
const FAKE_KEY = ['sk', 'ant', 'sample', 'not-a-real-key-000000000000'].join('-');

/** Write a made-up .claude folder to a temporary place. */
export async function makeDemo({ now = Date.now(), days = 58 } = {}) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dotlens-demo-'));
  const root = path.join(home, '.claude');
  const rand = rng(20261229);
  const uuid = () => {
    const h = Array.from({ length: 32 }, () => Math.floor(rand() * 16).toString(16)).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`;
  };
  const write = async (rel, text, when) => {
    const abs = path.join(root, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
    if (when) await fs.utimes(abs, new Date(when), new Date(when));
  };
  const ago = (d) => now - d * 86400000;

  await write('CLAUDE.md', '# How I like to work\n\n- Keep answers short.\n- Run the tests before you say something is done.\n- Use British spelling in docs.\n- Ask before adding a dependency.\n', ago(21));
  await write('rules/typescript.md', md({ paths: '"**/*.ts"' }, '- No `any`.\n- Prefer small pure functions.'), ago(40));
  await write('rules/commits.md', '- One change per commit.\n- Start with a verb.\n', ago(50));
  await write('settings.json', JSON.stringify({
    model: 'opus', cleanupPeriodDays: 60, env: { SAMPLE_API_KEY: FAKE_KEY, EDITOR: 'nano' },
    permissions: { allow: ['Bash(npm test)', 'Bash(git diff *)', 'Read(~/work/**)'], deny: ['Read(./.env)'] },
    enabledPlugins: { 'ui-kit@sample-market': true },
    hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: '~/.claude/hooks/format.sh' }] }], Notification: [{ hooks: [{ type: 'command', command: "osascript -e 'display notification \"Claude needs you\"'" }] }] },
  }, null, 2), ago(9));
  await write('hooks/format.sh', '#!/bin/sh\nnpx prettier --write "$1"\n', ago(33));
  await write('keybindings.json', '{ "bindings": [] }\n', ago(70));
  for (const [name, description, n] of SKILLS) await write(`skills/${name}/SKILL.md`, md({ name, description }, filler(name, n)), ago(20 + n));
  await write('skills/review-pull-request/references/checklist.md', filler('Checklist', 30), ago(60));
  await write('skills/sql-explain/scripts/plan.py', 'print("made-up sample script")\n', ago(46));
  for (const [name, description, tools] of AGENTS) await write(`agents/${name}.md`, md({ name, description, tools }, filler(name, 12)), ago(35));
  for (const [name, description] of COMMANDS) await write(`commands/${name}.md`, md({ description }, `${description}. $ARGUMENTS`), ago(44));
  const plug = 'plugins/cache/sample-market/ui-kit/1.2.0';
  await write(`${plug}/.claude-plugin/plugin.json`, JSON.stringify({ name: 'ui-kit', version: '1.2.0', description: 'Helpers for building accessible interfaces.' }));
  for (const [name, description, n] of PLUGIN_SKILLS) await write(`${plug}/skills/${name}/SKILL.md`, md({ name, description }, filler(name, n)), ago(25));
  await write('plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: { 'ui-kit@sample-market': [{ scope: 'user', installPath: path.join(root, plug), version: '1.2.0', installedAt: new Date(ago(25)).toISOString() }] } }, null, 2));
  await write('plugins/known_marketplaces.json', JSON.stringify({ 'sample-market': { source: { source: 'github', repo: 'example/sample-market' } } }, null, 2));

  const history = [];
  const counter = {};
  const count = (name, ts) => {
    const c = (counter[name] ??= { usageCount: 0, lastUsedAt: 0 });
    c.usageCount++;
    c.lastUsedAt = Math.max(c.lastUsedAt, ts);
  };
  const listing = [...SKILLS.map((s) => s[0]), ...COMMANDS.map((c) => c[0].replace('/', ':')), ...PLUGIN_SKILLS.map((s) => `ui-kit:${s[0]}`)];
  const ASKS = ['Add a loading state to the checkout button', 'Why does this test fail on CI?', 'Rename the config module', 'Can you write tests for the refund path?', 'Tidy up the imports'];
  const FIXES = ['No, that is the wrong file', 'That did not work, the error is the same', 'Undo that please'];

  for (let d = days; d >= 0; d--) {
    const weekday = new Date(ago(d)).getDay();
    const busy = weekday === 0 || weekday === 6 ? 0.25 : 1;
    const n = Math.floor(rand() * 3.4 * busy * (0.6 + 0.6 * (1 - d / days)));
    for (let k = 0; k < n; k++) {
      const project = PROJECTS[Math.min(3, Math.floor(rand() ** 1.6 * 4))];
      const cwd = `/Users/sample/work/${project}`;
      const session = uuid();
      const dir = `projects/-Users-sample-work-${project}`;
      let ts = new Date(ago(d)).setHours(9 + Math.floor(rand() * 9), Math.floor(rand() * 60), 0, 0);
      if (ts > now) ts = now - 3600000;
      const rows = [];
      let parent = null;
      const base = () => ({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: session, version: '2.1.358', gitBranch: 'main' });
      const add = (row) => {
        ts += 4000 + Math.floor(rand() * 50000);
        const r = { ...base(), ...row, uuid: uuid(), timestamp: new Date(Math.min(ts, now)).toISOString() };
        parent = r.uuid;
        rows.push(r);
      };
      const user = (text) => {
        add({ type: 'user', message: { role: 'user', content: text } });
        const typed = /<command-name>(\S+)<\/command-name>/.exec(text)?.[1];
        history.push({ display: typed ?? text, pastedContents: {}, timestamp: Math.min(ts, now), project: cwd, sessionId: session });
      };
      const reply = (content, out, attr = {}) => add({ type: 'assistant', ...attr, message: { id: `msg_${uuid().slice(0, 13)}`, type: 'message', role: 'assistant', model: rand() < 0.75 ? 'claude-opus-5-5' : 'claude-haiku-5-5', content, stop_reason: 'end_turn', usage: { input_tokens: 40, cache_creation_input_tokens: 900, cache_read_input_tokens: 24000, output_tokens: out } } });
      const tool = (name, input, { error, attr, out = 160 } = {}) => {
        const id = `toolu_${uuid().replace(/-/g, '').slice(0, 20)}`;
        reply([{ type: 'tool_use', id, name, input }], out, attr);
        add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: error ? 'Exit code 1' : 'ok', ...(error ? { is_error: true } : {}) }] } });
        return id;
      };
      add({ type: 'attachment', attachment: { type: 'skill_listing', content: '', skillCount: listing.length, isInitial: true, names: listing } });
      const turns = 2 + Math.floor(rand() * 6);
      for (let t = 0; t < turns; t++) {
        user(ASKS[Math.floor(rand() * ASKS.length)]);
        tool('Read', { file_path: `${cwd}/src/index.ts` });
        if (rand() < 0.6) tool('Bash', { command: 'npm test' }, { error: rand() < 0.15 });
        if (rand() < 0.5) tool('Edit', { file_path: `${cwd}/src/index.ts` });
        reply([{ type: 'text', text: 'Done.' }], 200 + Math.floor(rand() * 600));
      }
      const use = (name, chance, trouble, out) => {
        if (rand() >= chance) return;
        user(ASKS[Math.floor(rand() * ASKS.length)]);
        const bad = rand() < trouble;
        const attr = { attributionSkill: name };
        tool('Skill', { skill: name }, { error: bad && rand() < 0.5 });
        count(name, ts);
        reply([{ type: 'text', text: 'Here is the result.' }], Math.round(out * (0.6 + rand() * 0.8)), attr);
        if (bad) user(FIXES[Math.floor(rand() * FIXES.length)]);
      };
      for (const [name, , , chance, trouble, out] of SKILLS) use(name, chance, trouble, out);
      if (d < 25) for (const [name, , , chance, trouble, out] of PLUGIN_SKILLS) use(`ui-kit:${name}`, chance, trouble, out);
      for (const [name, , chance] of COMMANDS) {
        if (rand() >= chance) continue;
        const cmd = name.replace('/', ':');
        user(`<command-message>${cmd}</command-message>\n<command-name>/${cmd}</command-name>\n<command-args></command-args>`);
        count(cmd, ts);
        reply([{ type: 'text', text: 'Done.' }], 300, { attributionSkill: cmd });
      }
      for (const [name, , , chance, trouble, out] of AGENTS) {
        if (rand() >= chance) continue;
        user('Please check this in the background');
        const id = tool('Agent', { subagent_type: name, description: 'Sample', prompt: 'Sample' }, { error: rand() < trouble });
        const agent = uuid().replace(/-/g, '').slice(0, 17);
        const line = { parentUuid: null, isSidechain: true, agentId: agent, cwd, sessionId: session, type: 'assistant', attributionAgent: name, uuid: uuid(), timestamp: new Date(Math.min(ts, now)).toISOString(), message: { id: `msg_${uuid().slice(0, 13)}`, role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Report.' }], usage: { input_tokens: 30, output_tokens: out } } };
        await write(`${dir}/${session}/subagents/agent-${agent}.jsonl`, JSON.stringify(line) + '\n', ts);
        await write(`${dir}/${session}/subagents/agent-${agent}.meta.json`, JSON.stringify({ agentType: name, toolUseId: id }), ts);
      }
      if (rand() < 0.35) for (let i = 0; i < 1 + rand() * 4; i++) tool('mcp__github__get_pull_request', { number: 7 }, { error: rand() < 0.05 });
      if (rand() < 0.15) tool('mcp__linear__list_issues', {});
      if (rand() < 0.08) tool('Skill', { skill: 'simplify' });
      if (rand() < 0.4) user('<command-message>clear</command-message>\n<command-name>/clear</command-name>\n<command-args></command-args>');
      await write(`${dir}/${session}.jsonl`, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', ts);
      await write(`file-history/${session}/a1b2@v1`, 'x'.repeat(Math.floor(rand() * 60000)), ts);
    }
  }
  await write('projects/-Users-sample-work-storefront/memory/MEMORY.md', '- [Checkout](checkout.md): how the payment step works\n', ago(6));
  await write('history.jsonl', history.sort((a, b) => a.timestamp - b.timestamp).map((h) => JSON.stringify(h)).join('\n') + '\n');
  await write('todos/old-list.json', '[]'.padEnd(1500000), ago(200));
  await write('shell-snapshots/snapshot-zsh-1.sh', '# aliases\n', ago(1));
  await write('plans/quiet-river.md', '# Sample plan\n', ago(3));
  await write('stats-cache.json', '{}\n', ago(1));
  await write('cache/changelog.md', '# Changelog\n'.padEnd(90000, '-'), ago(1));
  // The counter is older than the oldest transcript, as on a real machine.
  counter['commit-message'].usageCount += 61;
  counter['release-notes'].usageCount += 9;
  const stateFile = path.join(home, '.claude.json');
  await fs.writeFile(stateFile, JSON.stringify({ skillUsage: counter, mcpServers: { github: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'sample' } }, linear: { type: 'http', url: 'https://example.com/linear' }, postgres: { command: 'postgres-mcp', env: { PGPASSWORD: 'sample' } } } }, null, 2));
  return { home, root, stateFile, secret: FAKE_KEY, remove: () => fs.rm(home, { recursive: true, force: true }) };
}
