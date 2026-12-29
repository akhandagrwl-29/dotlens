import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { makeDemo } from '../src/demo.js';
import { startServer, viewFile } from '../src/server.js';
import { maskSecrets, redactJson, parseFrontmatter } from '../src/util.js';
import { describe } from '../src/catalog.js';

const get = (port, p, { headers = {}, method = 'GET', host = `127.0.0.1:${port}` } = {}) =>
  new Promise((ok, fail) => {
    http.request({ host: '127.0.0.1', port, path: p, method, headers: { host, ...headers } }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => ok({ status: res.statusCode, body, headers: res.headers }));
    }).on('error', fail).end();
  });

/** Every file's path, size, date and content, to prove that nothing was changed. */
async function snapshot(dir) {
  const out = {};
  for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const abs = path.join(e.parentPath ?? e.path, e.name);
    out[abs] = `${(await fs.stat(abs)).mtimeMs}:${await fs.readFile(abs, 'base64')}`;
  }
  return out;
}

test('the server only answers this machine, with the key, and never changes the folder', async (t) => {
  const demo = await makeDemo();
  const before = await snapshot(demo.home);
  const app = await startServer({ root: demo.root, stateFile: demo.stateFile, port: 0, demo: true });
  t.after(async () => { await app.close(); await demo.remove(); });
  await app.ready;
  const auth = { 'x-dotlens-key': app.key };

  assert.equal(app.server.address().address, '127.0.0.1');
  assert.equal((await get(app.port, '/api/report')).status, 401);
  assert.equal((await get(app.port, '/api/report', { headers: { 'x-dotlens-key': 'wrong' } })).status, 401);
  assert.equal((await get(app.port, '/', { host: 'evil.example' })).status, 403);
  assert.equal((await get(app.port, '/api/report', { headers: auth, host: `evil.example:${app.port}` })).status, 403);
  assert.equal((await get(app.port, '/api/refresh', { headers: auth })).status, 405);
  assert.equal((await get(app.port, '/../package.json')).status, 404);

  const page = await get(app.port, '/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(page.headers['access-control-allow-origin'], undefined);

  const r = await get(app.port, '/api/report', { headers: auth });
  const { report } = JSON.parse(r.body);
  assert.ok(report.items.length > 10 && report.summary.sessions > 20);
  assert.ok(!r.body.includes('Why does this test fail on CI?'), 'message text must not reach the page');
  assert.ok(!r.body.includes(demo.secret), 'settings secrets must not reach the page');
  assert.ok(!r.body.includes('example.com/mcp'), 'MCP addresses must not reach the page');

  const settings = JSON.parse((await get(app.port, '/api/file?path=settings.json', { headers: auth })).body);
  assert.ok(settings.text.includes('SAMPLE_API_KEY') && !settings.text.includes(demo.secret));
  for (const p of ['history.jsonl', '.credentials.json', '../.claude.json', 'skills/../history.jsonl', '/etc/passwd', 'backups/x', '']) {
    const f = await get(app.port, `/api/file?path=${encodeURIComponent(p)}`, { headers: auth });
    assert.ok(f.status >= 400, `${p} must not open`);
  }
  assert.equal((await get(app.port, '/api/refresh', { headers: auth, method: 'POST' })).status, 202);
  assert.deepEqual(await snapshot(demo.home), before);
});

test('links can not be used to open files outside the folder', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dotlens-link-'));
  const root = path.join(home, '.claude');
  await fs.mkdir(path.join(root, 'skills', 'a'), { recursive: true });
  await fs.mkdir(path.join(home, 'shared', 'b'), { recursive: true });
  await fs.writeFile(path.join(home, 'private.txt'), 'private');
  await fs.writeFile(path.join(root, '.credentials.json'), '{"x":"private"}');
  await fs.writeFile(path.join(home, 'shared', 'b', 'SKILL.md'), 'shared skill');
  await fs.symlink(path.join(home, 'private.txt'), path.join(root, 'skills', 'a', 'SKILL.md'));
  await fs.symlink(path.join(root, '.credentials.json'), path.join(root, 'skills', 'a', 'notes.md'));
  await fs.symlink(path.join(home, 'shared', 'b'), path.join(root, 'skills', 'b'));
  assert.equal((await viewFile(root, 'skills/a/SKILL.md')).status, 403);
  assert.equal((await viewFile(root, 'skills/a/notes.md')).status, 403);
  assert.equal((await viewFile(root, 'skills/b/SKILL.md')).text, 'shared skill');
  // A skill may be a link to a folder kept elsewhere in .claude, but that must not open private files.
  await fs.mkdir(path.join(root, 'my-skills', 'c'), { recursive: true });
  await fs.writeFile(path.join(root, 'my-skills', 'c', 'SKILL.md'), 'my skill');
  await fs.writeFile(path.join(root, 'unknown.txt'), 'private');
  await fs.symlink(path.join(root, 'my-skills', 'c'), path.join(root, 'skills', 'c'));
  await fs.symlink(root, path.join(root, 'skills', 'all'));
  await fs.symlink(path.join(root, 'unknown.txt'), path.join(root, 'my-skills', 'c', 'out.txt'));
  assert.equal((await viewFile(root, 'skills/c/SKILL.md')).text, 'my skill');
  for (const p of ['skills/c/out.txt', 'skills/all/unknown.txt', 'skills/all/.credentials.json']) assert.equal((await viewFile(root, p)).status, 403, p);
  await fs.rm(home, { recursive: true });
});

test('an empty folder still gives a page', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dotlens-empty-'));
  const app = await startServer({ root, stateFile: path.join(root, 'none.json'), port: 0 });
  t.after(async () => { await app.close(); await fs.rm(root, { recursive: true }); });
  await app.ready;
  const r = JSON.parse((await get(app.port, '/api/report', { headers: { 'x-dotlens-key': app.key } })).body);
  assert.equal(r.status, 'ready');
  assert.equal(r.report.summary.sessions, 0);
});

test('a busy port moves on to the next one', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dotlens-port-'));
  const a = await startServer({ root, stateFile: 'none', port: 0 });
  const b = await startServer({ root, stateFile: 'none', port: a.port });
  t.after(async () => { await a.close(); await b.close(); await fs.rm(root, { recursive: true }); });
  assert.notEqual(a.port, b.port);
});

test('hides values that look like secrets', () => {
  const join = (...p) => p.join('');
  const samples = [join('ghp_', 'a'.repeat(36)), join('sk-', 'ant-api03-', 'b'.repeat(30)), join('AKIA', 'ABCDEFGHIJKLMNOP'), join('xoxb-', '1234567890-abcdef')];
  for (const s of samples) assert.ok(!maskSecrets(`run ${s} now`).includes(s), s);
  assert.ok(!maskSecrets('curl -H "Authorization: Bearer abcdefghijkl"').includes('abcdefghijkl'));
  assert.ok(!maskSecrets('postgres://me:hunter22@db/x').includes('hunter22'));
  assert.ok(!maskSecrets('export API_KEY=abcdef123456').includes('abcdef123456'));
  assert.equal(maskSecrets('Write a clear commit message.'), 'Write a clear commit message.');
  const r = redactJson({ env: { EDITOR: 'nano' }, mcp: { headers: { X: 'y' } }, model: 'opus', n: 3 });
  assert.equal(r.model, 'opus');
  assert.equal(r.n, 3);
  assert.notEqual(r.env.EDITOR, 'nano');
  assert.notEqual(r.mcp.headers.X, 'y');
});

test('reads the frontmatter people really write', () => {
  const { meta, body } = parseFrontmatter('---\r\nname: "a: b"\r\ndescription: one\r\n  two\r\ntools:\r\n  - Read\r\n  - Bash\r\n---\r\nBody');
  assert.deepEqual(meta, { name: 'a: b', description: 'one two', tools: 'Read, Bash' });
  assert.equal(body, 'Body');
  assert.deepEqual(parseFrontmatter('no frontmatter').meta, {});
});

test('private files are never marked as viewable', () => {
  for (const p of ['.credentials.json', 'history.jsonl', 'projects/a/b.jsonl', 'projects/a/memory/MEMORY.md', 'backups/.claude.json.backup.1', 'file-history/a/b', 'paste-cache/x', 'something-new/x']) {
    assert.equal(describe(p).view, false, p);
  }
});
