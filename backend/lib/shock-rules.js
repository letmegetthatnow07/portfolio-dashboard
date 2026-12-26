'use strict';
/** What a shock window changes in the daily engine (switch: shockRules). Pure: no network, no clock. */
const { PARAMS } = require('./shared/params');

const day = t => new Date(t).toISOString().slice(0, 10);
const toSeries = bars => (bars || []).map(b => ({ date: day(b.t), value: b.c }));
const sd = a => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };

/** Daily returns from startDate on are limited to +/- N deviations of the sessions before the shock. null = cannot tell. */
function clipBars(bars, startDate) {
  const P = PARAMS.shock, first = bars.findIndex(b => day(b.t) >= startDate);
  if (first < P.stockSdDays + 1) return null;
  const base = [];
  for (let i = first - P.stockSdDays; i < first; i++) base.push(bars[i].c / bars[i - 1].c - 1);
  const limit = P.clipSdMultiple * sd(base);
  const out = bars.slice(0, first);
  for (let i = first; i < bars.length; i++) {
    const r = Math.max(-limit, Math.min(limit, bars[i].c / bars[i - 1].c - 1));
    out.push({ ...bars[i], c: out[i - 1].c * (1 + r) });
  }
  return out;
}

function medianClose(bars) {
  const n = PARAMS.shock.medianPriceSessions;
  if (!bars || bars.length < n) return null;
  const s = bars.slice(-n).map(b => b.c).sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

/** Cash-flow yield restated at the median price: yield x price / median. The raw value stays with the caller. */
function atMedianPrice(f, price, bars) {
  const median = medianClose(bars);
  return f && Number.isFinite(f.fcfYield) && median > 0 && price > 0 ? { ...f, fcfYield: f.fcfYield * price / median } : f;
}

/** Last news score from before the shock, for a few sessions only. null = missing, never a made-up neutral. */
function carriedNews(rows, startDate, sessionsInWindow) {
  if (sessionsInWindow > PARAMS.shock.newsCarrySessions) return null;
  const before = (rows || []).filter(r => r.date < startDate && Number.isFinite(Number(r.news_score)) && r.news_score !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
  return before.length ? Number(before[before.length - 1].news_score) : null;
}

/** Add, Trim and Sell signals rest on price behaviour, so they wait until the window closes. */
const PRICE_ACTIONS = Object.freeze(['ADD', 'SPRING_CANDIDATE', 'SPRING_CONFIRMED', 'TRIM_25', 'SELL', 'REDUCE']);
const holdAction = action => (PRICE_ACTIONS.includes(action) ? 'HOLD' : action);

module.exports = { toSeries, clipBars, medianClose, atMedianPrice, carriedNews, holdAction };
