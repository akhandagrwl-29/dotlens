import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildReport } from './report.js';
import { findNode, publicNode } from './folder.js';
import { searchSessions, resumeSession } from './sessions.js';
import { describe } from './catalog.js';
import { isInside, maskSecrets, readText, redactJson } from './util.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'cache-control': 'no-store',
};
const MAX_VIEW = 200 * 1024;

/** Read one file for the viewer. Only files the catalogue marks as viewable, and only if they really are in the folder. */
export async function viewFile(root, rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || rel.includes('\\') || rel.split('/').some((p) => p === '..' || p === '.' || p === '')) return { status: 400, error: 'That path is not valid.' };
  const info = describe(rel);
  if (!info.view || info.holds) return { status: 403, error: 'This app does not open this kind of file.' };
  const abs = path.join(root, ...rel.split('/'));
  let real;
  let realRoot;
  try {
    [real, realRoot] = await Promise.all([fs.realpath(abs), fs.realpath(root)]);
  } catch {
    return { status: 404, error: 'The file is no longer there.' };
  }
  // A skill folder may itself be a link to somewhere else, in this folder or outside it. Files must stay inside that skill.
  const parts = rel.split('/');
  const top = parts[0] === 'skills' && parts.length > 2 ? await fs.realpath(path.join(root, parts[0], parts[1])).catch(() => null) : null;
  const inSkill = !!top && isInside(top, real) && !isInside(top, realRoot);
  if (!isInside(realRoot, real)) {
    if (!inSkill) return { status: 403, error: 'This is a link to a file outside the folder, so it is not opened.' };
  } else {
    const target = describe(path.relative(realRoot, real).split(path.sep).join('/'));
    if (!target.view && !(inSkill && !target.known)) return { status: 403, error: 'This is a link to a file this app does not open.' };
  }
  if (!(await fs.stat(real)).isFile()) return { status: 400, error: 'That is not a file.' };
  const t = await readText(real, MAX_VIEW);
  if (!t) return { status: 403, error: 'The file could not be read.' };
  if (t.text.includes('\0')) return { status: 415, error: 'This is not a text file.' };
  let text = t.text;
  if (rel.endsWith('.json')) {
    try {
      text = JSON.stringify(redactJson(JSON.parse(text)), null, 2);
    } catch {
      text = maskSecrets(text);
    }
  } else text = maskSecrets(text);
  return { status: 200, text, truncated: t.truncated, size: t.size };
}

/**
 * Start the local server.
 * - Listens on 127.0.0.1 only, so other machines can't reach it.
 * - Checks the Host header, so a web page can't reach it through DNS tricks.
 * - Data needs a random key made at each start, so other users and sites can't read it.
 * - Never writes to the folder and never calls the internet.
 */
export async function startServer({ root, stateFile, port, demo = false, tries = 20, open }) {
  const key = crypto.randomBytes(24).toString('base64url');
  const cache = new Map();
  let state = { status: 'reading', done: 0, total: 0 };
  let current = null;
  let running = null;

  const refresh = () => {
    running ??= (async () => {
      state = { status: 'reading', done: 0, total: 0 };
      try {
        current = await buildReport({ root, stateFile, cache, demo, onProgress: (done, total) => Object.assign(state, { done, total }) });
        state = { status: 'ready' };
      } catch (e) {
        state = { status: 'failed', error: e.message };
      } finally {
        running = null;
      }
    })();
    return running;
  };

  const sameKey = (given) => {
    const a = crypto.createHash('sha256').update(String(given ?? '')).digest();
    const b = crypto.createHash('sha256').update(key).digest();
    return crypto.timingSafeEqual(a, b);
  };

  const server = http.createServer(async (req, res) => {
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { ...HEADERS, 'content-type': type });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      const at = server.address()?.port;
      if (![`127.0.0.1:${at}`, `localhost:${at}`].includes(req.headers.host)) return send(403, { error: 'Unknown host.' });
      const url = new URL(req.url, 'http://127.0.0.1');
      const asset = ASSETS[url.pathname];
      if (asset) {
        if (req.method !== 'GET') return send(405, { error: 'Not allowed.' });
        return send(200, await fs.readFile(path.join(PUBLIC, asset[0])), asset[1]);
      }
      if (!url.pathname.startsWith('/api/')) return send(404, { error: 'Not found.' });
      if (!sameKey(req.headers['x-dotlens-key'])) return send(401, { error: 'Open the address that dotlens printed in the terminal.' });
      if (url.pathname === '/api/refresh') {
        if (req.method !== 'POST') return send(405, { error: 'Not allowed.' });
        refresh();
        return send(202, { ok: true });
      }
      if (url.pathname === '/api/resume') {
        if (req.method !== 'POST') return send(405, { error: 'Not allowed.' });
        if (demo) return send(403, { error: 'These are made-up sessions, so there is nothing to resume.' });
        const { status, ...body } = await resumeSession(current?.sessions ?? [], url.searchParams.get('id'), { root, open });
        return send(status, body);
      }
      if (req.method !== 'GET') return send(405, { error: 'Not allowed.' });
      if (url.pathname === '/api/sessions') {
        if (!current) return send(503, { error: 'Still reading the folder.' });
        return send(200, await searchSessions(current.sessions, { root, q: url.searchParams.get('q'), project: url.searchParams.get('project'), limit: url.searchParams.get('limit') }));
      }
      if (url.pathname === '/api/report') return send(200, state.status === 'ready' ? { ...state, report: current.report } : state);
      if (url.pathname === '/api/folder') {
        const node = current && findNode(current.tree, url.searchParams.get('path') ?? '');
        if (!node) return send(404, { error: 'Not in the folder.' });
        const kids = node.children ?? [];
        return send(200, { ...publicNode(node), children: kids.slice(0, 200).map(publicNode), more: Math.max(0, kids.length - 200) });
      }
      if (url.pathname === '/api/file') {
        const { status, ...body } = await viewFile(root, url.searchParams.get('path'));
        return send(status, body);
      }
      return send(404, { error: 'Not found.' });
    } catch {
      if (!res.headersSent) send(500, { error: 'Something went wrong while reading.' });
      else res.end();
    }
  });

  let used = port;
  for (let i = 0; ; i++) {
    try {
      await new Promise((ok, fail) => {
        server.once('error', fail);
        server.listen(used, '127.0.0.1', () => {
          server.off('error', fail);
          ok();
        });
      });
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || i >= tries || port === 0) throw e;
      used++;
    }
  }
  const first = refresh();
  const actual = server.address().port;
  return { server, key, port: actual, url: `http://127.0.0.1:${actual}/#key=${key}`, ready: first, close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }) };
}
