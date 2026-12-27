'use strict';
/**
 * "What would break this thesis", from stored SEC facts plus the screen's own result. Pure: no network, no clock.
 * BROKEN means REVIEW, never an automatic trade. Missing data is UNVERIFIED or INSUFFICIENT_HISTORY, never a pass.
 * Thresholds: config/thesis-rules.json.
 */
const RULES = require('../../config/thesis-rules.json');
const DAY = 86400000;
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;

/** Latest value per period end that was public by asOf, one unit only, newest first. Disputed periods are left out. */
function series(rows, concept, asOf) {
  const mine = rows.filter(r => r.concept === concept && String(r.public_at).slice(0, 10) <= asOf.slice(0, 10));
  const units = {};
  mine.forEach(r => { units[r.unit] = (units[r.unit] || 0) + 1; });
  const unit = Object.keys(units).sort((a, b) => units[b] - units[a])[0];
  const byEnd = new Map();
  for (const r of mine.filter(x => x.unit === unit)) {
    const have = byEnd.get(r.period_end);
    if (!have || String(r.public_at) > String(have.public_at)) byEnd.set(r.period_end, r);
  }
  return [...byEnd.values()].filter(r => r.state === 'OK' && r.value != null)
    .map(r => ({ end: r.period_end, value: Number(r.value) })).sort((a, b) => b.end.localeCompare(a.end));
}

/** The n consecutive quarters starting at position `from`, or null when any is missing. */
function run(list, from, n) {
  const part = list.slice(from, from + n);
  if (part.length < n) return null;
  for (let i = 1; i < part.length; i++) { const gap = days(part[i].end, part[i - 1].end); if (!(gap >= 75 && gap <= 105)) return null; }
  return part;
}
const total = q => (q ? q.reduce((s, x) => s + x.value, 0) : null);
const median = v => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const rule = (id, state, detail = null) => ({ id, state, detail });
const fresh = (list, asOf) => list.length > 0 && days(list[0].end, asOf.slice(0, 10)) <= RULES.maxFactAgeDays;

function grossMarginRule(rows, asOf) {
  const R = RULES.grossMargin, revenue = series(rows, 'q:revenue', asOf);
  const gp = new Map(series(rows, 'q:grossProfit', asOf).map(q => [q.end, q.value]));
  const cost = new Map(series(rows, 'q:costOfRevenue', asOf).map(q => [q.end, q.value]));
  const margins = [];
  for (const q of revenue) {
    const profit = gp.has(q.end) ? gp.get(q.end) : cost.has(q.end) ? q.value - cost.get(q.end) : null;
    if (profit == null || !(q.value > 0)) break;
    margins.push({ end: q.end, value: profit / q.value });
  }
  if (!fresh(margins, asOf) || !run(margins, 0, R.medianQuarters + R.breachQuarters)) return rule('gross_margin', 'INSUFFICIENT_HISTORY');
  let breaches = 0;
  for (let i = 0; i < R.breachQuarters; i++) {
    const usual = median(margins.slice(i + 1, i + 1 + R.medianQuarters).map(m => m.value));
    if (margins[i].value < usual - R.dropPoints) breaches++; else break;
  }
  return rule('gross_margin', breaches >= R.breachQuarters ? 'BROKEN' : breaches ? 'WATCH' : 'INTACT', `latest ${(100 * margins[0].value).toFixed(1)}%`);
}

function cashRule(rows, asOf) {
  const ocf = series(rows, 'q:ocf', asOf), capex = series(rows, 'q:capex', asOf);
  const spend = new Map(capex.map(q => [q.end, q.value]));
  const free = [];
  for (const q of ocf) { if (!spend.has(q.end)) break; free.push({ end: q.end, value: q.value - spend.get(q.end) }); }
  const now = total(run(free, 0, 4)), before = total(run(free, 4, 4));
  if (!fresh(free, asOf) || now == null || before == null || !run(free, 0, 8)) return rule('free_cash_turned_negative', 'INSUFFICIENT_HISTORY');
  return rule('free_cash_turned_negative', before > 0 && now < 0 ? 'BROKEN' : 'INTACT', now < 0 ? 'free cash flow is negative' : null);
}

function shareRule(rows, asOf) {
  const R = RULES.shareCount, list = series(rows, 'b:sharesOutstanding', asOf);
  if (!fresh(list, asOf)) return rule('share_count', 'UNVERIFIED', 'no recent share count');
  const then = list.find(x => Math.abs(days(x.end, list[0].end) - 365) <= 45);
  if (!then || !(then.value > 0)) return rule('share_count', 'INSUFFICIENT_HISTORY');
  const change = list[0].value / then.value - 1;
  if (Math.abs(change) > R.splitJump) return rule('share_count', 'UNVERIFIED', 'jump too large: split or merger');
  return rule('share_count', change > R.maxYearlyIncrease ? 'BROKEN' : 'INTACT', `${(100 * change).toFixed(1)}% in a year`);
}

function coverRule(rows, asOf) {
  const profit = series(rows, 'q:operatingIncome', asOf), interest = series(rows, 'q:interestExpense', asOf);
  const p = run(profit, 0, 4), i = run(interest, 0, 4);
  if (!p || !i || p[0].end !== i[0].end || !fresh(profit, asOf) || !(total(i) > 0)) return rule('interest_cover', 'UNVERIFIED', 'interest or operating profit not available');
  const cover = total(p) / total(i);
  return rule('interest_cover', cover < RULES.interestCover.minimum ? 'BROKEN' : 'INTACT', `${cover.toFixed(1)}x`);
}

/** rows = financial_facts for one symbol; screen = that company's screen result. */
function evaluateThesis(rows, screen, asOf) {
  const reasons = screen?.thesis?.brokenReasons || [];
  const gate = screen?.qualityGate?.state;
  const rules = [
    grossMarginRule(rows, asOf), cashRule(rows, asOf), shareRule(rows, asOf), coverRule(rows, asOf),
    rule('quality_gate', gate === 'FAIL' ? 'BROKEN' : gate === 'PASS' ? 'INTACT' : 'UNVERIFIED'),
    rule('screen_breaks', !screen?.thesis ? 'UNVERIFIED' : reasons.length ? 'BROKEN' : 'INTACT', reasons.join(', ') || null),   // includes a broken sector
  ];
  const has = s => rules.some(r => r.state === s);
  const state = has('BROKEN') ? 'BROKEN' : has('WATCH') ? 'WATCH' : has('UNVERIFIED') || has('INSUFFICIENT_HISTORY') ? 'UNVERIFIED' : 'INTACT';
  return { state, rules, notChecked: Object.keys(RULES.notYetDefined), rulesVersion: RULES.version, asOf };
}

module.exports = { evaluateThesis, series };
