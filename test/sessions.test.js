import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildReport } from '../src/report.js';
import { startServer } from '../src/server.js';
import { parseQuery, resumeCommand, resumeSession, searchSessions } from '../src/sessions.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SECRET = ['ghp', 'a'.repeat(36)].join('_');

async function setup(t) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dotlens-ses-')));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const root = path.join(home, '.claude');
  const tree = path.join(home, "it's a tree");
  await fs.mkdir(tree);
  await fs.writeFile(path.join(tree, '.git'), 'gitdir: /x');
  const write = async (id, cwd, rows) => {
    const f = path.join(root, 'projects', 'p', `${id}.jsonl`);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, rows.map((r, i) => JSON.stringify({ uuid: `${id}${i}`, sessionId: id, cwd, gitBranch: 'fix/refund', timestamp: `2026-12-0${id[0]}T10:00:0${i}Z`, ...r })).join('\n'));
  };
  await write(A, tree, [
    { type: 'user', message: { content: `Why does the Refund job fail? key ${SECRET}` } },
    { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'The queue <b>times out</b>.' }, { type: 'tool_use', id: 'x', name: 'Bash', input: {} }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'toolonlyword' }] } },
    { type: 'ai-title', aiTitle: 'Refund job' }, { type: 'custom-title', customTitle: 'My own name' }, { type: 'ai-title', aiTitle: 'Later guess' },
    { type: 'user', cwd: '/elsewhere', message: { content: 'thanks' } },
  ]);
  await write(B, path.join(home, 'gone'), [{ type: 'user', gitBranch: 'main', message: { content: 'Tidy the imports' } }]);
  const { report, sessions } = await buildReport({ root, stateFile: path.join(root, 'none') });
  return { root, tree, report, sessions, ask: (q, o) => searchSessions(sessions, { root, q, ...o }) };
}
const ids = (r) => r.sessions.map((s) => s.id);

test('finds sessions by all words, phrases, title, branch and id, but not by tool output or secrets', async (t) => {
  const { ask, tree, report } = await setup(t);
  assert.deepEqual(ids(await ask('')), [B, A], 'newest first');
  for (const q of ['refund QUEUE', '"job fail"', 'own name', 'fix/refund queue', A.slice(0, 8), 'times out']) assert.deepEqual(ids(await ask(q)), [A], q);
  for (const q of ['refund imports', '"fail job"', 'toolonlyword', SECRET, '.*']) assert.deepEqual(ids(await ask(q)), [], q);
  assert.deepEqual(ids(await ask('', { project: tree })), [A]);
  const [a] = (await ask('refund')).sessions;
  assert.deepEqual([a.title, a.worktree, a.there, a.movedTo, a.prompts], ['My own name', true, true, '/elsewhere', 2]);
  assert.ok(a.parts[0].text.includes('Refund job') && !JSON.stringify(a).includes(SECRET));
  assert.ok(!JSON.stringify(report).includes('Refund job'), 'message text stays out of the report');
  assert.deepEqual(parseQuery(' "a  b" C '), ['a b', 'c']);
});

test('the resume command is safe for any folder name and goes to the folder the session started in', async (t) => {
  const { root, tree, sessions } = await setup(t);
  const cmd = resumeCommand(sessions.find((s) => s.id === A), root);
  const { stdout } = await promisify(execFile)('sh', ['-c', `claude() { pwd; echo "$CLAUDE_CONFIG_DIR|$*"; }; ${cmd}`]);
  assert.equal(stdout, `${tree}\n${root}|--resume ${A}\n`);
});

test('resume refuses unknown, missing and already open sessions', async (t) => {
  const { root, sessions } = await setup(t);
  const ran = [];
  const go = (id, o) => resumeSession(sessions, id, { root, platform: 'darwin', open: async (c) => ran.push(c), ...o });
  assert.equal((await go('x; rm -rf /')).status, 404);
  assert.equal((await go(B)).status, 409, 'its folder is gone');
  assert.equal((await go(A, { platform: 'linux' })).status, 501);
  assert.equal(ran.length, 0);
  assert.equal((await go(A)).status, 200);
  assert.equal(ran.length, 1);
  await fs.mkdir(path.join(root, 'sessions'));
  await fs.writeFile(path.join(root, 'sessions', `${process.pid}.json`), JSON.stringify({ sessionId: A }));
  assert.equal((await go(A)).status, 409, 'it is open');
  assert.equal(ran.length, 1);
});

test('sessions need the key, and resuming needs a POST', async (t) => {
  const { root } = await setup(t);
  const ran = [];
  const app = await startServer({ root, stateFile: 'none', port: 0, open: async (c) => ran.push(c) });
  t.after(() => app.close());
  await app.ready;
  const at = (p, method = 'GET', key = app.key) => fetch(`http://127.0.0.1:${app.port}${p}`, { method, headers: { 'x-dotlens-key': key } });
  assert.equal((await at('/api/sessions', 'GET', 'no')).status, 401);
  assert.equal((await at(`/api/resume?id=${A}`, 'POST', 'no')).status, 401);
  assert.equal((await at(`/api/resume?id=${A}`)).status, 405);
  assert.equal((await (await at('/api/sessions?q=refund')).json()).total, 1);
  assert.equal(ran.length, 0);
});
