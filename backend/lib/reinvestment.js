'use strict';
/**
 * Is heavy spending building a business or straining it? A diagnosis from filed figures only; it changes no score.
 * Four separate questions: is money being invested, can its return be measured yet, is the return good, is funding strained.
 * Not used yet: R&D, depreciation, acquisitions, leases (stored from now on), peers and market conditions.
 */
const { PARAMS } = require('./shared/params');
const { series } = require('./sec-figures');
const industry = require('./industry');

const DAY = 86400000;
const gap = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const shift = (date, years) => new Date(Date.parse(date) - years * 365 * DAY).toISOString().slice(0, 10);
const round = (v, n = 3) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(n));

/** Banks, insurers and REITs are not operating companies: these ratios mean something else for them. */
function applicable(label) {
  if (!label) return true;
  const key = industry.classifyIndustry(label);
  return industry.profileOf(key)?.scope !== 'OUT';
}

/** opts: { industry: provider label, shareChange: split-verified % over a year, or null if not verified }. */
function reinvestment(rows, asOf, opts = {}) {
  const R = PARAMS.layer1.REINVESTMENT, F = PARAMS.layer1.SEC_FIGURES;
  const notes = [];
  const out = (state, reason, extra = {}) => ({ state, reason, business: null, funding: null, metrics: {}, missing: notes, ...extra });
  if (!applicable(opts.industry)) return out('NOT_APPLICABLE', 'a bank, insurer or property trust is not judged this way');

  const unit = rows.find(r => r.concept === 'q:revenue')?.unit;
  const q = name => series(rows, `q:${name}`, unit), b = name => series(rows, `b:${name}`, unit);
  const flows = { revenue: q('revenue'), ocf: q('ocf'), capex: q('capex') };
  const operating = q('operatingIncome'), net = q('netIncome'), interest = q('interestExpense');
  const bal = Object.fromEntries(['equity', 'debtCurrent', 'debtNoncurrent', 'cash', 'shortInvestments'].map(n => [n, b(n)]));

  // one set of quarters for every flow
  const common = [...flows.revenue.keys()].filter(e => flows.ocf.has(e) && flows.capex.has(e)).sort();
  const end = common[common.length - 1];
  if (!end || gap(end, asOf) > F.maxAgeDays) return out('UNVERIFIED', 'no current filed quarters');
  const quarters = at => {
    const set = common.filter(e => e <= at).slice(-4);
    return set.length === 4 && set[3] === at && gap(set[0], at) < 330 ? set : null;
  };
  const total = (m, set) => (set && set.every(e => m.has(e)) ? set.reduce((s, e) => s + m.get(e), 0) : null);
  const closest = (m, at) => {
    const e = [...m.keys()].filter(k => Math.abs(gap(k, at)) <= F.priorYearToleranceDays).sort((x, y) => Math.abs(gap(x, at)) - Math.abs(gap(y, at)))[0];
    return e === undefined ? null : m.get(e);
  };
  const yearEnd = (from, k) => common.filter(e => Math.abs(gap(e, shift(from, k))) <= F.priorYearToleranceDays && quarters(e))
    .sort((x, y) => Math.abs(gap(x, shift(from, k))) - Math.abs(gap(y, shift(from, k))))[0];

  let then = null, years = 0;
  for (let k = R.lookbackYears; k >= 1 && !then; k--) { const at = yearEnd(end, k); if (at) { then = at; years = k; } }
  if (!then) return out('UNVERIFIED', 'not enough complete filed years');

  // the profit line: operating profit; some companies do not file it, then profit after tax (with interest added back)
  const dates = [end, then];
  const hasOperating = dates.every(at => total(operating, quarters(at)) != null);
  const basis = hasOperating ? 'operating profit' : 'net profit plus interest';
  const afterTax = set => {
    if (hasOperating) { const p = total(operating, set); return p == null ? null : p * (1 - R.taxRate); }
    const n = total(net, set);
    return n == null ? null : n + (total(interest, set) ?? 0) * (1 - R.taxRate);
  };

  const snap = at => {
    const set = quarters(at);
    const equity = closest(bal.equity, at), cash = closest(bal.cash, at), long = closest(bal.debtNoncurrent, at), short = closest(bal.debtCurrent, at);
    const paid = total(interest, set);
    let debt = null;
    if (long != null) { debt = long + (short ?? 0); if (short == null) notes.push(`no current debt filed at ${at}`); }
    else if (short == null && !(paid > 0)) { debt = 0; notes.push(`no debt or interest filed at ${at}`); }
    else notes.push(`debt is incomplete at ${at}`);
    const invest = closest(bal.shortInvestments, at);
    if (invest == null) notes.push(`no short-term investments filed at ${at}`);
    const liquid = cash == null ? null : cash + (invest ?? 0);
    return { at, revenue: total(flows.revenue, set), ocf: total(flows.ocf, set), capex: total(flows.capex, set), profit: afterTax(set),
      netIncome: total(net, set), interest: paid, operating: total(operating, set), liquid,
      netDebt: debt == null || liquid == null ? null : debt - liquid,
      invested: equity == null || debt == null || liquid == null || !(equity + debt - liquid > 0) ? null : equity + debt - liquid };
  };
  const now = snap(end), was = snap(then);
  if ([now, was].some(s => s.revenue == null || s.capex == null || s.ocf == null || s.profit == null) || !(now.revenue > 0) || !(was.revenue > 0)) {
    return out('UNVERIFIED', 'profit, sales or cash figures are incomplete');
  }
  const midAt = years > R.recentYears ? yearEnd(end, R.recentYears) : null;
  const mid = midAt ? snap(midAt) : null;

  const growth = (now.revenue / was.revenue) ** (1 / years) - 1;
  const intensity = now.capex / now.revenue, before = was.capex / was.revenue;
  const margin = now.profit / now.revenue, improving = margin - was.profit / was.revenue >= R.marginImprovePoints;
  const fcf = now.ocf - now.capex;
  const added = now.invested != null && was.invested != null ? now.invested - was.invested : null;
  const material = v => v != null && v > R.capitalGrowthMaterial * was.invested;
  const level = now.invested != null ? now.profit / now.invested : null;
  const incremental = material(added) ? (now.profit - was.profit) / added : null;
  // money that has had at least a year to start earning
  const olderAdded = mid && mid.invested != null && was.invested != null ? mid.invested - was.invested : null;
  const mature = material(olderAdded) ? (now.profit - was.profit) / olderAdded : null;
  const investing = intensity - before >= R.intensityRisePoints || material(added);
  const issued = opts.shareChange ?? null;
  if (issued == null) notes.push('share change is not verified');
  const debtUp = now.netDebt != null && was.netDebt != null && now.netDebt > was.netDebt;
  const burning = fcf < 0;
  const cover = now.operating != null && now.interest > 0 ? now.operating / now.interest : null;
  const weak = cover != null && cover < R.interestCoverMinimum && now.netDebt > 0;
  const runway = burning && now.liquid != null ? now.liquid / -fcf : null;
  const funding = !burning ? 'own cash flow' : issued > R.shareIssuanceStrainPct ? 'new shares' : debtUp ? 'debt' : 'cash on hand';
  // smaller losses are progress, not yet a return: productive also needs an actual profit
  const good = incremental != null && incremental >= R.incrementalReturnHurdle && now.profit > 0;

  const metrics = { basis, years, from: then, to: end, revenueGrowth: round(growth), capexIntensity: round(intensity), capexIntensityBefore: round(before),
    margin: round(margin), marginImproving: improving, returnOnCapital: round(level), incrementalReturn: round(incremental), matureReturn: round(mature),
    cashPerProfit: now.netIncome != null && now.netIncome / now.revenue >= R.minimumMarginForCashRatio ? round(now.ocf / now.netIncome, 2) : null,
    freeCashFlow: fcf, interestCover: round(cover, 1), runwayYears: round(runway, 1), revenue: now.revenue, unit,
    extraCapex: Math.max(0, now.capex - before * now.revenue) };
  const done = (state, reason, business = null) => ({ state, reason, business, funding, metrics, missing: notes });

  // Funding strain needs real stress, not merely spending or issuing shares.
  if (weak && (burning || debtUp)) return done('FINANCING_STRAIN', 'profit barely covers interest while debt or the cash shortfall grows');
  if (burning && now.netDebt > 0 && debtUp && !good) return done('FINANCING_STRAIN', 'spending more than it earns, borrowing for it, without a good return to show');
  if (runway != null && runway < R.runwayYears && !good) return done('FINANCING_STRAIN', 'less than a year of cash at the present rate of spending');

  if (!investing) {
    const healthy = level != null && level >= R.incrementalReturnHurdle && !burning;
    return done('UNVERIFIED', healthy ? 'the existing business earns well; no large new investment to judge' : 'no large new investment to judge', healthy ? 'HEALTHY' : null);
  }
  if (good) return done('PRODUCTIVE_REINVESTMENT', growth >= R.revenueGrowthFloor ? 'the money added earns above the hurdle and sales are growing' : 'the money added earns above the hurdle, though sales grow slowly');
  if (incremental == null && added == null) return done('UNVERIFIED', 'invested capital cannot be built from the filed balances');
  if (mature != null && mature < R.incrementalReturnHurdle && !improving) return done('LOW_RETURN_REINVESTMENT', 'money invested more than a year ago still earns below the hurdle and margins are not improving');
  if (growth >= R.revenueGrowthFloor || improving) return done('INVESTMENT_IN_PROGRESS', improving ? (now.profit > 0 ? 'returns are below the hurdle but margins are improving' : 'still loss-making, with losses shrinking against sales') : 'sales are growing and the new money has had little time to earn');
  return done('UNVERIFIED', 'too early to judge and nothing yet shows it working');
}

module.exports = { reinvestment };
