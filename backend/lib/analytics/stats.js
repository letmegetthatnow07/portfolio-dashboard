'use strict';
/** Portfolio maths. Pure: no clock, no network, no defaults. Too little data gives null, never 0. */
const { isNum } = require('../shared/params');

const DAY = 86400000;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

function stdev(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
function covariance(a, b) {
  if (a.length !== b.length || a.length < 2) return null;
  const ma = mean(a), mb = mean(b);
  return a.reduce((s, x, i) => s + (x - ma) * (b[i] - mb), 0) / (a.length - 1);
}
const annualVolatility = (r, periods) => { const s = stdev(r); return s === null ? null : s * Math.sqrt(periods); };
function beta(r, bench) {
  const c = covariance(r, bench), v = covariance(bench, bench);
  return c === null || !v ? null : c / v;
}
/** Largest fall from a previous high, as a negative fraction. */
function maxDrawdown(returns) {
  if (!returns.length) return null;
  let wealth = 1, peak = 1, worst = 0;
  for (const r of returns) { wealth *= 1 + r; peak = Math.max(peak, wealth); worst = Math.min(worst, wealth / peak - 1); }
  return worst;
}
/** riskFree: one daily rate per return. A missing rate makes the ratio unknown. */
function sharpe(returns, riskFree, periods) {
  if (returns.length !== riskFree.length || riskFree.some(x => !isNum(x))) return null;
  const ex = returns.map((r, i) => r - riskFree[i]), s = stdev(ex);
  return s ? (mean(ex) / s) * Math.sqrt(periods) : null;
}
function sortino(returns, riskFree, periods) {
  if (returns.length !== riskFree.length || !returns.length || riskFree.some(x => !isNum(x))) return null;
  const ex = returns.map((r, i) => r - riskFree[i]);
  const down = Math.sqrt(mean(ex.map(x => Math.min(0, x) ** 2)));
  return down ? (mean(ex) / down) * Math.sqrt(periods) : null;
}
const trackingError = (r, bench, periods) => (r.length === bench.length ? annualVolatility(r.map((x, i) => x - bench[i]), periods) : null);
const totalReturn = returns => (returns.length ? returns.reduce((w, r) => w * (1 + r), 1) - 1 : null);
/** Annual growth rate. Not annualised for periods shorter than minDays. */
const cagr = (total, days, minDays) => (isNum(total) && days >= minDays && total > -1 ? (1 + total) ** (365 / days) - 1 : null);

/** flows: [{date, amount}]; money put in is negative, money received is positive. */
function xirr(flows) {
  if (flows.length < 2 || !flows.some(f => f.amount > 0) || !flows.some(f => f.amount < 0)) return null;
  const start = flows.reduce((d, f) => (f.date < d ? f.date : d), flows[0].date);
  const npv = rate => flows.reduce((s, f) => s + f.amount / (1 + rate) ** (daysBetween(start, f.date) / 365), 0);
  let lo = -0.9999, hi = 1;
  while (npv(lo) * npv(hi) > 0 && hi < 1e6) hi *= 10;
  if (!(npv(lo) * npv(hi) <= 0)) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

/** The loss that the worst (1 - level) of days reached, and the average of those days. Positive = loss. */
function historicalLoss(returns, level) {
  if (!returns.length) return { threshold: null, average: null, days: 0 };
  const worst = [...returns].sort((a, b) => a - b).slice(0, Math.max(1, Math.floor(returns.length * (1 - level) + 1e-9)));
  return { threshold: -worst[worst.length - 1], average: -mean(worst), days: worst.length };
}

/** Share of portfolio variance from each name: w(i) (Cov w)(i) / (w' Cov w). Shares add to 1. */
function riskContribution(weights, series) {
  const cov = series.map(a => series.map(b => covariance(a, b)));
  if (cov.some(row => row.some(x => x === null))) return null;
  const covW = cov.map(row => row.reduce((s, c, j) => s + c * weights[j], 0));
  const variance = weights.reduce((s, w, i) => s + w * covW[i], 0);
  return variance > 0 ? weights.map((w, i) => (w * covW[i]) / variance) : null;
}

module.exports = { DAY, daysBetween, mean, stdev, covariance, annualVolatility, beta, maxDrawdown, sharpe, sortino, trackingError, totalReturn, cagr, xirr, historicalLoss, riskContribution };
