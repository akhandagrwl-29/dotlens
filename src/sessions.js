import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readJson } from './util.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 50;
const plain = (s) => s.replace(/<[^<>]{1,200}>/g, ' ').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Words that must all be present. "Quoted words" stay together. */
export function parseQuery(q) {
  return [...String(q ?? '').slice(0, 300).toLowerCase().matchAll(/"([^"]+)"|([^\s"]+)/g)].map((m) => (m[1] ?? m[2]).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 10);
}

/** Turn the parsed conversation files into a list to search. Kept in memory only, for as long as dotlens runs. */
export function makeSessions(files) {
  return files
    .filter((f) => ID.test(f.id) && f.cwd && f.talk.length)
    .map((f) => {
      const talk = f.talk.map((t) => ({ who: t.who, text: plain(t.text) })).filter((t) => t.text);
      const asked = talk.find((t) => t.who === 'you' && !t.text.startsWith('/')) ?? talk.find((t) => t.who === 'you');
      const title = plain(f.title ?? '') || cut(asked?.text ?? 'Untitled session', 90);
      return {
        id: f.id, title, cwd: f.cwd, lastCwd: f.lastCwd ?? f.cwd, branch: f.branch, prs: f.prs, first: f.first, last: f.last, prompts: f.prompts.length,
        talk: talk.map((t) => ({ ...t, low: t.text.toLowerCase() })),
        facts: [title, f.cwd, f.lastCwd, f.branch, f.id, ...f.prs].filter(Boolean).join('\n').toLowerCase(),
      };
    })
    .sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
}

function snippets(session, words) {
  const hits = [];
  for (const t of session.talk) {
    const n = words.filter((w) => t.low.includes(w)).length;
    if (n) hits.push({ t, n });
  }
  const parts = [...hits].sort((a, b) => b.n - a.n).slice(0, 2).map(({ t }) => {
    const at = Math.min(...words.map((w) => t.low.indexOf(w)).filter((i) => i >= 0));
    const from = Math.max(0, at - 70);
    return { who: t.who, text: `${from ? '…' : ''}${t.text.slice(from, at + 150).trim()}${at + 150 < t.text.length ? '…' : ''}` };
  });
  return { matches: hits.length, parts };
}

/** Sessions that a running Claude Code has open, from the small files it keeps in sessions/. */
async function openNow(root) {
  const dir = path.join(root, 'sessions');
  const ids = new Set();
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (!/^\d+\.json$/.test(name)) continue;
    const { data } = await readJson(path.join(dir, name));
    try {
      process.kill(Number(name.slice(0, -5)), 0); // Signal 0 only asks whether the program is still there.
    } catch (e) {
      if (e.code !== 'EPERM') continue;
    }
    if (typeof data?.sessionId === 'string') ids.add(data.sessionId);
  }
  return ids;
}

const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The command that picks a session up again. Claude Code finds a session only from the folder it was started in. */
export function resumeCommand(session, root) {
  const moved = path.resolve(root) !== path.join(os.homedir(), '.claude');
  return `cd ${quote(session.cwd)} && ${moved ? `CLAUDE_CONFIG_DIR=${quote(root)} ` : ''}claude --resume ${session.id}`;
}

async function place(session) {
  const there = await fs.stat(session.cwd).then((s) => s.isDirectory(), () => false);
  // In a linked worktree, .git is a file. In the main checkout it is a folder. A session can also move into one later.
  const linked = (dir) => fs.stat(path.join(dir, '.git')).then((s) => s.isFile(), () => false);
  return { there, worktree: (await linked(session.cwd)) || (await linked(session.lastCwd)) };
}

export async function searchSessions(sessions, { root, q = '', project = '', limit = PAGE }) {
  const words = parseQuery(q);
  const found = sessions.filter((s) => (!project || s.cwd === project) && words.every((w) => s.facts.includes(w) || s.talk.some((t) => t.low.includes(w))));
  const open = await openNow(root);
  const size = Math.min(500, Math.max(1, Number(limit) || PAGE));
  const projects = new Map();
  for (const s of sessions) projects.set(s.cwd, (projects.get(s.cwd) ?? 0) + 1);
  return {
    total: found.length, all: sessions.length, words, canOpen: process.platform === 'darwin',
    projects: [...projects].map(([dir, count]) => ({ path: dir, name: path.basename(dir) || dir, count })).sort((a, b) => a.name.localeCompare(b.name)),
    sessions: await Promise.all(found.slice(0, size).map(async (s) => ({
      id: s.id, title: s.title, cwd: s.cwd, project: path.basename(s.cwd) || s.cwd, movedTo: s.lastCwd === s.cwd ? null : s.lastCwd,
      branch: s.branch, prs: s.prs, first: s.first, last: s.last, prompts: s.prompts, open: open.has(s.id), command: resumeCommand(s, root),
      ...(await place(s)), ...(words.length ? snippets(s, words) : { matches: 0, parts: [] }),
    }))),
  };
}

/** Open a new Terminal window and run the command there. It is passed as an argument, so it is never read as AppleScript. */
export function openTerminal(command) {
  const script = ['on run argv', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run'];
  return new Promise((ok, fail) => {
    const child = spawn('osascript', [...script.flatMap((l) => ['-e', l]), command], { stdio: 'ignore' });
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? ok() : fail(new Error(`osascript ended with ${code}`))));
  });
}

/** Resume by id. The page can only name a session from the list: it can't send a folder or a command. */
export async function resumeSession(sessions, id, { root, open = openTerminal, platform = process.platform }) {
  const s = sessions.find((x) => x.id === id);
  if (!s) return { status: 404, error: 'That session is no longer there.' };
  if (platform !== 'darwin') return { status: 501, error: 'Opening a terminal works on macOS only. Copy the command instead.' };
  if (/[\0-\x1f\x7f]/.test(s.cwd)) return { status: 400, error: 'The folder name has characters that are not safe to pass on.' };
  if (!(await place(s)).there) return { status: 409, error: 'The folder this session started in is gone, so it can\'t be resumed there.' };
  if ((await openNow(root)).has(id)) return { status: 409, error: 'This session is already open.' };
  try {
    await open(resumeCommand(s, root));
    return { status: 200, ok: true };
  } catch {
    return { status: 502, error: 'Terminal did not open. macOS may have asked for permission. Copy the command instead.' };
  }
}
