'use strict';
/**
 * Facts about a business from SEC filings. NO scores, thresholds or peer judgements here.
 * A number that cannot be established is null or UNKNOWN, never zero.
 */
const { ttm, cashFlowTTM } = require('./cashflow');
const DAY = 86400000;
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const iso = t => new Date(t).toISOString().slice(0, 10);
const REVENUE = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'];
const COST = ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold'];

/** SIC division H (6000-6799: finance, insurance, real estate) needs its own model. No code = unknown. */
function applicability(sic) {
  const n = Number(sic);
  if (!Number.isInteger(n) || n <= 0) return 'UNKNOWN';
  return n >= 6000 && n <= 6799 ? 'NOT_APPLICABLE' : 'APPLICABLE';
}

const best = (gaap, names) => names.map(c => ttm(gaap[c]?.units?.USD)).filter(Boolean).sort((a, b) => b.end.localeCompare(a.end))[0] || null;

/** Trailing-12-month gross margin, matched periods only. */
function grossMargin(gaap) {
  const revenue = best(gaap, REVENUE);
  if (!revenue || !(revenue.val > 0)) return null;
  const gp = best(gaap, ['GrossProfit']), cost = best(gaap, COST);
  if (gp && gp.end === revenue.end) return { value: gp.val / revenue.val, end: revenue.end };
  if (cost && cost.end === revenue.end) return { value: (revenue.val - cost.val) / revenue.val, end: revenue.end };
  return null;
}

/** Only facts for periods that had ended by `date` (for comparing with the company's own past). */
function asAt(gaap, date) {
  return Object.fromEntries(Object.entries(gaap).map(([k, v]) =>
    [k, { units: Object.fromEntries(Object.entries(v.units || {}).map(([u, list]) => [u, list.filter(e => e.end <= date)])) }]));
}

/** Diluted share counts as FIRST reported (same share basis as trades made at that time). */
function shareHistory(gaap) {
  const first = new Map();
  for (const e of gaap.WeightedAverageNumberOfDilutedSharesOutstanding?.units?.shares || []) {
    if (!e.start || !(e.val > 0) || days(e.start, e.end) > 100) continue;       // single quarters only
    if (!first.has(e.end) || first.get(e.end).filed > e.filed) first.set(e.end, e);
  }
  return [...first.values()].sort((a, b) => a.end.localeCompare(b.end));
}

/** Change in diluted shares against the same quarter a year earlier, using the latest (split-restated) figures. */
function dilution(gaap) {
  const latest = new Map();
  for (const e of gaap.WeightedAverageNumberOfDilutedSharesOutstanding?.units?.shares || []) {
    if (!e.start || !(e.val > 0) || days(e.start, e.end) > 100) continue;
    if (!latest.has(e.end) || latest.get(e.end).filed < e.filed) latest.set(e.end, e);
  }
  const list = [...latest.values()].sort((a, b) => a.end.localeCompare(b.end));
  const now = list[list.length - 1];
  const then = now && list.find(e => Math.abs(days(e.end, now.end) - 365) <= 20);
  return then ? { change: now.val / then.val - 1, end: now.end } : null;
}

/**
 * Sales with no Rule 10b5-1 plan indicated, as a share of the company, in four consecutive six-month windows.
 * Sales by 10% holders who are not officers or directors are shown apart and do not raise the flag.
 * Flag only: true when the latest window is above all three before it. It never changes a score.
 * filings must cover all four windows; a share split or missing share count makes the answer UNKNOWN.
 */
function insiderWindows(filings, history, asOf) {
  const HALF = 183 * DAY, now = Date.parse(asOf), start = now - 4 * HALF;
  const inRange = history.filter(h => Date.parse(h.end) >= start - 120 * DAY);
  if (inRange.length < 2 || Date.parse(inRange[0].end) > start + 120 * DAY) return { state: 'UNKNOWN', reason: 'share count history does not cover 24 months' };
  for (let i = 1; i < inRange.length; i++) {
    const r = inRange[i].val / inRange[i - 1].val;
    if (r > 1.5 || r < 1 / 1.5) return { state: 'UNKNOWN', reason: `share count jumps between ${inRange[i - 1].end} and ${inRange[i].end} (split or merger): windows are not comparable` };
  }
  const sharesAt = date => [...history].reverse().find(h => h.end <= date)?.val ?? null;
  const windows = [0, 1, 2, 3].map(i => ({ to: iso(now - i * HALF), planned: 0, noPlan: 0, holders: 0, rows: 0 }));
  const seen = new Set();
  for (const f of [...filings].sort((a, b) => (b.form === '4/A') - (a.form === '4/A'))) for (const r of f.rows) {
    if (r.code !== 'S') continue;
    const key = `${r.owner}|${r.date}|${r.shares}|${r.price}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const age = now - Date.parse(r.date);
    if (!(age >= 0 && age < 4 * HALF)) continue;
    const total = sharesAt(r.date);
    if (!(r.shares > 0) || !total) return { state: 'UNKNOWN', reason: 'a sale lacks a share count' };
    const w = windows[Math.floor(age / HALF)];
    w[r.holderOnly ? 'holders' : r.plan ? 'planned' : 'noPlan'] += r.shares / total; w.rows++;
  }
  const [last, ...prior] = windows;
  return { state: 'OK', windows, unusual: last.noPlan > 0 && prior.every(p => last.noPlan > p.noPlan) };
}

/** Everything the report shows for one company, from one companyfacts document. */
function businessFacts(facts, asOf) {
  const gaap = facts?.facts?.['us-gaap'];
  if (!gaap) return { state: 'MISSING', reason: 'no US-GAAP facts' };
  const cash = cashFlowTTM(facts, asOf);
  const yearAgo = iso(Date.parse(asOf) - 365 * DAY);
  const past = cashFlowTTM({ facts: { 'us-gaap': asAt(gaap, yearAgo) } }, yearAgo);
  const margins = c => (c.state === 'OK' ? { ocf: c.ocf / c.revenue, fcf: c.fcf / c.revenue } : null);
  const gm = grossMargin(gaap), gmPast = grossMargin(asAt(gaap, yearAgo));
  return { state: 'OK', cash, margins: margins(cash), marginsYearAgo: margins(past), grossMargin: gm, grossMarginYearAgo: gmPast, dilution: dilution(gaap), shares: shareHistory(gaap) };
}

module.exports = { applicability, grossMargin, asAt, shareHistory, dilution, insiderWindows, businessFacts };
