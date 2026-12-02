'use strict';
const { PARAMS, isNum } = require('./params');

/** The ONE function that turns a 0-10 composite into a band. Regime-aware. Null score = no band. */
function scoreBand(score, marketRegime = 'NORMAL') {
  if (!isNum(score)) return null;
  const b = PARAMS.scoreBands;
  const strong = b.strongBuy[marketRegime] ?? b.strongBuy.default;
  const buy = b.buy[marketRegime] ?? b.buy.default;
  if (score >= strong) return 'STRONG_BUY';
  if (score >= buy) return 'BUY';
  if (score >= b.hold) return 'HOLD';
  if (score >= b.reduce) return 'REDUCE';
  return 'SELL';
}
module.exports = { scoreBand };
