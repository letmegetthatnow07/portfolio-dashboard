'use strict';
/**
 * Facts about a business from SEC filings. NO scores, thresholds or peer judgements here.
 * A number that cannot be established is null or UNKNOWN, never zero.
 */
const { ttm, cashFlowTTM } = require('./cashflow');
const { currentRows } = require('./form4');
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

/** Actual shares outstanding on filing cover pages / balance sheets, as first reported. Not the EPS average. */
function outstandingHistory(facts) {
  for (const list of [facts?.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares, facts?.facts?.['us-gaap']?.CommonStockSharesOutstanding?.units?.shares]) {
    const first = new Map();
    for (const e of list || []) if (e.val > 0 && (!first.has(e.end) || first.get(e.end).filed > e.filed)) first.set(e.end, e);
    if (first.size) return [...first.values()].sort((a, b) => a.end.localeCompare(b.end));
  }
  return [];
}

/**
 * Sales by officers and directors with no Rule 10b5-1 plan indicated, in four consecutive six-month windows.
 * A FACT, not a warning: "latest is the highest of the four" applies no size test and never changes a score.
 * history = diluted share counts, used only to spot a split. outstanding = point-in-time shares for the percentage.
 */
function insiderWindows(filings, history, asOf, outstanding = []) {
  const HALF = 183 * DAY, now = Date.parse(asOf), start = now - 4 * HALF;
  const inRange = history.filter(h => Date.parse(h.end) >= start - 120 * DAY);
  if (inRange.length < 2 || Date.parse(inRange[0].end) > start + 120 * DAY) return { state: 'UNKNOWN', reason: 'share count history does not cover 24 months' };
  for (let i = 1; i < inRange.length; i++) {
    const r = inRange[i].val / inRange[i - 1].val;
    if (r > 1.5 || r < 1 / 1.5) return { state: 'UNKNOWN', reason: `share count jumps between ${inRange[i - 1].end} and ${inRange[i].end} (split or merger): windows are not comparable` };
  }
  const sharesAt = date => {
    const hit = [...outstanding].reverse().find(h => h.end <= date);
    return hit && Date.parse(date) - Date.parse(hit.end) <= 200 * DAY ? hit.val : null;
  };
  const windows = [0, 1, 2, 3].map(i => ({ to: iso(now - i * HALF), planned: 0, noPlan: 0, holders: 0, rows: 0, pct: 0, sellers: new Set() }));
  for (const r of currentRows(filings)) {
    if (r.code !== 'S') continue;
    const age = now - Date.parse(r.date);
    if (!(age >= 0 && age < 4 * HALF)) continue;
    if (!(r.shares > 0)) return { state: 'UNKNOWN', reason: 'a sale lacks a share count' };
    const w = windows[Math.floor(age / HALF)], kind = r.holderOnly ? 'holders' : r.plan ? 'planned' : 'noPlan';
    w[kind] += r.shares; w.rows++;
    if (kind === 'noPlan') {
      w.sellers.add(r.owner);
      const total = sharesAt(r.date);
      w.pct = w.pct == null || !total ? null : w.pct + r.shares / total;
    }
  }
  windows.forEach(w => { w.sellers = w.sellers.size; });
  const [last, ...prior] = windows, high = Math.max(...prior.map(p => p.noPlan));
  return { state: 'OK', windows, latestIsHighest: last.noPlan > 0 && last.noPlan > high, timesPreviousHigh: high > 0 ? last.noPlan / high : null };
}

const latestInstant = (gaap, names, asOf, maxAge = 200) => {
  for (const name of names) {
    const rows = (gaap[name]?.units?.USD || []).filter(e => !e.start && e.end <= asOf && days(e.end, asOf) <= maxAge);
    if (rows.length) {
      const top = rows.sort((a, b) => b.end.localeCompare(a.end) || String(b.filed).localeCompare(String(a.filed)))[0];
      return { val: top.val, end: top.end, field: name };
    }
  }
  return null;                                                    // not reported is NOT zero
};

/** Change against the balance-sheet figure one year before. */
const yearChange = (gaap, names, asOf) => {
  const now = latestInstant(gaap, names, asOf);
  if (!now) return null;
  const then = (gaap[now.field].units.USD || []).filter(e => !e.start && Math.abs(days(e.end, now.end) - 365) <= 20).pop();
  return then && then.val > 0 ? now.val / then.val - 1 : null;
};

/** Balance sheet, stock pay and working capital. Items are shown separately; nothing is netted from partial data. */
function resilience(gaap, asOf) {
  const at = names => latestInstant(gaap, names, asOf);
  const flow = names => best(gaap, names);
  const revenue = flow(REVENUE), sbc = flow(['ShareBasedCompensation', 'AllocatedShareBasedCompensationExpense']);
  const ocf = flow(['NetCashProvidedByUsedInOperatingActivities']), op = flow(['OperatingIncomeLoss']);
  const interest = flow(['InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt']);
  const same = (a, b) => a && b && a.end === b.end;
  const current = at(['AssetsCurrent']), owed = at(['LiabilitiesCurrent']);
  // Diagnostic only, when an item is missing: related fields filed recently, so a mapping gap is fixed from evidence.
  const missing = !at(['CashAndCashEquivalentsAtCarryingValue']) || !at(['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent']);
  const seen = missing ? Object.keys(gaap).filter(k => /^Cash|MarketableSecurities|ShortTermInvestments|SecuritiesCurrent|DebtSecurities.*Current/.test(k) && !/Noncurrent|PeriodIncrease|Proceeds|Gain|Loss/.test(k) && latestInstant(gaap, [k], asOf)).slice(0, 8).join(', ') : '';
  return {
    seen,
    cash: at(['CashAndCashEquivalentsAtCarryingValue']),
    shortInvestments: at(['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent']),
    debtDueSoon: at(['DebtCurrent', 'LongTermDebtCurrent']),
    debtLong: at(['LongTermDebtNoncurrent']),
    leases: at(['OperatingLeaseLiabilityNoncurrent']),
    currentRatio: same(current, owed) && owed.val > 0 ? current.val / owed.val : null,
    interestCover: same(op, interest) && interest.val > 0 ? op.val / interest.val : null,
    sbcOfRevenue: same(sbc, revenue) && revenue.val > 0 ? sbc.val / revenue.val : null,
    sbcOfOcf: same(sbc, ocf) && ocf.val > 0 ? sbc.val / ocf.val : null,
    receivablesChange: yearChange(gaap, ['AccountsReceivableNetCurrent'], asOf),
    inventoryChange: yearChange(gaap, ['InventoryNet'], asOf),
    revenueChange: revenue && (() => { const before = ttm((gaap[REVENUE.find(n => ttm(gaap[n]?.units?.USD)?.end === revenue.end)]?.units?.USD || []).filter(e => e.end <= iso(Date.parse(revenue.end) - 350 * DAY))); return before && before.val > 0 && Math.abs(days(before.end, revenue.end) - 365) <= 20 ? revenue.val / before.val - 1 : null; })(),
  };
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
  return { state: 'OK', cash, margins: margins(cash), marginsYearAgo: margins(past), grossMargin: gm, grossMarginYearAgo: gmPast, dilution: dilution(gaap), shares: shareHistory(gaap), outstanding: outstandingHistory(facts), resilience: resilience(gaap, asOf) };
}

module.exports = { outstandingHistory, resilience, COST, applicability, grossMargin, asAt, shareHistory, dilution, insiderWindows, businessFacts };
