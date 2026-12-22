'use strict';
/**
 * Shared contracts: observation, ScoreResult and the five gates.
 * Pure functions. No clock, no network: the caller passes asOf.
 */
const { STATES, isNum, num } = require('./shared/observation');
const { PARAMS } = require('./shared/params');

const OBSERVATION_FIELDS = Object.freeze(['value', 'state', 'source', 'accession', 'periodStart', 'periodEnd', 'publicAt',
  'ingestedAt', 'retrievedAt', 'unit', 'currency', 'scale', 'shareBasis', 'accountingBasis', 'hash', 'reason']);
const GATES = Object.freeze(['store', 'calculate', 'definitive', 'action', 'display']);

/** Full observation. Unknown fields are null. An OK state without a finite value becomes MISSING. */
function observation(input = {}) {
  const o = Object.fromEntries(OBSERVATION_FIELDS.map(k => [k, input[k] ?? null]));
  o.value = num(input.value);
  o.state = input.state ?? (o.value == null ? 'MISSING' : 'OK');
  if (!STATES.includes(o.state)) throw new Error(`Unknown observation state "${o.state}"`);
  if (o.state === 'OK' && o.value == null) o.state = 'MISSING';
  return o;
}

/** Point-in-time rule: a decision may use only facts public by its cutoff. No publicAt = not usable. */
function publicBy(obs, asOf) {
  const p = Date.parse(obs?.publicAt), c = Date.parse(asOf);
  if (!Number.isFinite(c)) throw new Error('asOf is required');
  return Number.isFinite(p) && p <= c;
}

/**
 * components: [{ key, weight, value, state?, required? }], value on the 0-10 scale.
 * Missing weight stays in the denominator. NOT_APPLICABLE leaves it only if the key is listed in
 * allowNotApplicable (the profile's documented list).
 */
function scoreResult({ profile, components, blockers = [], allowNotApplicable = [], asOf, modelVersion }) {
  if (!Number.isFinite(Date.parse(asOf))) throw new Error('asOf is required');
  if (!modelVersion) throw new Error('modelVersion is required');
  let expected = 0, observed = 0, sum = 0;
  const missing = [], block = [...blockers];
  for (const c of components) {
    if (!isNum(c.weight) || c.weight < 0) throw new Error(`Bad weight for "${c.key}"`);
    if (c.state === 'NOT_APPLICABLE' && allowNotApplicable.includes(c.key)) continue;
    expected += c.weight;
    if ((c.state ?? 'OK') === 'OK' && isNum(c.value)) { observed += c.weight; sum += c.weight * c.value; }
    else { missing.push(c.key); if (c.required) block.push(`REQUIRED_MISSING:${c.key}`); }
  }
  const round = x => +x.toFixed(6);
  return {
    score: observed > 0 ? round(sum / expected) : null,
    profile, coverage: expected > 0 ? round(observed / expected) : null,
    expectedWeight: round(expected), observedWeight: round(observed),
    missing, blockers: block, modelVersion, paramsVersion: PARAMS.paramsVersion, asOf,
  };
}

/** Which of the five gates this result passes. Enough to store is never enough to act. */
function gatesFor(result) {
  const out = {};
  for (const g of GATES) {
    const min = PARAMS.gates[g].minCoverage;
    const enough = result.coverage != null ? result.coverage >= min : min === 0;
    const blocked = (g === 'definitive' || g === 'action') && result.blockers.length > 0;
    out[g] = enough && !blocked && !(g === 'action' && PARAMS.switches.systemHalt);
  }
  out.verdictState = out.definitive ? 'DEFINITIVE' : 'PROVISIONAL';
  return out;
}

module.exports = { OBSERVATION_FIELDS, GATES, observation, publicBy, scoreResult, gatesFor };
