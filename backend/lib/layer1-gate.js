'use strict';
/**
 * Can today's Layer 1 verdict be trusted? Pure: no network, no clock.
 * A company needs ROIC, 3-year revenue growth, free-cash-flow margin, debt/equity and cash-flow yield, plus the coverage in
 * params.gates.definitive. A missing component was filled with the middle value 5 in the score, so the verdict must be the
 * same whether that component is really 0 or 10. A critical 8-K is evidence on its own and always passes.
 */
const { PARAMS, isNum } = require('./shared/params');
const { scoreBand } = require('./shared/score-band');

function requiredMissing(f) {
  if (!f) return ['fundamentals'];
  const out = [];
  if (!f.has?.roic) out.push('roic');
  if (!f.has?.rev3y) out.push('revenue_3y');
  if (f.fcfMarginKnown !== true) out.push('fcf_margin');
  if (!isNum(f.debtToEquity)) out.push('debt_equity');
  // a cash-burning company has no positive yield to report; that is a known fact, not a gap
  if (!isNum(f.fcfYield) && !(f.fcfMarginKnown === true && f.fcfMargin <= 0)) out.push('fcf_yield');
  return out;
}

/** Share of the score's inputs that are really present, counting what is missing inside the fundamentals part. */
function inputCoverage(isETF, fundamentals, scoreObj) {
  if (isETF || !fundamentals || scoreObj.coverage == null) return scoreObj.coverage;
  const W = PARAMS.layer1.FUND_WEIGHTS[fundamentals._hypergrowthMode ? 'hypergrowth' : 'standard'];
  const gone = requiredMissing(fundamentals);
  const lost = [['roic', W.roic], ['revenue_3y', W.growth], ['fcf_margin', W.fcf], ['debt_equity', W.debt]]
    .reduce((s, [name, w]) => s + (gone.includes(name) ? w : 0), 0);
  return +Math.max(0, scoreObj.coverage - (scoreObj.weights.fund || 0) * lost).toFixed(3);
}

/** Inputs that move the score but carry no weight of their own: "core" coverage can be 100% without them. */
function otherGaps(isETF, fundamentals) {
  if (isETF || !fundamentals) return [];
  const out = [];
  if (fundamentals.fcfConversionKnown === false) out.push('cash conversion');
  if (!isNum(fundamentals.fcfYield) && fundamentals.fcfMargin > 0) out.push('cash-flow yield');
  if (fundamentals.has && fundamentals.has.grossMargin === false) out.push('gross margin');
  if (!isNum(fundamentals._grossMargin5Y)) out.push('5-year gross margin');
  return out;
}

/** Share of the required inputs that are present, whatever their weight. ETFs have none: not applicable. */
const requiredCoverage = (isETF, f) => (isETF ? null : +Math.max(0, 1 - requiredMissing(f).length / REQUIRED_INPUTS).toFixed(2));
const REQUIRED_INPUTS = 5;   // roic, revenue_3y, fcf_margin, debt_equity, fcf_yield

function inputGate({ isETF, fundamentals, scoreObj, marketRegime = 'NORMAL' }) {
  if (scoreObj._8kCriticalOverride) return { definitive: true, reasons: [], coverage: scoreObj.coverage, lo: 0, hi: 0 };
  const reasons = isETF ? [] : requiredMissing(fundamentals).map(x => `missing ${x}`);
  const open = Object.entries(scoreObj.weights).filter(([k]) => scoreObj.missing.includes(k)).reduce((s, [, w]) => s + w, 0);
  // unknown cash conversion was filled with a middle value inside the moat part: the verdict must not depend on it
  const L = PARAMS.layer1;
  const conversion = !isETF && fundamentals?.fcfConversionKnown === false ? 10 * (scoreObj.weights.fund || 0) * L.MOAT_BLEND * L.MOAT.weights.conversion : 0;
  const lo = Math.max(0, scoreObj.total - 5 * open - conversion), hi = Math.min(10, scoreObj.total + 5 * open + conversion);
  const coverage = inputCoverage(isETF, fundamentals, scoreObj);
  if (!(coverage >= PARAMS.gates.definitive.minCoverage)) reasons.push(`only ${Math.round(100 * coverage)}% of inputs present`);
  if (scoreBand(lo, marketRegime) !== scoreBand(hi, marketRegime)) reasons.push('verdict depends on a missing input');
  return { definitive: reasons.length === 0, reasons, coverage, otherGaps: otherGaps(isETF, fundamentals), requiredCoverage: requiredCoverage(isETF, fundamentals), lo: +lo.toFixed(2), hi: +hi.toFixed(2) };
}

module.exports = { inputGate, inputCoverage, requiredMissing };
