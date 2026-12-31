'use strict';
/**
 * "What would break this thesis", from stored SEC facts plus the screen's own result. Pure: no network, no clock.
 * BROKEN means REVIEW, never an automatic trade. Missing data is UNVERIFIED or INSUFFICIENT_HISTORY, never a pass.
 * Thresholds: config/thesis-rules.json.
 */
const RULES = require('../../config/thesis-rules.json');
const secFigures = require('./sec-figures');          // one definition of share change, shared with the daily engine
const DAY = 86400000;
const REVENUE_CONCEPTS = new Set(['q:revenue', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet', 'Revenue']);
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
    .map(r => ({ end: r.period_end, value: Number(r.value), unit })).sort((a, b) => b.end.localeCompare(a.end));
}

/** The n consecutive quarters starting at position `from`, or null when any is missing. */
function run(list, from, n) {
  const part = list.slice(from, from + n);
  if (part.length < n) return null;
  for (let i = 1; i < part.length; i++) { const gap = days(part[i].end, part[i - 1].end); if (!(gap >= 75 && gap <= 105)) return null; }
  return part;
}
/** Two figures may only be combined when they are in the same currency. */
const inUnit = (list, like) => (like.length ? list.filter(x => x.unit === like[0].unit) : []);
const total = q => (q ? q.reduce((s, x) => s + x.value, 0) : null);
const median = v => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const rule = (id, state, detail = null) => ({ id, state, detail });
const fresh = (list, asOf) => list.length > 0 && days(list[0].end, asOf.slice(0, 10)) <= RULES.maxFactAgeDays;

function grossMarginRule(rows, asOf) {
  const R = RULES.grossMargin, revenue = series(rows, 'q:revenue', asOf);
  const gp = new Map(inUnit(series(rows, 'q:grossProfit', asOf), revenue).map(q => [q.end, q.value]));
  const cost = new Map(inUnit(series(rows, 'q:costOfRevenue', asOf), revenue).map(q => [q.end, q.value]));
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
  const ocf = series(rows, 'q:ocf', asOf), capex = inUnit(series(rows, 'q:capex', asOf), ocf);
  const spend = new Map(capex.map(q => [q.end, q.value]));
  const free = [];
  for (const q of ocf) { if (!spend.has(q.end)) break; free.push({ end: q.end, value: q.value - spend.get(q.end) }); }
  const now = total(run(free, 0, 4)), before = total(run(free, 4, 4));
  if (!fresh(free, asOf) || now == null || before == null || !run(free, 0, 8)) return rule('free_cash_turned_negative', 'INSUFFICIENT_HISTORY');
  const sales = new Map(inUnit(series(rows, 'q:revenue', asOf), ocf).map(q => [q.end, q.value]));
  const margin = (from, sum) => { const s = total(run(free, from, 4)?.map(q => ({ value: sales.get(q.end) ?? NaN })) ?? null); return s > 0 ? `${(100 * sum / s).toFixed(1)}%` : null; };
  const m0 = margin(0, now), m1 = margin(4, before);
  const note = [m0 && m1 ? `free cash margin ${m0} (year earlier ${m1})` : null, now < 0 && before <= 0 ? 'negative in both years' : now < 0 ? 'negative' : now < before ? 'lower than a year earlier' : null].filter(Boolean).join(', ');
  return rule('free_cash_turned_negative', before > 0 && now < 0 ? 'BROKEN' : 'INTACT', note || null);
}

/** filed counts (each SEC tag against itself) with splits removed. splits: array from the price provider, or null. */
function shareRule(rows, asOf, splits, why) {
  const unknown = why => rule('share_count', 'UNVERIFIED', why);
  const { shares, sharesReason } = secFigures.figures(rows.filter(r => String(r.public_at).slice(0, 10) <= asOf.slice(0, 10)), asOf.slice(0, 10));
  if (!shares) return unknown(`filed share counts are ${sharesReason === 'conflict' ? 'in conflict' : sharesReason === 'stale' ? 'out of date' : 'not comparable'}`);
  if (!Array.isArray(splits)) return unknown(`split history not available${why ? ` (${why})` : ''}`);
  const pct = secFigures.sharesNetOfSplits(shares, splits);
  if (pct == null) return unknown('change too large to trust: merger or unlisted split');
  return rule('share_count', pct / 100 > RULES.shareCount.maxYearlyIncrease ? 'BROKEN' : 'INTACT', `${pct.toFixed(1)}% in a year`);
}

/** Each of the latest quarters against the same quarter a year earlier, matched by date. */
function growthRule(rows, asOf) {
  const R = RULES.revenueGrowth, list = series(rows, 'q:revenue', asOf);
  if (!fresh(list, asOf) || !run(list, 0, R.breachQuarters)) return rule('revenue_growth', 'INSUFFICIENT_HISTORY');
  const growth = [];
  for (let i = 0; i < R.breachQuarters; i++) {
    const then = list.find(x => Math.abs(days(x.end, list[i].end) - 365) <= 20);
    if (!then) return rule('revenue_growth', 'INSUFFICIENT_HISTORY', 'no matching quarter a year earlier');
    if (!(then.value > 0)) return rule('revenue_growth', 'UNVERIFIED', 'no sales a year earlier, so growth has no meaning yet');
    growth.push(list[i].value / then.value - 1);
  }
  let breaches = 0;
  while (breaches < growth.length && growth[breaches] < R.floor) breaches++;
  return rule('revenue_growth', breaches >= R.breachQuarters ? 'BROKEN' : breaches ? 'WATCH' : 'INTACT', `${(100 * growth[0]).toFixed(1)}% on a year earlier`);
}

/** Do the stored filings show sales? NONE needs filed cash-flow quarters and no sales in any period. */
function salesEvidence(rows, asOf) {
  const sold = rows.some(r => REVENUE_CONCEPTS.has(r.concept) && r.state === 'OK' && Number(r.value) > 0 && String(r.public_at).slice(0, 10) <= asOf.slice(0, 10));
  const quarters = series(rows, 'q:revenue', asOf);
  if (sold) return { state: quarters.length && quarters[0].value === 0 ? 'ENDED' : 'REPORTED' };
  return { state: run(series(rows, 'q:ocf', asOf), 0, 2) ? 'NONE' : 'UNKNOWN' };
}

// US GAAP ("substantial doubt") and IFRS ("material uncertainty ... significant doubt") wording. Phrase rules only:
// anything that does not clearly fit is UNVERIFIED, for a person to read.
const DOUBT = '(?:(?:substantial|significant) doubt|material uncertaint(?:y|ies))';
const re = source => new RegExp(source, 'i');
const NEGATED = re([
  '\\b(?:no|not any|without any)\\s+(?:\\w+\\s+)?' + DOUBT,
  '\\bnot aware of any\\s+(?:\\w+\\s+)?' + DOUBT,
  '\\bdo(?:es)? not (?:raise|cast|indicate)\\s+(?:\\w+\\s+)?' + DOUBT,
  DOUBT + '[^.]{0,60}\\b(?:do|does) not exist\\b',
].join('|'));
const NOT_RELIEVED = /\b(not|unable to)\b[^.]{0,60}\b(alleviat|mitigat)/i;
const PLANNED = /\b(intend|expect|plan|believe|seek|design)\w*\b[^.]{0,80}\b(alleviate|mitigate)\b/i;
const RELIEVED = re('\\b(?:is|are|was|were|has been|have been)\\s+(?:\\w+\\s+){0,2}(?:alleviated|mitigated)\\b|\\b(?:alleviates|mitigates|alleviated|mitigated) (?:the |such |this )?' + DOUBT);
const ASKING = re('\\b(?:whether|if)\\b[^.]{0,80}' + DOUBT);
const RAISED = re([
  '\\b(?:raise[sd]?|there is|there are|there exists|exists?|indicates?)\\b[^.]{0,80}' + DOUBT,
  DOUBT + '[^.]{0,120}\\b(?:exists?|remains?)\\b',
  '\\bmay cast\\s+(?:\\w+\\s+)?(?:substantial|significant) doubt',          // the standard IFRS sentence: not hypothetical
].join('|'));

function classifyGoingConcern(sentence) {
  if (NEGATED.test(sentence)) return 'NO_DOUBT';
  if (NOT_RELIEVED.test(sentence)) return 'BROKEN';
  if (PLANNED.test(sentence) || ASKING.test(sentence)) return 'UNVERIFIED';
  if (RELIEVED.test(sentence)) return 'WATCH';
  return RAISED.test(sentence) ? 'BROKEN' : 'UNVERIFIED';
}

const PERIODIC = /^(10-K|10-Q|20-F|40-F)(\/A)?$/;
/**
 * filing = { statuses: sec_ingest_status rows, snapshots: filing_flags rows } each [{as_of, payload}].
 * Looks at the newest periodic report and everything filed after it. Finding nothing is not proof (the stored text
 * reader skips sentences containing if, may, might, could or would), so it is NOT_FOUND, never INTACT.
 */
function goingConcernRule(filing, asOf) {
  const public_ = (filing?.snapshots || []).filter(s => String(s.as_of).slice(0, 10) <= asOf.slice(0, 10))
    .sort((a, b) => String(b.as_of).localeCompare(String(a.as_of)));
  const at = public_.findIndex(s => PERIODIC.test(s.payload?.form || ''));
  const known = (filing?.statuses || []).filter(x => String(x.as_of).slice(0, 10) <= asOf.slice(0, 10)).sort((a, b) => String(b.as_of).localeCompare(String(a.as_of)))[0];
  if (known?.payload?.state !== 'OK' || at < 0) return rule('going_concern', 'UNVERIFIED', 'filing text is not fully covered');
  if (days(String(public_[at].as_of).slice(0, 10), asOf.slice(0, 10)) > RULES.maxFactAgeDays) return rule('going_concern', 'UNVERIFIED', 'latest periodic report is old');
  const evidence = public_.slice(0, at + 1).flatMap(s => (s.payload.flags || []).filter(f => f.rule === 'goingConcern')
    .map(f => ({ sentence: f.sentence, reading: classifyGoingConcern(f.sentence), accession: s.payload.accession, form: s.payload.form, url: s.payload.url })));
  const hit = ['BROKEN', 'UNVERIFIED', 'WATCH'].map(k => evidence.find(e => e.reading === k)).find(Boolean);
  if (hit) return { ...rule('going_concern', hit.reading, `${hit.form} ${hit.accession}`), evidence };
  // 40-F and 6-K reports often put the financial statements in attachments, which are not opened: silence proves nothing
  if (public_.slice(0, at + 1).some(s => /^(40-F|6-K)/.test(s.payload?.form || ''))) return rule('going_concern', 'UNVERIFIED', 'financial statements may be in attachments that are not read');
  return { ...rule('going_concern', 'NOT_FOUND', 'no warning in the text read; not proof of financial health'), evidence };
}

/**
 * NET_CASH only when proven on one balance sheet: cash and short-term investments cover both debt figures, or cover all
 * current liabilities (which contain any current debt) plus long-term debt. Missing debt is never read as zero.
 */
function netPosition(rows, asOf) {
  const at = name => series(rows, `b:${name}`, asOf)[0] || null;
  const cash = at('cash');
  if (!cash || days(cash.end, asOf.slice(0, 10)) > RULES.maxFactAgeDays) return 'UNKNOWN';
  const same = name => { const x = at(name); return x && x.end === cash.end && x.unit === cash.unit ? x.value : null; };
  const liquid = cash.value + (same('shortInvestments') ?? 0);
  const soon = same('debtCurrent'), long = same('debtNoncurrent'), current = same('liabilitiesCurrent');
  if ((soon ?? 0) + (long ?? 0) > liquid) return 'NET_DEBT';
  if (long != null && (soon != null || (current != null && current + long <= liquid))) return 'NET_CASH';
  return 'UNKNOWN';
}

function coverRule(rows, asOf) {
  const profit = series(rows, 'q:operatingIncome', asOf), interest = inUnit(series(rows, 'q:interestExpense', asOf), profit);
  const p = run(profit, 0, 4), i = run(interest, 0, 4);
  if (!p || !i || p.some((x, k) => x.end !== i[k].end) || !fresh(profit, asOf) || !(total(i) > 0)) return rule('interest_cover', 'UNVERIFIED', 'interest or operating profit not available');
  const cover = total(p) / total(i);
  if (cover >= RULES.interestCover.minimum) return rule('interest_cover', 'INTACT', `${cover.toFixed(1)}x`);
  const weak = `${cover.toFixed(1)}x${total(p) < 0 ? ', operating loss' : ''}`;
  const position = netPosition(rows, asOf);
  if (position === 'NET_CASH') return rule('interest_cover', 'WATCH', `${weak}; cash exceeds all debt`);
  if (position === 'NET_DEBT') return rule('interest_cover', 'BROKEN', `${weak}; debt exceeds cash`);
  return rule('interest_cover', 'UNVERIFIED', `${weak}; net cash or debt cannot be established`);
}

/** rows = financial_facts for one symbol; screen = that company's screen result. */
function evaluateThesis(rows, screen, asOf, filing = null) {
  const reasons = screen?.thesis?.brokenReasons || [];
  const gate = screen?.qualityGate?.state;
  const rules = [
    growthRule(rows, asOf), grossMarginRule(rows, asOf), cashRule(rows, asOf), shareRule(rows, asOf, filing?.splits, filing?.splitState), coverRule(rows, asOf),
    rule('quality_gate', gate === 'FAIL' ? 'BROKEN' : gate === 'PASS' ? 'INTACT' : 'UNVERIFIED'),
    rule('screen_breaks', !screen?.thesis ? 'UNVERIFIED' : reasons.length ? 'BROKEN' : 'INTACT', reasons.join(', ') || null),   // includes a broken sector
    goingConcernRule(filing, asOf),
  ];
  const has = s => rules.some(r => r.state === s);
  const state = has('BROKEN') ? 'BROKEN' : has('WATCH') ? 'WATCH' : has('UNVERIFIED') || has('INSUFFICIENT_HISTORY') ? 'UNVERIFIED' : 'INTACT';
  return { state, rules, notChecked: Object.keys(RULES.notYetDefined), rulesVersion: RULES.version, asOf };
}

module.exports = { evaluateThesis, salesEvidence, classifyGoingConcern, series };
