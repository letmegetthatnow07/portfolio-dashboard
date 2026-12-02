'use strict';
/**
 * Shared parameter loader. ONE file (src/shared/params.json) feeds the backend and the dashboard,
 * so a number can never be X in one script and Y in another.
 */
const raw = require('../../../src/shared/params.json');

const deepFreeze = o => { Object.values(o).forEach(v => { if (v && typeof v === 'object') deepFreeze(v); }); return Object.freeze(o); };
const PARAMS = deepFreeze(JSON.parse(JSON.stringify(raw)));

const isNum = v => typeof v === 'number' && Number.isFinite(v);

/** weights x component scores. Every weighted component must be a finite number: no silent defaults here. */
function applyWeights(profile, comps) {
  const w = PARAMS.scoringProfiles[profile];
  if (!w) throw new Error(`Unknown scoring profile "${profile}"`);
  let total = 0;
  for (const [k, weight] of Object.entries(w)) {
    if (!isNum(comps[k])) throw new Error(`Component "${k}" missing for profile "${profile}"`);
    total += weight * comps[k];
  }
  return total;
}

/** Share of the intended weight backed by real data. present = { comp: boolean }. */
function coverageOf(weights, present) {
  let have = 0, all = 0;
  for (const [k, weight] of Object.entries(weights || {})) { all += weight; if (present && present[k]) have += weight; }
  return all > 0 ? +(have / all).toFixed(3) : null;
}

module.exports = { PARAMS, applyWeights, coverageOf, isNum };
