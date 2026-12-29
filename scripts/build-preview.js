// Writes preview/index.html: one self-contained page with made-up sample data, for showing what the app looks like.
// It never reads a real .claude folder.
import fs from 'node:fs/promises';
import { makeDemo } from '../src/demo.js';
import { buildReport } from '../src/report.js';
import { publicNode } from '../src/folder.js';
import { viewFile } from '../src/server.js';
import { searchSessions } from '../src/sessions.js';

const demo = await makeDemo();
try {
  const { report, tree, sessions } = await buildReport({ root: demo.root, stateFile: demo.stateFile, demo: true });
  report.root = '/Users/sample/.claude';
  const data = { '/api/report': { status: 'ready', report } };
  const shown = await searchSessions(sessions, { root: demo.root });
  for (const s of shown.sessions) Object.assign(s, { there: true, command: `cd ${s.cwd} && claude --resume ${s.id}` });
  data['/api/sessions?q=&project=&limit=50'] = shown;
  const visit = async (node) => {
    const kids = node.children ?? [];
    const key = encodeURIComponent(node.rel);
    data[`/api/folder?path=${key}`] = { ...publicNode(node), children: kids.slice(0, 40).map(publicNode), more: Math.max(0, kids.length - 40) };
    if (!node.dir) {
      const f = await viewFile(demo.root, node.rel);
      if (f.status === 200) data[`/api/file?path=${key}`] = { text: f.text.replaceAll(demo.home, '/Users/sample'), truncated: f.truncated };
    }
    for (const k of kids.slice(0, 40)) await visit(k);
  };
  await visit(tree);
  const read = (f) => fs.readFile(new URL(`../public/${f}`, import.meta.url), 'utf8');
  const [html, css, js] = await Promise.all([read('index.html'), read('style.css'), read('app.js')]);
  const safe = JSON.stringify(data).replace(/</g, '\\u003c');
  const page = html
    .replace(/<link rel="icon"[^>]*>\n/, '')
    .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>\n${css}</style>`)
    .replace(/<script type="module"[^>]*><\/script>/, () => `<script>globalThis.__DOTLENS_STATIC__ = ${safe};</script>\n<script type="module">\n${js}</script>`)
    .replace('<title>dotlens</title>', '<title>dotlens preview</title>\n<meta name="claude:search" content="Preview of dotlens, a local dashboard that explains a .claude folder and shows how often each skill, command and subagent is used. All data is made up. Overview, tools, folder and method pages.">');
  await fs.mkdir(new URL('../preview/', import.meta.url), { recursive: true });
  await fs.writeFile(new URL('../preview/index.html', import.meta.url), page);
  console.log(`preview/index.html, ${Math.round(page.length / 1000)} KB`);
} finally {
  await demo.remove();
}
