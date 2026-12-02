'use strict';
/**
 * Intraday jobs must use the weights the daily score was BUILT with, never a guess from the instrument type.
 * daily-update stores { profile, weights } in score_breakdown; until the first nightly run after Phase 0 a legacy
 * fallback derives the profile from the same params.json and says so.
 */
const { PARAMS, isNum } = require('./params');

function newsWeightFor(stock) {
  const sb = stock && stock.score_breakdown;
  if (sb && sb.weights && isNum(sb.weights.news)) return { weight: sb.weights.news, source: 'snapshot', profile: sb.profile ?? null };
  const isEtf = !!stock && (stock.instrument_type === 'ETF' || stock.type === 'ETF');
  const profile = sb && sb.profile && PARAMS.scoringProfiles[sb.profile] ? sb.profile : (isEtf ? 'etf_no_ratings' : 'stock_with_insider');
  const w = PARAMS.scoringProfiles[profile].news;
  return isNum(w) ? { weight: w, source: `legacy:${profile}`, profile } : { weight: null, source: 'none', profile: null };
}
module.exports = { newsWeightFor };
