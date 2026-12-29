import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readTranscript, readUsage, combine, soundsLikeCorrection, eachLine } from '../src/usage.js';
import { buildReport } from '../src/report.js';
import { estimate, MIN_RUNS } from '../src/score.js';

const T = '2026-12-01T10:00:00.000Z';
let n = 0;
const row = (o) => ({ uuid: `u${++n}`, timestamp: T, sessionId: 's1', cwd: '/w/app', isSidechain: false, ...o });
const user = (content, extra) => row({ type: 'user', message: { role: 'user', content }, ...extra });
const call = (id, name, input, extra) => row({ type: 'assistant', message: { id: `m-${id}`, model: 'opus', content: [{ type: 'tool_use', id, name, input }], usage: { output_tokens: 10, input_tokens: 5 } }, ...extra });
const result = (id, error, text = 'ok') => user([{ type: 'tool_result', tool_use_id: id, content: text, ...(error ? { is_error: true } : {}) }]);
const slash = (name) => user(`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>`);

const made = [];
after(() => Promise.all(made.map((d) => fs.rm(d, { recursive: true, force: true }))));

async function folder(files) {
  made.push(await fs.mkdtemp(path.join(os.tmpdir(), 'dotlens-test-')));
  const root = path.join(made.at(-1), '.claude');
  await fs.mkdir(root, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, Array.isArray(body) ? body.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n' : body);
  }
  return root;
}
const read = async (rows, opts) => readTranscript(path.join(await folder({ 'projects/p/s1.jsonl': rows }), 'projects/p/s1.jsonl'), opts);

test('counts skill calls and marks each kind of trouble', async () => {
  const t = await read([
    user('go'), call('a', 'Skill', { skill: 'one' }), result('a'),
    user('thanks'), call('b', 'Skill', { skill: 'two' }), result('b', true, 'Exit code 1'),
    user('next'), call('c', 'Skill', { skill: 'three' }), result('c'), user([{ type: 'text', text: '[Request interrupted by user]' }]),
    user('again'), call('d', 'Skill', { skill: 'four' }), result('d'),
    user('No, that is wrong'), call('e', 'Skill', { skill: 'five' }), result('e', true, "The user doesn't want to proceed with this tool use."),
  ]);
  const by = Object.fromEntries(t.runs.map((r) => [r.name, r]));
  assert.equal(t.runs.length, 5);
  assert.ok(!by.one.corrected && !by.one.failed);
  assert.ok(by.two.failed);
  assert.ok(by.three.interrupted);
  assert.ok(by.four.corrected);
  assert.ok(by.five.declined && !by.five.failed);
});

test('typing /name and Claude opening the same skill in that turn is one use', async () => {
  const t = await read([slash('ship'), call('a', 'Skill', { skill: 'ship' }), result('a'), user('ok'), call('b', 'Skill', { skill: 'ship' }), result('b')]);
  assert.deepEqual(t.runs.map((r) => [r.kind, r.by]), [['slash', 'you'], ['skill', 'claude']]);
});

test('a resumed session that repeats rows is counted once, and so are split replies', async () => {
  const rows = [user('go'), call('a', 'Agent', { subagent_type: 'helper' }), result('a')];
  const split = { ...rows[1], uuid: 'other', message: { ...rows[1].message, content: [{ type: 'text', text: 'x' }] } };
  const root = await folder({ 'projects/p/s1.jsonl': [...rows, split], 'projects/p/s2.jsonl': rows.map((r) => ({ ...r, sessionId: 's2' })) });
  const u = await readUsage(root);
  assert.equal(u.runs.length, 1);
  assert.equal(u.prompts, 1);
  assert.equal(u.models.opus.out, 10);
});

test('damaged lines, odd shapes and empty files do not stop the reading', async () => {
  const t = await read(['{"type":"user","message":', 'null', '{"type":"assistant"}', '{"type":"user","message":{"content":[null,5]}}', '{"type":"assistant","message":{"content":[null,{"type":"tool_use"}]}}', user('fine')]);
  assert.equal(t.prompts.length, 1);
  assert.equal(t.bad, 1);
  const empty = await read([]);
  assert.equal(empty.runs.length, 0);
  assert.equal(combine([empty]).from, null);
});

test('lines split across read chunks are put back together', async () => {
  const root = await folder({ 'big.jsonl': [`"${'é'.repeat(900000)}"`, '"end"'] });
  const got = [];
  await eachLine(path.join(root, 'big.jsonl'), (l) => got.push(JSON.parse(l.toString('utf8')).length));
  assert.deepEqual(got, [900000, 3]);
});

test('correction check', () => {
  for (const s of ['No, wrong file', 'undo that', "that didn't work", 'Still broken', 'you missed one', 'This is wrong']) assert.ok(soundsLikeCorrection(s), s);
  for (const s of ['no problem, go on', 'Now add tests', 'note the config', 'Nothing else', 'thanks', 'stopwatch feature please', 'that works']) assert.ok(!soundsLikeCorrection(s), s);
});

test('no number below the minimum number of runs, and trouble lowers it', () => {
  const now = Date.now();
  const run = (o = {}) => ({ ts: now - 1000, ...o });
  assert.equal(estimate([], now).state, 'none');
  assert.equal(estimate(Array.from({ length: MIN_RUNS - 1 }, () => run()), now).score, undefined);
  const good = estimate(Array.from({ length: 10 }, () => run()), now);
  const bad = estimate(Array.from({ length: 10 }, () => run({ failed: true })), now);
  assert.ok(good.score > 80);
  assert.equal(bad.score, 0);
  const mostlyBad = estimate(Array.from({ length: 40 }, (_, i) => run({ failed: i % 4 !== 0 })), now);
  assert.equal(mostlyBad.level, 'low', 'heavy use can not hide a tool that mostly fails');
  assert.equal(estimate(Array.from({ length: 20 }, () => run()), now).score, 100);
});

test('the highest record wins and records are never added up', async () => {
  const root = await folder({
    'skills/one/SKILL.md': '---\nname: one\ndescription: First\n---\nBody',
    'skills/two/SKILL.md': '---\ndescription: >\n  Folded\n  text\n---\nBody',
    'commands/git/pr.md': '---\ndescription: PR\n---\nGo',
    'projects/p/s1.jsonl': [user('go'), call('a', 'Skill', { skill: 'one' }), result('a'), slash('git:pr'), user('x'), call('z', 'Skill', { skill: 'nope' }), result('z', true, 'Unknown skill')],
    'history.jsonl': [{ display: '/git:pr now', timestamp: 1 }, { display: '/git:pr', timestamp: 2 }, 'broken{'],
    '.claude.json': JSON.stringify({ skillUsage: { one: { usageCount: 7, lastUsedAt: 5 } } }),
  });
  const { report } = await buildReport({ root, stateFile: path.join(root, '.claude.json') });
  const get = (name) => report.items.find((i) => i.name === name);
  assert.equal(get('one').usage.uses, 7);
  assert.deepEqual(get('one').usage.records, { transcripts: 1, counter: 7, typed: null });
  assert.equal(get('git:pr').usage.uses, 2);
  assert.equal(get('two').description, 'Folded text');
  assert.equal(get('two').usage.estimate.state, 'none');
  assert.equal(get('nope'), undefined);
});

const skill = (name) => `---\nname: ${name}\ndescription: About ${name}\n---\nBody`;
const reportOf = async (files) => {
  const root = await folder(files);
  return (await buildReport({ root, stateFile: path.join(root, '.claude.json') })).report;
};

test('a call that was blocked before it started is neither a use nor an error', async () => {
  const blocked = (id, text, kind) => ({ ...result(id, true, text), ...(kind ? { toolDenialKind: kind } : {}) });
  const t = await read([
    user('go'),
    call('a', 'Skill', { skill: 'locked' }), blocked('a', '<tool_use_error>Skill locked cannot be used with Skill tool due to disable-model-invocation.'),
    call('b', 'mcp__db__query', {}), blocked('b', 'The classifier gave no verdict', 'automode-unavailable'),
    call('c', 'mcp__db__query', {}), blocked('c', 'Access denied; you need the PROCESS privilege'),
    call('d', 'mcp__db__query', {}), blocked('d', "The user doesn't want to proceed with this tool use.", 'user-rejected'),
  ]);
  assert.deepEqual(t.runs.map((r) => [r.id, !!r.failed, !!r.declined]), [['c', true, false], ['d', false, true]]);
  assert.equal(t.tools.mcp__db__query.errors, 1);
});

test('only the current copy of a synced plugin counts, and a plugin from two places is listed once', async () => {
  const at = 'plugins/synced/acct';
  const copy = (dir, name, s) => ({ [`${at}/${dir}/.claude-plugin/plugin.json`]: JSON.stringify({ name }), [`${at}/${dir}/skills/${s}/SKILL.md`]: skill(s) });
  const files = {
    ...copy('id-1', 'cloud', 'old'), ...copy('id-1~g2', 'cloud', 'older'), ...copy('id-1~g10', 'cloud', 'new'), ...copy('gone', 'gone', 'gone'), ...copy('kit', 'kit', 'plan-it'),
    'plugins/installed_plugins.json': JSON.stringify({ plugins: { 'kit@shop': [{ version: '1' }] } }),
    'plugins/cache/shop/kit/1/skills/plan-it/SKILL.md': skill('plan-it'),
  };
  const manifest = { [`${at}/manifest.json`]: JSON.stringify({ plugins: [{ name: 'id-1', generation: 10 }, { name: 'kit' }] }) };
  const names = (r) => r.items.map((i) => i.name).sort();
  assert.deepEqual(names(await reportOf({ ...files, ...manifest })), ['cloud:new', 'kit:plan-it']);
  assert.deepEqual(names(await reportOf(files)), ['cloud:new', 'gone:gone', 'kit:plan-it'], 'without a manifest the highest number wins');
});

test('names go to the right owner', async () => {
  const plugin = (name, ...skills) => Object.fromEntries(skills.map((s) => [`plugins/cache/shop/${name}/1/skills/${s}/SKILL.md`, skill(s)]));
  const r = await reportOf({
    'plugins/installed_plugins.json': JSON.stringify({ plugins: { 'one@shop': [{ version: '1' }], 'two@shop': [{ version: '1' }] } }),
    ...plugin('one', 'code-review', 'discovery', 'shared'), ...plugin('two', 'shared'),
    'skills/synced/acct/docs/SKILL.md': skill('docs'),
    'history.jsonl': ['/discovery', '/shared', '/code-review'].map((display) => ({ display, timestamp: 1 })),
    'projects/p/s1.jsonl': [user('go'), call('a', 'Skill', { skill: 'anthropic-skills:docs' }), result('a'), call('b', 'mcp__plugin_one_db__q', {}), result('b'), call('c', 'mcp__claude_ai_Google_Docs__q', {}), result('c')],
    '.claude.json': JSON.stringify({ skillUsage: { 'code-review': { usageCount: 2, lastUsedAt: 5 } } }),
  });
  const uses = Object.fromEntries(r.items.map((i) => [`${i.name}|${i.source.label}`, i.usage.uses]));
  assert.deepEqual(uses, { 'one:discovery|one': 1, 'one:code-review|one': 0, 'one:shared|one': 0, 'two:shared|two': 0, 'code-review|Elsewhere': 2, 'docs|claude.ai': 1, 'db|one plugin': 1, 'google docs|claude.ai': 1 });
});

test('notes next to agents are not agents, and imported instructions are counted', async () => {
  const r = await reportOf({ 'agents/a.md': skill('a'), 'agents/memory/a.md': '# Notes', 'CLAUDE.md': '@MORE.md\nMail me@x.md or `@code.md`', 'MORE.md': 'More', 'code.md': 'x', 'x.md': 'x' });
  assert.deepEqual(r.items.map((i) => i.name), ['a']);
  assert.deepEqual(r.instructions.map((i) => i.file), ['CLAUDE.md', 'MORE.md']);
});

test('the cost of the skill list is the size Claude Code recorded', async () => {
  const old = new Date(Date.now() - 20 * 86400000).toISOString();
  const r = await reportOf({
    'skills/a/SKILL.md': skill('a'),
    'projects/p/s1.jsonl': [{ ...user('go'), timestamp: old }, row({ type: 'attachment', timestamp: old, attachment: { type: 'skill_listing', isInitial: true, names: ['a', 'b'], content: 'x'.repeat(4000) } })],
  });
  assert.match(r.insights[0].text, /all 2 skills took about 1,000 tokens/);
});
