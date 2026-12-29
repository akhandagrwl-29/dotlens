// Writes one self-contained page with made-up sample data, for showing what the app looks like.
// With no argument it goes to preview/index.html. With --site it becomes the live demo of the website, docs/demo/index.html.
// It never reads a real .claude folder.
import fs from 'node:fs/promises';
import { makeDemo } from '../src/demo.js';
import { buildReport } from '../src/report.js';
import { publicNode } from '../src/folder.js';
import { viewFile } from '../src/server.js';
import { searchSessions } from '../src/sessions.js';

const site = process.argv.includes('--site');
const dir = site ? 'docs/demo' : 'preview';
const demo = await makeDemo();
try {
  const { report, tree, sessions } = await buildReport({ root: demo.root, stateFile: demo.stateFile, demo: true });
  report.root = '/Users/sample/.claude';
  const data = { '/api/report': { status: 'ready', report } };
  const shown = await searchSessions(sessions, { root: demo.root, limit: 1000 });
  for (const s of shown.sessions) Object.assign(s, { there: true, command: `cd ${s.cwd} && claude --resume ${s.id}` });
  data['/api/sessions'] = shown;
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
  // There is no server here, so the search looks at titles, branches, folders and IDs, not at what was said.
  const answer = (data) => new Proxy(data, {
    get(all, url) {
      if (!String(url).startsWith('/api/sessions?')) return all[url];
      const ask = new URLSearchParams(String(url).split('?')[1]);
      const list = all['/api/sessions'];
      const words = [...ask.get('q').toLowerCase().matchAll(/"([^"]+)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
      const hits = list.sessions.filter((s) => (!ask.get('project') || s.cwd === ask.get('project')) && words.every((w) => `${s.title} ${s.branch} ${s.cwd} ${s.id}`.toLowerCase().includes(w)));
      return { ...list, words, total: hits.length, sessions: hits.slice(0, Number(ask.get('limit'))) };
    },
  });
  const page = html
    .replace(/<link rel="icon"[^>]*>\n/, site ? '<link rel="icon" href="../icon.svg" type="image/svg+xml">\n' : '')
    .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>\n${css}</style>`)
    .replace(/<script type="module"[^>]*><\/script>/, () => `<script>globalThis.__DOTLENS_STATIC__ = (${answer})(${safe});</script>\n<script type="module">\n${js}</script>`)
    .replace('<title>dotlens</title>', site ? '<title>dotlens live demo</title>' : '<title>dotlens preview</title>\n<meta name="claude:search" content="Preview of dotlens, a local dashboard that explains a .claude folder and shows how often each skill, command and subagent is used. All data is made up. Overview, tools, folder and method pages.">');
  await fs.mkdir(new URL(`../${dir}/`, import.meta.url), { recursive: true });
  await fs.writeFile(new URL(`../${dir}/index.html`, import.meta.url), page);
  console.log(`${dir}/index.html, ${Math.round(page.length / 1000)} KB`);
} finally {
  await demo.remove();
}
