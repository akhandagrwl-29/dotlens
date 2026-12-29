// dotlens page. Everything from disk is untrusted text: it is only ever added with textContent.
const $ = (s) => document.querySelector(s);
const main = $('#main');
const tip = $('#tip');
const fixed = globalThis.__DOTLENS_STATIC__ ?? null; // Set only by scripts/build-preview.js.

let key = null;
let report = null;
let loads = 0;
let routes = 0;
let where = ''; // Current page in a preview, where the address bar can't be used.

// ---------- small helpers

function el(tag, props = {}, ...kids) {
  const svg = ['svg', 'rect', 'line', 'path', 'text', 'g'].includes(tag);
  const n = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'width%') n.style.width = `${v}%`;
    else if (k === 'height%') n.style.height = `${v}%`;
    else if (k === 'grow') n.style.flexGrow = v;
    else n.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
  }
  n.append(...kids.flat(9).filter((k) => k !== null && k !== undefined && k !== false));
  return n;
}
const card = (title, sub, ...kids) => el('section', { cls: 'card' }, el('h2', {}, title), sub && el('p', { cls: 'sub' }, sub), ...kids);
const n0 = (n) => Number(n ?? 0).toLocaleString('en');
const short = (n) => (n < 10000 ? n0(n) : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n));
const many = (n, one, more = `${one}s`) => `${n0(n)} ${n === 1 ? one : more}`;
const pct = (x) => `${Math.round(x * 100)}%`;
function bytes(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < 4) { n /= 1000; i++; }
  return `${i && n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}
const date = (ms) => new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' }).format(ms);
const dayName = (key) => new Intl.DateTimeFormat('en', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${key}T12:00:00`));
function ago(ms) {
  if (!ms) return 'Never';
  const d = Math.floor((report.generatedAt - ms) / 86400000);
  if (d <= 0) return 'Today';
  if (d === 1) return 'Yesterday';
  if (d < 45) return `${d} days ago`;
  return d < 700 ? `${Math.round(d / 30.4)} months ago` : `${Math.round(d / 365)} years ago`;
}
const KIND = { skill: 'Skill', agent: 'Subagent', command: 'Command', mcp: 'MCP server' };
const LEVEL = { high: 'High', medium: 'Medium', low: 'Low' };
const NO_SCORE = { none: 'No recorded use', few: 'Too few runs to judge', old: 'Records too old to judge' };

function showTip(ev, value, label) {
  tip.replaceChildren(el('b', {}, value), label);
  tip.hidden = false;
  const box = ev.target.getBoundingClientRect();
  const x = ev.clientX || box.left + box.width / 2;
  const y = ev.clientY || box.top;
  tip.style.left = `${Math.max(8, Math.min(x + 12, innerWidth - tip.offsetWidth - 8))}px`;
  tip.style.top = `${Math.max(8, y - tip.offsetHeight - 12)}px`;
}
const hideTip = () => { tip.hidden = true; };
const tipOn = (value, label) => ({ onpointermove: (e) => showTip(e, value, label), onpointerleave: hideTip, onfocus: (e) => showTip(e, value, label), onblur: hideTip });

// ---------- talking to the local server

async function api(url, method = 'GET') {
  if (fixed) return fixed[url] ?? { error: 'Not part of this preview.' };
  const res = await fetch(url, { method, headers: { 'x-dotlens-key': key ?? '' } });
  const body = await res.json().catch(() => ({ error: 'Unreadable answer.' }));
  if (res.status === 401) throw Object.assign(new Error(body.error), { locked: true });
  return body;
}

function takeKey() {
  const m = /^#key=([\w-]+)$/.exec(location.hash);
  try {
    if (m) sessionStorage.setItem('dotlens-key', m[1]);
    key = m?.[1] ?? sessionStorage.getItem('dotlens-key');
  } catch {
    key = m?.[1] ?? key;
  }
  if (m) history.replaceState(null, '', '#/'); // Keep the key out of the address bar and history.
}

async function load() {
  const mine = ++loads;
  $('#refresh').disabled = true;
  try {
    for (;;) {
      const r = await api('/api/report');
      if (mine !== loads) return;
      if (r.status === 'ready') {
        report = r.report;
        break;
      }
      if (r.status === 'failed') return message('The folder could not be read', r.error);
      if (!report) waiting(r);
      await new Promise((ok) => setTimeout(ok, 250));
    }
    route();
  } catch (e) {
    if (e.locked) message('This page needs its key', 'Open the full address that dotlens printed in the terminal.');
    else message('dotlens has stopped', 'Start it again in the terminal, then open the new address.');
  } finally {
    $('#refresh').disabled = !!fixed;
  }
}

function message(title, text) {
  main.replaceChildren(el('div', { cls: 'wait' }, el('h1', {}, title), el('p', {}, text)));
}
function waiting({ done = 0, total = 0 }) {
  main.replaceChildren(el('div', { cls: 'wait' }, el('h1', {}, 'Reading your folder'), el('p', {}, total ? `${n0(done)} of ${many(total, 'conversation file')}` : 'Looking for files'), el('div', { cls: 'track' }, el('i', { 'width%': total ? (100 * done) / total : 3 }))));
}

// ---------- overview

/** Redrawn at the width it really has, so that the labels stay readable on a phone. */
function activityChart(days) {
  const box = el('div', { cls: 'chart' }, activitySvg(days, 1080));
  let last = 0;
  if (globalThis.ResizeObserver) {
    new ResizeObserver(() => {
      const width = Math.round(box.clientWidth);
      if (!width || width === last) return;
      last = width;
      box.replaceChildren(activitySvg(days, width));
    }).observe(box);
  }
  return box;
}

function activitySvg(days, W) {
  const H = 210, L = 34, B = 24, T = 8;
  const every = W < 520 ? 30 : 15;
  const top = days.reduce((m, d) => Math.max(m, d.prompts), 0);
  const raw = Math.max(1, top / 4);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].find((s) => s * mag >= raw) * mag);
  const max = step * Math.max(1, Math.ceil(top / step));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const slot = (W - L) / days.length;
  const w = Math.max(1, Math.min(24, slot - (slot > 5 ? 2 : 1)));
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Messages you sent per day over ${days.length} days` });
  for (let v = 0; v <= max; v += step) {
    svg.append(el('line', { x1: L, x2: W, y1: y(v), y2: y(v), cls: v ? 'grid-line' : 'axis' }), el('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, n0(v)));
  }
  days.forEach((d, i) => {
    const x = L + i * slot + (slot - w) / 2;
    const h = y(0) - y(d.prompts);
    const r = Math.min(4, w / 2, h);
    svg.append(
      el('rect', { x: L + i * slot, y: T, width: slot, height: H - T - B, cls: 'hit', tabindex: d.prompts ? 0 : null, 'aria-label': d.prompts ? `${dayName(d.day)}: ${many(d.prompts, 'message')}` : null, ...tipOn(many(d.prompts, 'message'), `${dayName(d.day)}, ${many(d.sessions, 'session')}`) }),
      el('path', { cls: 'bar', 'pointer-events': 'none', d: h > 0 ? `M${x} ${y(0)}V${y(0) - h + r}Q${x} ${y(0) - h} ${x + r} ${y(0) - h}H${x + w - r}Q${x + w} ${y(0) - h} ${x + w} ${y(0) - h + r}V${y(0)}Z` : '' }),
    );
    if (i % every === Math.floor(every / 2)) svg.append(el('text', { x: x + w / 2, y: H - 4, 'text-anchor': 'middle' }, new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short' }).format(new Date(`${d.day}T12:00:00`))));
  });
  return svg;
}

const itemLink = (i) => `#/tools/${encodeURIComponent(i.id)}`;

/** One row per tool, one cell per day: when each tool was used in the last 30 days. */
function usageGrid(list) {
  const max = list.reduce((m, i) => Math.max(m, ...i.usage.spark), 1);
  const level = (v) => (v ? Math.max(1, Math.ceil((4 * Math.log1p(v)) / Math.log1p(max))) : 0);
  const day = (n) => {
    const d = new Date(report.generatedAt);
    d.setDate(d.getDate() - n);
    return new Intl.DateTimeFormat('en', { weekday: 'short', day: 'numeric', month: 'short' }).format(d);
  };
  // Two servers can share a name, such as the Slack of a plugin and the one of claude.ai.
  const label = (i) => (list.some((o) => o !== i && o.name === i.name) ? `${i.name} (${i.source.label})` : i.name);
  return el('div', { cls: 'punch' },
    el('ol', {}, list.map((i) => el('li', {},
      el('a', { cls: 'nm', href: itemLink(i), title: label(i) }, label(i)),
      el('span', { cls: 'cells', role: 'img', 'aria-label': `Used on ${many(i.usage.spark.filter(Boolean).length, 'day')} of the last 30` }, i.usage.spark.map((v, d) => el('i', { cls: `l${level(v)}`, ...(v ? tipOn(many(v, 'use'), `${i.name}, ${day(29 - d)}`) : {}) }))),
      el('b', {}, short(i.usage.uses))))),
    el('div', { cls: 'under' }, el('span'), el('span', { cls: 'ends' }, el('span', {}, day(29)), el('span', { cls: 'key' }, 'Fewer', [1, 2, 3, 4].map((l) => el('i', { cls: `l${l}` })), 'more'), el('span', {}, 'Today')), el('span', { cls: 'tot' }, 'All uses')));
}

function storage(folder) {
  const all = folder.children.filter((c) => c.size > 0).sort((a, b) => b.size - a.size);
  const parts = all.slice(0, 5).map((c, i) => ({ name: c.info.known ? c.info.title : c.name, size: c.size, href: `#/folder/${encodeURI(c.rel)}`, k: `k${i + 1}` }));
  const rest = all.slice(5).reduce((s, c) => s + c.size, 0);
  if (rest) parts.push({ name: 'Everything else', size: rest, href: '#/folder', k: 'k0' });
  if (!parts.length) return el('p', { cls: 'empty' }, 'The folder is empty.');
  return [
    el('div', { cls: 'split' }, parts.map((p) => el('a', { cls: p.k, grow: p.size / folder.size, href: p.href, 'aria-label': `${p.name}: ${bytes(p.size)}`, ...tipOn(bytes(p.size), `${p.name}, ${pct(p.size / folder.size)}`) }))),
    el('ul', { cls: 'legend' }, parts.map((p) => el('li', {}, el('span', { cls: `sw ${p.k}`, 'aria-hidden': 'true' }), el('a', { cls: 'nm', href: p.href }, p.name), el('span', { cls: 'amt' }, bytes(p.size))))),
  ];
}

function home() {
  const { summary: s, window: w, items } = report;
  const span = w.from ? `since ${date(w.from)}` : 'no conversations found';
  const used = items.filter((i) => i.usage.uses);
  const own = items.filter((i) => i.kind !== 'mcp' && i.source.id !== 'other' && !i.off);
  const idle = own.filter((i) => !i.usage.uses).length;
  const title = !used.length ? 'Your .claude folder' : `You use ${used[0].name} the most${idle ? `, and ${n0(idle)} of your ${n0(own.length)} tools have no recorded use` : ''}`;
  const tile = (label, value, note) => el('div', { cls: 'card tile' }, el('p', { cls: 'label' }, label), el('p', { cls: 'value' }, value), el('p', { cls: 'note' }, note));
  return el('div', { cls: 'stack' },
    el('section', { cls: 'hero' }, el('div', { cls: 'in' },
      el('h1', {}, title),
      el('p', {}, el('span', { cls: 'mono' }, report.root), `, ${bytes(s.size)} in ${many(s.files, 'file')}.`, w.from ? ` The conversations here go back to ${date(w.from)}. Claude Code normally deletes them after ${many(w.keptDays, 'day')}, so older use may be missing.` : ' It holds no conversations yet.'),
      used.length ? usageGrid(used.slice(0, 10)) : null)),
    el('div', { cls: 'tiles' },
      tile('Sessions', short(s.sessions), span),
      tile('Messages you sent', short(s.prompts), `on ${many(s.activeDays, 'day')}`),
      tile('Skill and command runs', short(s.skillRuns), span),
      tile('Subagent runs', short(s.agentRuns), span)),
    card('Messages per day', 'The last 90 days. A gap can mean that Claude Code already deleted that day\'s conversations.', activityChart(report.daily)),
    el('div', { cls: 'grid two' },
      card('Worth a look', 'Things in the folder that you may want to change.', el('ul', { cls: 'notes' }, report.insights.length
        ? report.insights.map((n) => el('li', {}, el('span', { cls: `dot ${n.level}`, 'aria-label': n.level === 'problem' ? 'Problem' : 'Suggestion' }, n.level === 'problem' ? '!' : 'i'), el('div', {}, el('b', {}, n.link ? el('a', { href: n.link }, n.title) : n.title), el('p', { cls: 'soft small' }, n.text))))
        : el('li', {}, el('span', { cls: 'dot fine', 'aria-hidden': 'true' }, '✓'), el('p', {}, 'Nothing stands out.')))),
      card('What takes up space', `${bytes(s.size)} in total`, storage(report.folder))),
  );
}

// ---------- tools

function spark(values, label) {
  const max = Math.max(1, ...values);
  return el('div', { cls: 'spark', role: 'img', 'aria-label': `${n0(values.reduce((a, b) => a + b, 0))} ${label} in the last 30 days`, ...tipOn(n0(values.reduce((a, b) => a + b, 0)), `${label} in the last 30 days`) }, values.map((v) => el('i', { cls: v ? '' : 'z', 'height%': v ? Math.max(12, (100 * v) / max) : 0 })));
}

function meter(e) {
  if (e.state !== 'ok') return el('span', { cls: 'soft small' }, NO_SCORE[e.state]);
  return el('div', { cls: 'meter' }, el('b', {}, String(e.score)), el('div', { cls: 'track' }, el('i', { 'width%': e.score })), el('span', { cls: 'word' }, LEVEL[e.level]));
}

const view = { kind: 'all', q: '', sort: 'uses', show: 'all' };

function tools(params) {
  if (params.has('show')) view.show = params.get('show') === 'unused' ? 'unused' : 'all';
  const kinds = ['skill', 'command', 'agent', 'mcp'].filter((k) => report.items.some((i) => i.kind === k));
  if (view.kind !== 'all' && !kinds.includes(view.kind)) view.kind = 'all';
  const body = el('tbody');
  const count = el('p', { cls: 'soft small', role: 'status' });

  const draw = () => {
    const q = view.q.trim().toLowerCase();
    const score = (i) => i.usage.estimate.score ?? -1;
    const by = {
      uses: (a, b) => b.usage.uses - a.usage.uses,
      score: (a, b) => score(b) - score(a) || b.usage.uses - a.usage.uses,
      last: (a, b) => (b.usage.last ?? 0) - (a.usage.last ?? 0),
      name: (a, b) => a.name.localeCompare(b.name),
    }[view.sort];
    const list = report.items.filter((i) => (view.kind === 'all' || i.kind === view.kind) && (view.show === 'all' || !i.usage.uses) && (!q || `${i.name} ${i.description} ${i.source.label}`.toLowerCase().includes(q))).sort((a, b) => by(a, b) || a.name.localeCompare(b.name));
    count.textContent = many(list.length, 'result');
    body.replaceChildren(...(list.length ? list.map((i) => el('tr', { cls: 'row' },
      el('td', {}, el('div', { cls: 'names' }, el('a', { cls: 'title', href: itemLink(i) }, i.name), el('span', { cls: 'tag' }, KIND[i.kind]), i.source.id !== 'you' && el('span', { cls: 'tag' }, i.source.label), i.off && el('span', { cls: 'tag' }, 'Off')), el('p', { cls: 'desc', title: i.description }, i.description || 'No description')),
      el('td', { cls: 'num' }, n0(i.usage.uses)),
      el('td', { cls: 'small c-last' }, ago(i.usage.last)),
      el('td', { cls: 'c-spark' }, spark(i.usage.spark, i.kind === 'mcp' ? 'calls' : 'runs')),
      el('td', {}, meter(i.usage.estimate)))) : [el('tr', {}, el('td', { colspan: 5, cls: 'empty' }, 'Nothing matches.'))]));
  };
  const chips = el('div', { cls: 'chips', role: 'group', 'aria-label': 'Kind' }, [['all', 'All'], ...kinds.map((k) => [k, `${KIND[k]}s`])].map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(view.kind === k), onclick: (e) => { view.kind = k; for (const b of chips.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); draw(); } }, label)));
  const pick = (label, field, opts) => el('select', { 'aria-label': label, onchange: (e) => { view[field] = e.target.value; draw(); } }, opts.map(([v, t]) => el('option', { value: v, selected: view[field] === v }, t)));
  draw();

  return el('div', { cls: 'stack' },
    el('div', { cls: 'head' }, el('h1', {}, 'Tools'), el('p', {}, 'Skills, commands, subagents and MCP servers. Uses are counted from your records. Usefulness is an ', el('a', { href: '#/method' }, 'estimate'), ', because Claude Code does not record it.')),
    el('div', {}, el('div', { cls: 'filters' }, chips, el('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search tools', value: view.q, oninput: (e) => { view.q = e.target.value; draw(); } }), pick('Show', 'show', [['all', 'Used and unused'], ['unused', 'Only unused']]), pick('Sort by', 'sort', [['uses', 'Most used'], ['score', 'Most useful'], ['last', 'Last used'], ['name', 'Name']])), count),
    el('section', { cls: 'card' }, el('div', { cls: 'scroll' }, el('table', { cls: 'items' }, el('thead', {}, el('tr', {}, el('th', { cls: 'c-name' }, 'Name'), el('th', { cls: 'c-uses num' }, 'Uses'), el('th', { cls: 'c-last' }, 'Last used'), el('th', { cls: 'c-spark' }, 'Last 30 days'), el('th', { cls: 'c-est' }, 'Usefulness (estimate)'))), body))),
    report.plugins.length ? card('Plugins', 'Packages of skills, commands and subagents.', el('div', { cls: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Plugin', 'From', 'Contains', 'State'].map((h) => el('th', {}, h)))), el('tbody', {}, report.plugins.map((p) => el('tr', {}, el('td', {}, el('b', {}, p.name), el('p', { cls: 'soft small' }, p.description)), el('td', {}, p.market || 'Unknown'), el('td', {}, [[p.skills, 'skill'], [p.commands, 'command'], [p.agents, 'subagent']].filter(([n]) => n).map(([n, t]) => many(n, t)).join(', ') || 'Other parts'), el('td', {}, p.missing ? 'Files missing' : p.enabled === false ? 'Off' : p.enabled ? 'On' : 'Not set here'))))))) : null,
    report.hooks.length ? card('Hooks', 'Commands from settings.json that run by themselves. How often they run is not recorded in a way this app can count.', el('div', { cls: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['When', 'For', 'Runs'].map((h) => el('th', {}, h)))), el('tbody', {}, report.hooks.map((h) => el('tr', {}, el('td', {}, h.event), el('td', {}, h.matcher), el('td', { cls: 'mono' }, h.run || h.type))))))) : null,
  );
}

function toolPage(id) {
  const i = report.items.find((x) => x.id === id);
  if (!i) return el('div', { cls: 'wait' }, el('h1', {}, 'Not found'), el('p', {}, el('a', { href: '#/tools' }, 'Back to tools')));
  const u = i.usage;
  const e = u.estimate;
  const t = u.trouble;
  const fact = (label, value, note) => el('div', {}, el('dt', {}, label), el('dd', {}, value, note && el('small', {}, note)));
  const unit = i.kind === 'mcp' ? 'call' : 'run';
  const from = [
    ['Conversation files', u.records.transcripts, 'Each run, with its result. Deleted over time.'],
    ['Claude Code\'s own counter', u.records.counter, 'A total kept in ~/.claude.json. It outlives the conversations.'],
    ['Prompt history', u.records.typed, 'Times you typed it as a /command.'],
  ].filter(([, n]) => n !== null);
  const w = report.method.weights;
  const why = [t.failed && many(t.failed, 'error'), t.interrupted && `${n0(t.interrupted)} interrupted`, t.declined && `${n0(t.declined)} declined by you`, t.corrected && `${n0(t.corrected)} followed by a message that reads like a correction`].filter(Boolean).join(', ');

  const estimateCard = card('Usefulness estimate', 'A formula, not a measurement. Claude Code does not record whether something helped.',
    e.state === 'ok'
      ? [el('div', { cls: 'big' }, el('b', {}, String(e.score)), el('span', { cls: 'soft' }, `of 100, ${LEVEL[e.level].toLowerCase()}`)),
        el('ul', { cls: 'parts' }, [
          ['Clean runs', `${n0(e.clean)} of ${n0(e.runs)} had no sign of trouble`, e.parts.clean, null],
          ['How often', `${many(e.last30, unit)} in the last 30 days`, e.parts.often, w.often],
          ['How recently', `Last ${unit}: ${ago(u.last).toLowerCase()}`, e.parts.recent, w.recent],
        ].map(([name, note, part, weight]) => el('li', {}, el('div', {}, el('b', {}, name), el('p', { cls: 'soft small' }, note)), el('div', { cls: 'track' }, el('i', { 'width%': 100 * part })), el('span', { cls: 'pts' }, weight === null ? pct(part) : `${Math.round(100 * part * weight)}/${Math.round(100 * weight)}`)))),
        el('p', { cls: 'soft small' }, `${pct(e.parts.clean)} clean runs × ${pct(e.activity)} activity. Activity is ${pct(w.base)} plus the points for how often and how recently.`)]
      : el('p', {}, e.state === 'few' ? `Only ${many(e.runs, `recorded ${unit}`)} so far. An estimate needs at least ${report.method.minRuns}.` : e.state === 'old' ? 'It was used, but the conversations that would show how it went are gone.' : 'There is no recorded use, so there is nothing to estimate from.'),
    why ? el('p', { cls: 'callout' }, `Signs of trouble: ${why}.`) : null);

  const fileBox = el('div');
  if (i.file) {
    api(`/api/file?path=${encodeURIComponent(i.file)}`).then((f) => fileBox.replaceChildren(f.error ? el('p', { cls: 'soft' }, f.error) : el('pre', { cls: 'file', tabindex: 0 }, f.text), f.truncated ? el('p', { cls: 'soft small' }, 'Only the first part is shown.') : ''), () => {});
  }
  return el('div', { cls: 'stack' },
    el('div', { cls: 'head' }, el('a', { cls: 'back', href: '#/tools' }, '← Tools'), el('h1', {}, i.name), el('div', { cls: 'badges' }, el('span', { cls: 'tag' }, KIND[i.kind]), el('span', { cls: 'tag' }, i.source.plugin ? `From the ${i.source.label} plugin` : i.source.label), i.off && el('span', { cls: 'tag' }, 'Off'), i.manualOnly && el('span', { cls: 'tag' }, 'Only you can start it')), el('p', {}, i.description || 'It has no description.')),
    el('section', { cls: 'card' }, el('dl', { cls: 'facts' },
      fact('Uses', n0(u.uses), u.last ? `last ${ago(u.last).toLowerCase()}` : 'none recorded'),
      u.sessions ? fact('Spread', many(u.sessions, 'session'), `in ${many(u.projects, 'project')}`) : null,
      u.records.transcripts && i.kind !== 'mcp' ? fact('Started by', [[u.by.you, 'you'], [u.by.claude, 'Claude'], [u.by.subagent, 'subagents']].filter(([n]) => n).map(([n, who]) => `${who} ${n0(n)}`).join(', ')) : null,
      u.listedIn !== null && !i.manualOnly && i.source.id !== 'other' ? fact('Offered to Claude', many(u.listedIn, 'session'), `used in ${n0(u.sessions)}`) : null,
      u.perUse ? fact('Text written per use', `about ${short(u.perUse)}`, 'tokens, as Claude Code attributes them') : null,
      i.listingTokens ? fact('Cost in every session', `up to ${n0(i.listingTokens)}`, 'tokens for its name and description. Claude Code may shorten it') : null,
      i.bodyTokens ? fact('Cost when used', `about ${short(i.bodyTokens)}`, 'tokens for its instructions') : null,
      i.model ? fact('Model', i.model) : null)),
    el('div', { cls: 'grid two' }, estimateCard,
      card('Where the count comes from', 'These records overlap, so the highest one is used. They are never added up.',
        from.length ? el('ul', { cls: 'parts' }, from.map(([name, n, note]) => el('li', {}, el('div', {}, el('b', {}, name), el('p', { cls: 'soft small' }, note)), el('span'), el('span', { cls: 'pts' }, n0(n))))) : el('p', { cls: 'soft' }, 'No records.'),
        el('p', { cls: 'soft small' }, 'Last 30 days'), spark(u.spark, `${unit}s`))),
    i.file ? card('The file', null, el('p', { cls: 'soft small' }, el('a', { cls: 'mono', href: `#/folder/${encodeURI(i.file)}` }, i.file), '. Values that look like passwords or keys are hidden.'), fileBox) : null);
}

// ---------- sessions

const find = { q: '', project: '', limit: 50 };

function marked(text, words) {
  if (!words.length) return text;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text.split(re).map((t, i) => (i % 2 ? el('mark', {}, t) : t));
}

async function copy(button, text) {
  const before = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    prompt('Copy this:', text);
  }
  setTimeout(() => { button.textContent = before; }, 1500);
}

function sessionRow(s, words, canOpen) {
  const note = el('p', { cls: 'small soft', role: 'status' });
  const button = (label, onclick, off = false) => el('button', { type: 'button', cls: 'btn', disabled: off, onclick }, label);
  const resume = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    const r = await api(`/api/resume?id=${encodeURIComponent(s.id)}`, 'POST').catch(() => ({ error: 'dotlens has stopped. Start it again in the terminal.' }));
    note.textContent = r.error ?? 'Opened in a new Terminal window.';
    setTimeout(() => { b.disabled = false; }, 2000);
  };
  const why = s.open ? 'Open in Claude Code now, so it is not opened twice.' : !s.there ? 'The folder it started in is gone. Claude Code can only resume a session from there.' : '';
  note.textContent = why;
  return el('li', {},
    el('div', { cls: 'names' }, el('b', {}, marked(s.title, words)), s.open && el('span', { cls: 'tag' }, 'Open now'), s.worktree && el('span', { cls: 'tag' }, 'Worktree'), !s.there && el('span', { cls: 'tag' }, 'Folder gone')),
    el('p', { cls: 'soft small' }, `${ago(s.last)}, ${many(s.prompts, 'message')}`, s.branch ? [', branch ', el('span', { cls: 'mono' }, marked(s.branch, words))] : '', ...s.prs.slice(-3).map((u) => [', ', el('a', { href: u, target: '_blank', rel: 'noreferrer' }, u.split('/').slice(-3).join(' ').replace(/ (pull|merge_requests) /, ' #'))])),
    el('p', { cls: 'soft small mono where' }, marked(s.cwd, words), s.movedTo ? `, later in ${s.movedTo}` : ''),
    s.parts.length ? el('ul', { cls: 'hits' }, s.parts.map((p) => el('li', {}, el('span', { cls: 'soft' }, p.who === 'you' ? 'You: ' : 'Claude: '), marked(p.text, words))), s.matches > s.parts.length ? el('li', { cls: 'soft' }, `and ${many(s.matches - s.parts.length, 'more message')}`) : null) : null,
    el('div', { cls: 'acts' }, canOpen && button('Resume in Terminal', resume, s.open || !s.there), button('Copy resume command', (e) => copy(e.currentTarget, s.command), !s.there), button('Copy session ID', (e) => copy(e.currentTarget, s.id))),
    note);
}

async function sessionsPage() {
  const list = el('ul', { cls: 'sessions' });
  const count = el('p', { cls: 'soft small', role: 'status' });
  const more = el('button', { type: 'button', cls: 'btn', onclick: () => { find.limit += 50; draw(); } }, 'Show more');
  const project = el('select', { 'aria-label': 'Project', onchange: (e) => { find.project = e.target.value; find.limit = 50; draw(); } });
  let turn = 0;
  const draw = async () => {
    const mine = ++turn;
    const r = await api(`/api/sessions?${new URLSearchParams(find)}`).catch(() => ({ error: 'dotlens has stopped. Start it again in the terminal, then open the new address.' }));
    if (mine !== turn) return;
    if (r.error) { count.textContent = r.error; list.replaceChildren(); more.hidden = true; return; }
    if (!project.children.length) project.append(el('option', { value: '' }, 'All projects'), ...r.projects.map((p) => el('option', { value: p.path, title: p.path, selected: p.path === find.project }, `${p.name} (${p.count})`)));
    count.textContent = find.q.trim() || find.project ? `${n0(r.total)} of ${many(r.all, 'session')}` : many(r.all, 'session');
    list.replaceChildren(...(r.sessions.length ? r.sessions.map((s) => sessionRow(s, r.words, r.canOpen)) : [el('li', { cls: 'empty' }, r.all ? 'Nothing matches.' : 'There are no sessions here.')]));
    more.hidden = r.total <= r.sessions.length;
  };
  let wait;
  const input = el('input', { type: 'search', placeholder: 'Search what was said, titles, branches, folders or IDs', 'aria-label': 'Search sessions', value: find.q, oninput: (e) => { find.q = e.target.value; find.limit = 50; clearTimeout(wait); wait = setTimeout(draw, 150); } });
  await draw();
  return el('div', { cls: 'stack' },
    el('div', { cls: 'head' }, el('h1', {}, 'Sessions'), el('p', {}, 'Every conversation still in this folder, newest first. All your words must appear. Put a phrase in "quotes" to keep it together. Command output and file contents are not searched.')),
    el('div', {}, el('div', { cls: 'filters' }, input, project), count),
    el('section', { cls: 'card' }, list, more));
}

// ---------- folder

const icon = (dir) => el('svg', { viewBox: '0 0 18 18', cls: 'ic', 'aria-hidden': 'true' }, el('path', { d: dir ? 'M2 5.2c0-.9.6-1.5 1.5-1.5h3.2l1.6 1.8h6.2c.9 0 1.5.6 1.5 1.5v5.8c0 .9-.6 1.5-1.5 1.5h-11c-.9 0-1.5-.6-1.5-1.5z' : 'M4.5 2h6l3 3v11h-9zM10.5 2v3h3' }));
const BY = { you: 'Written by you', claude: 'Written by Claude Code', both: 'Written by you and Claude Code', other: 'Not from Claude Code', unknown: 'Origin unknown' };
const HOLDS = { private: 'Can hold private text', secret: 'Holds credentials' };

async function folder(rel) {
  let node = await api(`/api/folder?path=${encodeURIComponent(rel)}`);
  if (node.error) return el('div', { cls: 'wait' }, el('h1', {}, 'Not found'), el('p', {}, el('a', { href: '#/folder' }, 'Back to the folder')));
  const selected = node;
  if (!node.dir) node = await api(`/api/folder?path=${encodeURIComponent(rel.split('/').slice(0, -1).join('/'))}`);
  const parts = node.rel ? node.rel.split('/') : [];
  const href = (r) => `#/folder/${encodeURI(r).replace(/[?#]/g, encodeURIComponent)}`;
  const max = Math.max(1, ...node.children.map((c) => c.size));
  const crumbs = el('nav', { cls: 'crumbs', 'aria-label': 'Path' }, el('a', { href: '#/folder' }, '.claude'), parts.map((p, i) => [el('span', {}, '/'), el('a', { href: href(parts.slice(0, i + 1).join('/')) }, p)]));
  const about = selected.rel ? selected.info : { title: 'The .claude folder', what: 'Everything Claude Code keeps for you: what you set up, and what it records while you work.', by: 'both', keep: 'Do not delete the whole folder: you would lose your settings, tools and conversations.', holds: 'private' };
  const users = report.items.filter((i) => i.file && (i.file === selected.rel || (selected.dir && selected.rel && i.file.startsWith(`${selected.rel}/`))));
  const uses = users.reduce((s, i) => s + i.usage.uses, 0);
  const instr = report.instructions.find((i) => i.file === selected.rel);
  const row = (label, ...v) => el('div', {}, el('dt', {}, label), el('dd', {}, ...v));
  const fileBox = el('div');
  if (!selected.dir && about.view && !about.holds) api(`/api/file?path=${encodeURIComponent(selected.rel)}`).then((f) => fileBox.replaceChildren(f.error ? el('p', { cls: 'callout' }, f.error) : el('pre', { cls: 'file', tabindex: 0 }, f.text)), () => {});

  return el('div', { cls: 'stack' },
    el('div', { cls: 'head' }, el('h1', {}, 'Folder'), el('p', {}, 'Pick a file or folder to see what it does, how much it is used and whether it is safe to delete.')),
    el('div', { cls: 'explorer' },
      el('section', { cls: 'card' }, crumbs,
        node.children.length ? el('div', { cls: 'files' }, node.children.map((c) => el('a', { href: href(c.rel), 'aria-current': c.rel === selected.rel ? 'true' : null }, icon(c.dir), el('span', { cls: 'nm' }, el('span', { cls: 'path' }, c.name + (c.dir ? '/' : '')), el('span', { cls: 'what' }, c.info.title)), el('span', { cls: 'track', 'aria-hidden': 'true' }, el('i', { 'width%': (100 * c.size) / max })), el('span', { cls: 'size' }, c.link ? 'link' : bytes(c.size))))) : el('p', { cls: 'empty' }, node.unreadable ? 'This folder could not be read.' : 'This folder is empty.'),
        node.more ? el('p', { cls: 'soft small' }, `And ${many(node.more, 'more entry', 'more entries')}, not shown.`) : null),
      el('section', { cls: 'card side' }, el('h2', {}, about.title), el('div', { cls: 'badges' }, el('span', { cls: 'tag' }, BY[about.by]), about.holds && el('span', { cls: 'tag' }, HOLDS[about.holds])), el('p', {}, about.what),
        el('dl', {},
          users.length ? row('Use', users.length === 1 ? el('a', { href: itemLink(users[0]) }, `${many(uses, 'recorded use')}, ${users[0].usage.last ? ago(users[0].usage.last).toLowerCase() : 'never'}`) : `${many(uses, 'recorded use')} across ${n0(users.length)}. ${many(users.filter((i) => !i.usage.uses).length, 'was', 'were')} never used.`) : null,
          instr ? row('Use', instr.always ? `Read at the start of every session, about ${n0(instr.tokens)} tokens each time.` : `Read only for matching files, about ${n0(instr.tokens)} tokens.`) : null,
          row('Size', selected.dir ? `${bytes(selected.size)} in ${many(selected.files, 'file')}` : bytes(selected.size)),
          row('Last changed', `${ago(selected.mtime)}${selected.dir ? `, ${many(selected.recent, 'file')} in the last 7 days` : ''}`),
          selected.link ? row('Points to', el('span', { cls: 'mono' }, selected.link)) : null,
          row('If you delete it', about.keep)),
        fileBox,
        !selected.dir && about.holds ? el('p', { cls: 'callout' }, about.holds === 'secret' ? 'This app never opens this file.' : 'This app does not show this file here. What was said in conversations can be searched in the Sessions tab.') : null)));
}

// ---------- how it works

function method() {
  const w = report.method.weights;
  const r = report.records;
  const li = (...x) => el('li', {}, ...x);
  return el('div', { cls: 'prose' },
    el('div', { cls: 'head' }, el('h1', {}, 'How it works')),
    el('h2', {}, 'Uses'),
    el('p', {}, 'Claude Code leaves three records of what was used. They overlap, and each can miss some, so the highest one is shown.'),
    el('ul', {}, li(`Conversation files: every run and its result. ${many(r.transcripts, 'file')} read${r.unreadable ? `, ${n0(r.unreadable)} could not be read` : ''}${r.badLines ? `, ${many(r.badLines, 'damaged line')} skipped` : ''}. Claude Code normally deletes these after ${many(report.window.keptDays, 'day')}.`), li(`A counter in ~/.claude.json, for skills and commands. ${r.counter === 'ok' ? 'Found.' : 'Not found here.'}`), li(`Your prompt history, for commands you typed. ${r.history ? `${many(r.historyPrompts, 'prompt')} found.` : 'Not found here.'}`)),
    el('h2', {}, 'Usefulness'),
    el('p', {}, 'Claude Code does not record whether a skill helped you. This number is a formula over things that are recorded:'),
    el('ul', {},
      li(el('b', {}, 'Clean runs. '), 'The share of runs with no error, that you did not stop or decline, and where your next message did not read like a correction.'),
      li(el('b', {}, 'Activity. '), `This is ${pct(w.base)} at least. It rises by up to ${pct(w.often)} for how often: runs in the last 30 days, with full marks from 20. It rises by up to ${pct(w.recent)} for how recently: full marks within 7 days, falling to zero at 60 days.`)),
    el('p', {}, 'The number is the clean runs multiplied by the activity. So something you use every day that mostly goes wrong still scores low.'),
    el('p', {}, `With fewer than ${report.method.minRuns} recorded runs there is no number. 70 and up is called high, 45 and up medium, and the rest low.`),
    el('h2', {}, 'What it gets wrong'),
    el('ul', {},
      li('A skill you need twice a year scores low, even if it saves you a day each time.'),
      li('The correction check looks at the first words of your next message, in English only. "No, wrong file" counts. A polite complaint does not.'),
      li('A run with no sign of trouble is not proof of a good result.'),
      li('Runs inside a subagent have no message from you after them, so only errors count against them.'),
      li('Token figures for descriptions and instructions are the text length divided by four.')),
    el('h2', {}, 'Your privacy'),
    el('ul', {},
      li('The app listens only on this machine, and the address needs a key that changes at every start.'),
      li('It never goes online and never changes anything in the folder.'),
      li('The Sessions tab searches what you and Claude wrote and shows short pieces of it, so look before you share your screen. The text stays in this machine\'s memory while dotlens runs and is not saved. Every other tab shows counts only. It never opens your login file.'),
      li('Resume in Terminal starts Claude Code, which then adds to that conversation as usual. dotlens itself does not.'),
      li('When it shows a settings or skill file, it hides values that look like passwords or keys. That check can miss some, so look before you share a screenshot.')),
    el('h2', {}, 'Where the descriptions come from'),
    el('p', {}, 'The explanation of each file follows the ', el('a', { href: 'https://code.claude.com/docs/en/claude-directory', target: '_blank', rel: 'noreferrer' }, 'Claude Code documentation'), ' as of December 2026. dotlens is an independent project and is not made by Anthropic.'));
}

// ---------- routing

async function route() {
  if (!report) return;
  hideTip();
  const mine = ++routes;
  const [pathPart, query = ''] = (fixed ? where : location.hash).replace(/^#\/?/, '').split('?');
  const [tab, ...rest] = pathPart.split('/');
  const name = ['tools', 'sessions', 'folder', 'method'].includes(tab) ? tab : 'home';
  let arg = rest.join('/');
  try { arg = decodeURIComponent(arg); } catch { /* keep it as it is */ }
  for (const a of document.querySelectorAll('[data-tab]')) {
    if (a.dataset.tab === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  let page;
  try {
    page = name === 'home' ? home() : name === 'method' ? method() : name === 'folder' ? await folder(arg) : name === 'sessions' ? await sessionsPage() : arg ? toolPage(arg) : tools(new URLSearchParams(query));
  } catch (e) {
    return message(e.locked ? 'This page needs its key' : 'dotlens has stopped', e.locked ? 'Open the full address that dotlens printed in the terminal.' : 'Start it again in the terminal, then open the new address.');
  }
  if (mine !== routes) return;
  main.replaceChildren(...(report.demo ? [el('p', { cls: 'banner' }, 'This is made-up sample data, not your folder.')] : []), page);
}

addEventListener('hashchange', () => {
  if (/^#key=/.test(location.hash)) {
    takeKey();
    load();
  } else {
    route().then(() => { if (!/^#\/folder/.test(location.hash)) scrollTo(0, 0); });
  }
});
if (fixed) {
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#/"]');
    if (!a) return;
    e.preventDefault();
    where = a.getAttribute('href');
    route().then(() => { if (!/^#\/folder/.test(where)) scrollTo(0, 0); });
  });
}
addEventListener('scroll', hideTip, { passive: true });
$('.skip').addEventListener('click', (e) => { e.preventDefault(); main.focus(); });
$('#refresh').addEventListener('click', async () => {
  $('#refresh').disabled = true;
  await api('/api/refresh', 'POST').catch(() => {});
  load();
});
$('#theme').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('dotlens-theme', root.dataset.theme); } catch { /* not saved */ }
});
try {
  const saved = localStorage.getItem('dotlens-theme');
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved;
} catch { /* keep the system setting */ }
if (!fixed) takeKey();
load();
