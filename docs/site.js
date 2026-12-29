// Theme switch, copy buttons and the estimate sliders. The page works without this file.
const theme = document.getElementById('theme');
theme.hidden = false;
theme.addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  for (const s of document.querySelectorAll('picture source')) s.media = dark ? 'not all' : 'all';
});

for (const b of document.querySelectorAll('[data-copy]')) {
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(b.previousElementSibling); // Selected, so that it can be copied by hand.
      b.textContent = 'Selected';
    }
    setTimeout(() => { b.textContent = 'Copy'; }, 1600);
  });
}

// The same formula as src/score.js.
function estimate(runs, clean, month, days) {
  const activity = 0.5 + 0.3 * Math.min(1, Math.log1p(month) / Math.log1p(20)) + 0.2 * Math.min(1, Math.max(0, 1 - (days - 7) / 53));
  const share = runs ? clean / runs : 0;
  const score = Math.round(100 * share * activity);
  return { score, share, activity, level: score >= 70 ? 'High' : score >= 45 ? 'Medium' : 'Low' };
}

const $ = (id) => document.getElementById(id);
const names = ['runs', 'clean', 'month', 'days'];
function draw(moved) {
  const v = Object.fromEntries(names.map((n) => [n, Number($(n).value)]));
  // Clean and recent runs are part of all runs. The slider that was moved wins.
  if (moved === 'clean' || moved === 'month') v.runs = Math.max(v.runs, v[moved]);
  v.clean = Math.min(v.clean, v.runs);
  v.month = Math.min(v.month, v.runs);
  if (moved === 'month' && v.month) v.days = Math.min(v.days, 29);
  if (v.days >= 30) v.month = 0;
  for (const n of names) {
    $(n).value = v[n];
    $(`o-${n}`).textContent = v[n];
    $(n).style.setProperty('--at', `${(100 * v[n]) / $(n).max}%`);
  }
  const few = v.runs < 3;
  const e = estimate(v.runs, v.clean, v.month, v.days);
  $('score').textContent = few ? 'None' : e.score;
  $('level').textContent = few ? 'Too few runs to judge' : e.level;
  $('working').textContent = few ? 'It takes at least 3 recorded runs.' : `${Math.round(100 * e.share)}% clean runs × ${Math.round(100 * e.activity)}% activity`;
}
for (const n of names) $(n).addEventListener('input', () => draw(n));
for (const b of document.querySelectorAll('[data-set]')) {
  b.addEventListener('click', () => {
    b.dataset.set.split(',').forEach((v, i) => { $(names[i]).value = v; });
    draw();
  });
}
draw();
