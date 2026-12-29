import fs from 'node:fs/promises';
import path from 'node:path';
import { describe } from './catalog.js';
import { mapLimit } from './util.js';

const DAY = 86400000;

/**
 * Walk the folder and add up sizes. Reads names, sizes and dates only, never file contents.
 * Links are listed but not followed.
 */
export async function scanFolder(root) {
  const problems = [];
  const now = Date.now();

  async function walk(abs, rel, name) {
    let st;
    try {
      st = await fs.lstat(abs);
    } catch (e) {
      problems.push({ path: rel || '.', reason: e.code || 'unreadable' });
      return null;
    }
    const node = { name, rel, dir: st.isDirectory(), size: 0, files: 0, mtime: st.mtimeMs, recent: 0 };
    if (st.isSymbolicLink()) {
      node.link = await fs.readlink(abs).catch(() => '?');
      node.files = 1;
      return node;
    }
    if (!node.dir) {
      node.size = st.size;
      node.files = 1;
      node.recent = now - st.mtimeMs < 7 * DAY ? 1 : 0;
      return node;
    }
    let names;
    try {
      names = await fs.readdir(abs);
    } catch (e) {
      problems.push({ path: rel || '.', reason: e.code || 'unreadable' });
      node.unreadable = true;
      node.children = [];
      return node;
    }
    const kids = await mapLimit(names, 16, (n) => walk(path.join(abs, n), rel ? `${rel}/${n}` : n, n));
    node.children = kids.filter(Boolean);
    node.mtime = 0;
    for (const c of node.children) {
      node.size += c.size;
      node.files += c.files;
      node.recent += c.recent;
      node.mtime = Math.max(node.mtime, c.mtime);
    }
    if (!node.mtime) node.mtime = st.mtimeMs;
    node.children.sort((a, b) => b.dir - a.dir || b.size - a.size || a.name.localeCompare(b.name));
    return node;
  }

  const tree = await walk(root, '', path.basename(root));
  return { tree, problems };
}

export function findNode(tree, rel) {
  let node = tree;
  for (const part of rel ? rel.split('/') : []) {
    node = node?.children?.find((c) => c.name === part);
    if (!node) return null;
  }
  return node;
}

/** What the page needs to know about one entry, without its children. */
export function publicNode(n) {
  return {
    name: n.name, rel: n.rel, dir: n.dir, size: n.size, files: n.files, mtime: n.mtime, recent: n.recent,
    link: n.link, unreadable: n.unreadable, count: n.children?.length ?? 0, info: describe(n.rel),
  };
}
