'use strict';
/**
 * Is heavy spending building a business or straining it? A diagnosis from filed figures only; it scores nothing.
 * Not covered yet, because the filings stage does not store them: R&D, depreciation, acquisitions.
 */
const { PARAMS } = require('./shared/params');
const { series } = require('./sec-figures');

const DAY = 86400000;
const gap = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const out = (state, reason, metrics = {}) => ({ state, reason, metrics });

function reinvestment(rows, asOf) {
  const R = PARAMS.layer1.REINVESTMENT, F = PARAMS.layer1.SEC_FIGURES;
  const unit = rows.find(r => r.concept === 'q:revenue')?.unit;
  const get = concept => series(rows, concept, unit);
  const flows = Object.fromEntries(['revenue', 'ocf', 'capex', 'operatingIncome', 'netIncome', 'interestExpense'].map(n => [n, get(`q:${n}`)]));
  const stock = Object.fromEntries(['equity', 'debtCurrent', 'debtNoncurrent', 'cash', 'shortInvestments'].map(n => [n, get(`b:${n}`)]));
  const shares = series(rows, 'b:sharesOutstanding', rows.find(r => r.concept === 'b:sharesOutstanding')?.unit);

  const ends = [...flows.revenue.keys()].sort();
  const end = ends[ends.length - 1];
  if (!end || gap(end, asOf) > F.maxAgeDays) return out('UNVERIFIED', 'no current filed quarters');

  const year = (m, at) => {
    const q = [...m.keys()].filter(e => e <= at).sort().slice(-4);
    return q.length === 4 && q[3] === at && gap(q[0], at) < 330 ? q.reduce((s, e) => s + m.get(e), 0) : null;
  };
  const near = (m, at) => { const e = [...m.keys()].find(k => Math.abs(gap(k, at)) <= F.priorYearToleranceDays); return e ? m.get(e) : null; };
  const snap = at => {
    const revenue = year(flows.revenue, at), ocf = year(flows.ocf, at), capex = year(flows.capex, at), profit = year(flows.operatingIncome, at);
    const equity = near(stock.equity, at), cash = near(stock.cash, at);
    const debts = [near(stock.debtCurrent, at), near(stock.debtNoncurrent, at)].filter(v => v != null);
    const debt = debts.length ? debts.reduce((a, b) => a + b, 0) : null;   // no debt tag is unknown, not zero
    const liquid = cash == null ? null : cash + (near(stock.shortInvestments, at) ?? 0);
    return { at, revenue, ocf, capex, profit, netIncome: year(flows.netIncome, at), interest: year(flows.interestExpense, at),
      netDebt: debt == null || liquid == null ? null : debt - liquid,
      invested: equity == null || debt == null || liquid == null ? null : equity + debt - liquid };
  };
  const now = snap(end);
  let then = null, years = 0;
  for (let k = R.lookbackYears; k >= 1 && !then; k--) {
    const at = ends.find(e => Math.abs(gap(e, end) - 365 * k) <= F.priorYearToleranceDays);
    const s = at && snap(at);
    if (s && s.revenue != null && s.capex != null && s.profit != null) { then = s; years = k; }
  }
  if (!then || [now.revenue, now.ocf, now.capex, now.profit].some(v => v == null) || !(then.revenue > 0) || !(now.revenue > 0)) return out('UNVERIFIED', 'not enough complete filed years');

  const growth = (now.revenue / then.revenue) ** (1 / years) - 1;
  const intensity = now.capex / now.revenue, before = then.capex / then.revenue;
  const added = now.invested != null && then.invested != null ? now.invested - then.invested : null;
  const incremental = added > 0 ? ((now.profit - then.profit) * (1 - R.taxRate)) / added : null;
  const level = now.invested > 0 ? (now.profit * (1 - R.taxRate)) / now.invested : null;
  const fcf = now.ocf - now.capex;
  const near0 = [...shares.keys()].sort().pop(), sharesNow = near0 ? shares.get(near0) : null;
  const sharesBefore = near0 ? near(shares, new Date(Date.parse(near0) - 365 * DAY).toISOString().slice(0, 10)) : null;
  const issued = sharesNow > 0 && sharesBefore > 0 ? 100 * (sharesNow / sharesBefore - 1) : null;
  const cover = now.interest > 0 ? now.profit / now.interest : null;
  const metrics = { years, revenueGrowth: +growth.toFixed(3), capexIntensity: +intensity.toFixed(3), capexIntensityBefore: +before.toFixed(3),
    incrementalReturn: incremental == null ? null : +incremental.toFixed(3), returnOnCapital: level == null ? null : +level.toFixed(3),
    cashPerProfit: now.netIncome > 0 ? +(now.ocf / now.netIncome).toFixed(2) : null, freeCashFlow: fcf, interestCover: cover == null ? null : +cover.toFixed(1) };

  if (cover != null && cover < R.interestCoverMinimum && now.netDebt > 0) return out('FINANCING_STRAIN', 'profit barely covers interest and debt exceeds cash', metrics);
  if (fcf < 0 && now.netDebt > 0 && then.netDebt != null && now.netDebt > then.netDebt) return out('FINANCING_STRAIN', 'spending more than it earns, paid for with rising net debt', metrics);
  if (fcf < 0 && issued > R.shareIssuanceStrainPct && issued < F.sharesSplitSuspectPct) return out('FINANCING_STRAIN', 'spending more than it earns, paid for by issuing shares', metrics);
  if (added == null) return out('UNVERIFIED', 'invested capital cannot be built from the filed balances', metrics);

  const investing = intensity - before >= R.intensityRisePoints || (then.invested > 0 && added / then.invested >= R.capitalGrowthMaterial);
  const growing = growth >= R.revenueGrowthFloor;
  if (growing && (investing ? incremental : level) >= R.incrementalReturnHurdle) return out('PRODUCTIVE_REINVESTMENT', 'sales are growing and the money put in earns above the hurdle', metrics);
  if (investing && growing) return out('INVESTMENT_IN_PROGRESS', 'sales are growing but the new money does not yet earn the hurdle', metrics);
  if (investing) return out('LOW_RETURN_REINVESTMENT', 'much more capital, little sales growth or return to show for it', metrics);
  return out('UNVERIFIED', 'no large investment to judge', metrics);
}

module.exports = { reinvestment };
