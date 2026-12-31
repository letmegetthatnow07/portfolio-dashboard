'use strict';
/**
 * Shadow comparison of one change at a time, with identical weights (the with-insider profile; an unknown insider
 * input stays at its listed neutral). Changes no live score.
 */
const { PARAMS } = require('./shared/params');

const COLUMNS = Object.freeze(['Baseline', 'SEC cash only', 'Filed insiders only', 'Both, current rules', 'Both, revised rules']);

/** The live rules with the revised cash-flow overrides from params.layer1.REVISED_CASHFLOW. */
function revisedRules(P = PARAMS.layer1) {
  const R = P.REVISED_CASHFLOW;
  return { ...P, ...R, MOAT: { ...P.MOAT, ...R.MOAT } };
}

/** score(fundamentals, insiderData, rules) -> the engine's score object. */
function runExperiments({ score, base, filed, form4, weights = PARAMS.scoringProfiles.stock_with_insider, earningsAdj = 0 }) {
  const insider = form4?.state === 'OK' ? form4 : null, live = PARAMS.layer1;
  const cases = [[base, null, live], [filed, null, live], [base, insider, live], [filed, insider, live], [filed, insider, revisedRules()]];
  return cases.map(([f, i, rules], k) => {
    if (!f || (k === 1 && !filed) || ((k === 2) && !insider)) return null;
    const o = score({ ...f }, i, rules);
    if (o._8kCriticalOverride) return +o.total.toFixed(2);
    const total = Object.entries(weights).reduce((s, [name, w]) => s + w * o[name], 0) + (earningsAdj || 0);
    return +Math.max(0, Math.min(10, total)).toFixed(2);
  });
}

module.exports = { runExperiments, revisedRules, COLUMNS };
