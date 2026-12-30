'use strict';
/**
 * SIDE-BY-SIDE CHECK. Changes no live score or signal.
 * Rebuilds the stock score with the live method, but carries every missing input as a range instead of a default.
 * Self-check: when nothing is missing, this MUST equal calculateScore(); otherwise the result is MISMATCH.
 * Formula constants mirror calculateScore (tests/range-score.test.js compares the two on thousands of inputs).
 * Final weights, bands and the coverage gate come from params.json.
 */
const { PARAMS, isNum } = require('./shared/params');
const { scoreBand } = require('./shared/score-band');
const v = require('./verdict-range');

/** The weights the live score used. Filed insider data, which only the trial has, means the with-insider weights. */
const trialWeights = (scoreObj, form4) => (form4 || !scoreObj.weights ? PARAMS.scoringProfiles.stock_with_insider : scoreObj.weights);
const c = x => Math.max(0, Math.min(10, x));
const UNKNOWN = [0, 10];
const known = x => [x, x];
const map = (r, f) => [f(r[0]), f(r[1])];    // f must be non-decreasing
const hull = (...rs) => [Math.min(...rs.map(r => r[0])), Math.max(...rs.map(r => r[1]))];
const branches = x => (x === null ? [false, true] : [x]);

/** fund score 0-10 as [lo, hi] plus coverage and missing inputs. `has` says which provider fields really arrived. */
function fundPart(f, { capex, sbcMillions }, P) {
  const has = f.has || {}, missing = [];
  const need = (ok, name) => { if (!ok) missing.push(name); return ok; };
  const hRoic = need(has.roic, 'roic'), hFcf = need(f.fcfMarginKnown === true && isNum(f.fcfMargin), 'fcf_margin'),
    hDe = need(isNum(f.debtToEquity), 'debt_equity'), hGm = need(has.grossMargin, 'gross_margin'),
    h3 = need(has.rev3y, 'revenue_3y'), h1 = need(has.revYoY, 'revenue_yoy'),
    hCapex = need(!!capex, 'sec_cash_flow'), hSbc = need(isNum(sbcMillions), 'sbc');
  const gm = f.grossMargin, cagr = h3 ? f.revenueGrowth3Y : null, yoy = h1 ? f.revenueGrowthYoY : null;

  let roicS = hRoic ? known(c(((f.roic - P.ROIC_FLOOR) / P.ROIC_RANGE) * 10)) : UNKNOWN;
  const capRoic = r => map(r, x => Math.min(x, 5));
  if (!hCapex) roicS = hull(roicS, capRoic(roicS));
  else if (capex.earningsQualityFlag === 'risk' && !capex.capexException) roicS = capRoic(roicS);

  const gm5 = f._grossMargin5Y;
  const peak = isNum(gm5) && hGm ? gm5 > 0.02 && gm > gm5 * P.CYCLICAL_PEAK_MULTIPLE : null;
  if (peak === null) missing.push('gross_margin_5y');

  // stock-based compensation reduces the cash-flow margin (and penalises the moat)
  let margin = hFcf ? known(f.fcfMargin) : null, sbcRatio = null;   // sbcRatio: null = no penalty applies
  let sbcPenalty = known(0);
  // Unknown cash-flow yield = yield absent although cash flow is not known to be zero or negative.
  const hasYield = f.fcfYield != null, burning = hFcf && f.fcfMargin <= 0, yieldUnknown = !hasYield && !burning;
  if (!hSbc) sbcPenalty = [0, P.MOAT.sbcHeavyPenalty];
  else if (sbcMillions > 0 && f.marketCapM > 0 && yieldUnknown) sbcPenalty = [0, P.MOAT.sbcHeavyPenalty];
  else if (sbcMillions > 0 && f.marketCapM > 0 && (f.fcfYield != null || (hFcf && f.fcfMargin <= 0))) {
    const fcfM = f.fcfYield != null ? f.fcfYield * f.marketCapM : 0;
    sbcRatio = fcfM > 0 ? sbcMillions / fcfM : 10;
    if (hFcf) margin = known(fcfM > 0 ? Math.max(0, f.fcfMargin * (1 - sbcRatio)) : 0);
    sbcPenalty = known(sbcRatio > P.SBC_HEAVY_THRESHOLD ? P.MOAT.sbcHeavyPenalty : sbcRatio > P.SBC_WATCH_THRESHOLD ? P.MOAT.sbcWatchPenalty : 0);
  }
  let fcfS = margin ? map(margin, x => c((x / P.FCF_MARGIN_DIVISOR) * 10)) : UNKNOWN;
  if (margin && margin[0] > 0 && (!hSbc || (sbcMillions > 0 && yieldUnknown))) fcfS = [0, fcfS[1]];          // unknown SBC could absorb the cash flow
  const bonus = r => map(r, x => Math.min(10, x + P.CAPEX_FCF_BONUS));
  if (!hCapex) fcfS = hull(fcfS, bonus(fcfS)); else if (capex.capexException) fcfS = bonus(fcfS);

  let deS = UNKNOWN;
  if (hDe) deS = known(f.debtToEquity < 0 ? P.NEGATIVE_EQUITY_SCORE : c(10 - (f.debtToEquity / P.DEBT_EQUITY_ZERO_SCORE_AT) * 10));

  const growthS = g => c(P.REV_GROWTH_NEUTRAL_SCORE + g / P.REV_GROWTH_DIVISOR);
  const cagrS = h3 ? known(growthS(cagr)) : UNKNOWN, yoyS = h1 ? known(growthS(yoy)) : UNKNOWN;
  let revGS = [0, 1].map(i => yoyS[i] * P.REV_BLEND.yoy + cagrS[i] * P.REV_BLEND.cagr);
  if (h3 && h1) {
    let x = revGS[0];
    if (yoy > cagr * P.LOW_BASE.multiple && cagr < P.LOW_BASE.cagrBelow) x = Math.min(x, P.LOW_BASE.cap);
    revGS = known(x);
  }

  // hypergrowth: decided only if the inputs that could rule it in or out are present
  const hyper = (h3 && cagr <= P.HYPERGROWTH_CAGR_MIN) || (hGm && gm <= P.HYPERGROWTH_GM_MIN) || peak === true ? false
    : (h3 && hGm && peak === false) ? true : null;

  const moatGm = hGm ? known(c((gm - P.MOAT.grossMarginFloor) / P.MOAT.grossMarginStep)) : UNKNOWN;
  const conv = hFcf && isNum(f.fcfConversion) && has.opMargin ? known(c(f.fcfConversion * P.MOAT.conversionScale)) : UNKNOWN;
  if (conv === UNKNOWN) missing.push('fcf_conversion');
  const hurdle = hRoic ? known(c(((f.roic - P.MOAT.roicHurdle) / P.MOAT.roicRange) * 10)) : UNKNOWN;
  if (yieldUnknown) missing.push('fcf_yield');
  // A cash-burning company gets no yield adjustment in the live formula. Mirrored here on purpose; flagged for a decision.
  const moatYield = hasYield ? known(f.fcfYield < P.MOAT_FCF_YIELD.low ? -P.MOAT.yieldAdjustment : f.fcfYield > P.MOAT_FCF_YIELD.high ? P.MOAT.yieldAdjustment : 0) : yieldUnknown ? [-P.MOAT.yieldAdjustment, P.MOAT.yieldAdjustment] : known(0);
  const moat = [0, 1].map(i => c(parseFloat((hurdle[i] * P.MOAT.weights.hurdle + moatGm[i] * P.MOAT.weights.grossMargin + cagrS[i] * P.MOAT.weights.growth + conv[i] * P.MOAT.weights.conversion
    - sbcPenalty[1 - i] + moatYield[i]).toFixed(1))));
  const fy = f.fcfYield;
  const adjFor = y => (P.FCF_YIELD_ADJ.find(([min]) => y > min) || [0, P.FCF_YIELD_ADJ_FLOOR])[1];
  const valAdj = hasYield ? known(adjFor(fy)) : yieldUnknown ? [P.FCF_YIELD_ADJ_FLOOR, P.FCF_YIELD_ADJ[0][1]] : known(0);

  const outcomes = [];
  for (const h of branches(hyper)) for (const p of branches(peak)) {
    outcomes.push([0, 1].map(i => {
      const w = P.FUND_WEIGHTS[h ? 'hypergrowth' : 'standard'];
      let s = roicS[i] * w.roic + fcfS[i] * w.fcf + deS[i] * w.debt + revGS[i] * w.growth;
      if (p) s = Math.min(s, P.CYCLICAL_PEAK_SCORE_CAP);
      s = c(parseFloat((s * (1 - P.MOAT_BLEND) + moat[i] * P.MOAT_BLEND).toFixed(2)));
      return c(s + valAdj[i]);
    }));
  }
  const [lo, hi] = hull(...outcomes);

  // coverage = the four weighted fund inputs; if the formula branch is unknown, take the lower coverage
  const cover = w => w.roic * !!hRoic + w.fcf * !!hFcf + w.debt * !!hDe + w.growth * !!(h3 && h1);
  const coverage = Math.min(...branches(hyper).map(h => cover(P.FUND_WEIGHTS[h ? 'hypergrowth' : 'standard'])));
  return { lo, hi, coverage: +coverage.toFixed(6), missing };
}

/** Fill cash-flow figures from SEC filings (USD). Returns the same object when there is nothing usable. */
function withSecCash(f, cash) {
  if (cash?.state !== 'OK') return f;
  const margin = cash.fcf / cash.revenue, op = f.has?.opMarginValue;
  return {
    ...f, fcfMargin: margin, fcfMarginKnown: true,
    fcfYield: f.marketCapM > 0 ? cash.fcf / 1e6 / f.marketCapM : null,
    fcfConversion: op > 0 ? Math.min(1.5, margin / op) : f.fcfConversion,
    fcfConversionKnown: op > 0 || !!f.fcfConversionKnown,
  };
}

function techPart(priceData, t) {
  const price = priceData?.price, missing = [];
  if (!t || !(price > 0)) return { lo: 0, hi: 10, coverage: 0, missing: ['price_history'] };
  const bars = t.historyAsc?.length ?? 0;
  const trend = (ok, sma, width, name) => (ok && sma > 0 ? known(c(5 + ((price - sma) / sma / width) * 5)) : (missing.push(name), UNKNOWN));
  const t200 = trend(bars >= 200, t.sma200, 0.05, 'sma200'), t50 = trend(bars >= 50, t.sma50, 0.04, 'sma50');
  const r = t.rsi;
  const rsiS = bars >= 15 && isNum(r) ? known(r < 25 ? 10 : r < 40 ? 9 : r < 55 ? 7 : r <= 70 ? 10 : r <= 80 ? 6 : 2)
    : (missing.push('rsi'), UNKNOWN);
  const [lo, hi] = [0, 1].map(i => (t200[i] * 0.60 + t50[i] * 0.40) * 0.50 + rsiS[i] * 0.50);
  const coverage = 0.30 * (t200 !== UNKNOWN) + 0.20 * (t50 !== UNKNOWN) + 0.50 * (rsiS !== UNKNOWN);
  return { lo, hi, coverage: +coverage.toFixed(6), missing };
}

/**
 * input: { priceData, fundamentals, technicals, ratings, insiderData, hasNews, capex, sbcMillions,
 *          scoreObj, earningsAdj, newsAdj8K, marketRegime, scoringParams }
 */
function rangeCheck(input) {
  const { scoreObj, marketRegime = 'NORMAL' } = input;
  const current = { score: scoreObj.total, band: scoreBand(scoreObj.total, marketRegime) };
  if (scoreObj._8kCriticalOverride) return { state: 'CRITICAL_EVENT', verdict: null, current, range: null, coverage: null, missing: [] };

  const liveFund = fundPart(input.fundamentals, { capex: input.capex, sbcMillions: input.sbcMillions }, input.scoringParams);
  const filled = withSecCash(input.fundamentals, input.secCash);
  const fund = filled === input.fundamentals ? liveFund : fundPart(filled, { capex: input.capex, sbcMillions: input.sbcMillions }, input.scoringParams);
  const form4 = input.form4?.state === 'OK' && isNum(input.form4Score);
  const ratingTotal = ['strongBuy', 'buy', 'hold', 'sell', 'strongSell'].reduce((s, k) => s + (input.ratings?.[k] || 0), 0);
  const insiderOk = !!input.insiderData && input.insiderData._source !== 'finnhub';   // that fallback invents dollar amounts
  const parts = {
    fund: { part: fund },
    tech: { part: techPart(input.priceData, input.technicals) },
    rating: { value: ratingTotal > 0 ? scoreObj.rating : null },
    news: { value: input.hasNews ? scoreObj.news : null },
    insider: { value: form4 ? input.form4Score : insiderOk ? scoreObj.insider : null },
  };
  let p = v.weighted(Object.entries(trialWeights(scoreObj, form4)).map(([key, weight]) => ({ key, weight, ...parts[key] })));
  if (isNum(input.earningsAdj) && input.earningsAdj !== 0) p = v.shiftBy(p, input.earningsAdj);

  const out = v.bandVerdict(p, marketRegime);
  const result = { state: out.state, verdict: out.verdict, atLeast: out.atLeast, atMost: out.atMost, range: out.range, coverage: out.coverage, missing: out.missing, current };

  // self-check against the live engine wherever there is nothing to disagree about
  const differs = (part, live) => part.missing.length === 0 && (Math.abs(part.lo - live) > 0.011 || Math.abs(part.hi - live) > 0.011);
  if (differs(liveFund, scoreObj.fund) || differs(parts.tech.part, scoreObj.tech)) return { ...result, state: 'MISMATCH', verdict: null };
  return result;
}

module.exports = { rangeCheck, fundPart, techPart, withSecCash };
