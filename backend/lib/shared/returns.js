'use strict';
/**
 * Return series maths. Everything is aligned by calendar session DATE, never by array position.
 * A missing observation is null with a reason, never a default (no beta 1.0, no excess 0).
 */
const { PARAMS, isNum } = require('./params');

const dayKey = t => new Date(t).toISOString().slice(0, 10);
const clean = arr => (Array.isArray(arr) ? arr : []).filter(b => b && isNum(b.t) && isNum(b.c) && b.c > 0);

/** One close per session date. Two different closes for one date: neither can be trusted, so the date is dropped. */
function byDate(bars) {
  const closes = new Map(), conflicts = new Set();
  for (const b of clean(bars)) {
    const k = dayKey(b.t);
    if (closes.has(k) && closes.get(k) !== b.c) conflicts.add(k);
    closes.set(k, b.c);
  }
  for (const k of conflicts) closes.delete(k);
  return closes;
}

/** Simple daily returns on the dates BOTH series have, oldest -> newest. */
function alignedReturns(stockBars, benchBars) {
  const bench = byDate(benchBars);
  // The benchmark's own dates are the session calendar: a pair is a daily return only if the two dates are neighbours in it.
  const session = new Map([...new Set(clean(benchBars).map(b => dayKey(b.t)))].sort().map((k, i) => [k, i]));
  let gaps = 0;
  const common = [];
  for (const [k, c] of byDate(stockBars)) if (bench.has(k)) common.push({ k, s: c, m: bench.get(k) });
  common.sort((a, b) => (a.k < b.k ? -1 : 1));
  const stock = [], benchR = [], dates = [];
  for (let i = 1; i < common.length; i++) {
    if (session.get(common[i].k) !== session.get(common[i - 1].k) + 1) { gaps++; continue; }   // several sessions, not one day
    stock.push(common[i].s / common[i - 1].s - 1);
    benchR.push(common[i].m / common[i - 1].m - 1);
    dates.push(common[i].k);
  }
  return { stock, bench: benchR, dates, commonSessions: common.length, ...(gaps ? { gaps } : {}) };
}

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

function calculateBetaDetailed(stockBars, benchBars, opts = {}) {
  const win = opts.window ?? PARAMS.beta.windowReturns;
  const minN = opts.minReturns ?? PARAMS.beta.minReturns;
  const r = alignedReturns(stockBars, benchBars);
  const n = Math.min(win, r.stock.length);
  if (n < minN) return { beta: null, raw: null, n, window: win, state: 'INSUFFICIENT_DATA', flags: [] };
  const s = r.stock.slice(-n), m = r.bench.slice(-n);
  const ms = mean(s), mm = mean(m);
  let cov = 0, vm = 0;
  for (let i = 0; i < n; i++) { cov += (s[i] - ms) * (m[i] - mm); vm += (m[i] - mm) ** 2; }
  if (vm === 0) return { beta: null, raw: null, n, window: win, state: 'ZERO_BENCHMARK_VARIANCE', flags: [] };
  const raw = cov / vm, flags = [];
  const beta = Math.max(PARAMS.beta.min, Math.min(PARAMS.beta.max, raw));
  if (beta !== raw) flags.push('BETA_CLAMPED');
  if (n < win) flags.push('LIMITED_SAMPLE');   // usable, but fewer returns than the full window
  return { beta, raw, n, window: win, state: 'OK', flags, from: r.dates[r.dates.length - n], to: r.dates[r.dates.length - 1], ...(r.gaps ? { gaps: r.gaps } : {}) };
}
const calculateBeta = (s, b) => calculateBetaDetailed(s, b).beta;

/** actual - beta x benchmark (all in %). Any missing input => null. */
const excessReturn = (actualPct, beta, benchPct) => (isNum(actualPct) && isNum(beta) && isNum(benchPct) ? actualPct - beta * benchPct : null);

/** % change over n bars; null when there is not enough history (never 0). */
function nBarReturnPct(bars, n) {
  const b = clean(bars);
  if (b.length < n + 1) return null;
  return ((b[b.length - 1].c - b[b.length - 1 - n].c) / b[b.length - 1 - n].c) * 100;
}

/**
 * A big one-day move is a likely split / bad print only if it is >= splitGuard.minAbsMove AND the price ratio matches a common
 * split ratio (or its inverse) within tolerance. A genuine crash or spike of the same size is information and is kept.
 */
function looksLikeSplit(ret) {
  if (!isNum(ret) || Math.abs(ret) < PARAMS.splitGuard.minAbsMove) return false;
  const ratio = 1 + ret, tol = PARAMS.splitGuard.tolerance;
  return PARAMS.splitGuard.ratios.some(r => Math.abs(ratio * r - 1) <= tol || Math.abs(ratio / r - 1) <= tol);
}

module.exports = { looksLikeSplit, alignedReturns, calculateBetaDetailed, calculateBeta, excessReturn, nBarReturnPct, dayKey };
