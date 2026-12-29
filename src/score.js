/**
 * The usefulness estimate.
 *
 * Claude Code does not record whether a skill was useful. This is a formula over things that ARE recorded,
 * and the page always shows the parts next to the result.
 *
 *   score = clean runs x activity
 *
 *   clean runs  share of runs with no error, no interruption, not declined, and no correction in your next message
 *   activity    50%, plus up to 30% for how often (runs in the last 30 days, 20 or more for full marks, log scale),
 *               plus up to 20% for how recently (full marks within 7 days, falling to zero at 60 days)
 *
 * Multiplying means that something used every day but going wrong most of the time can't score well.
 * Fewer than MIN_RUNS recorded runs gives no number at all.
 */
export const MIN_RUNS = 3;
export const WEIGHTS = { base: 0.5, often: 0.3, recent: 0.2 };
const DAY = 86400000;

export const isClean = (r) => !(r.failed || r.interrupted || r.declined || r.corrected);

export function estimate(runs, now = Date.now()) {
  const n = runs.length;
  if (!n) return { state: 'none', runs: 0 };
  const clean = runs.filter(isClean).length;
  const last30 = runs.filter((r) => r.ts && now - r.ts < 30 * DAY).length;
  const last = runs.reduce((m, r) => Math.max(m, r.ts ?? 0), 0);
  const parts = {
    often: Math.min(1, Math.log1p(last30) / Math.log1p(20)),
    recent: last ? Math.min(1, Math.max(0, 1 - ((now - last) / DAY - 7) / 53)) : 0,
    clean: clean / n,
  };
  const activity = WEIGHTS.base + WEIGHTS.often * parts.often + WEIGHTS.recent * parts.recent;
  const base = { runs: n, clean, last30, parts, activity };
  if (n < MIN_RUNS) return { state: 'few', ...base };
  const score = Math.round(100 * parts.clean * activity);
  return { state: 'ok', score, level: score >= 70 ? 'high' : score >= 45 ? 'medium' : 'low', ...base };
}
