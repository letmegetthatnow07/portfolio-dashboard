'use strict';
/**
 * Missing data as a RANGE, never as a made-up number.
 * A score part is { lo, hi, coverage, missing[] } on the 0-10 scale. Known: lo = hi. Unknown: 0 to 10.
 * A verdict is definitive only when the worst and best case give the same band and coverage passes the gate.
 * Pure functions. Weights, bands and the coverage gate all come from params.json.
 */
const { PARAMS, isNum } = require('./shared/params');
const { scoreBand } = require('./shared/score-band');

const SCALE_MIN = 0, SCALE_MAX = 10;   // definition of the score scale, not a tunable
const BANDS = Object.freeze(['SELL', 'REDUCE', 'HOLD', 'BUY', 'STRONG_BUY']);
const round = x => +x.toFixed(6);       // so an exact threshold is not lost to floating point
const clamp = x => Math.min(SCALE_MAX, Math.max(SCALE_MIN, x));
const part = (lo, hi, coverage, missing) => ({ lo: round(clamp(lo)), hi: round(clamp(hi)), coverage: round(coverage), missing: [...new Set(missing)] });

/** A measured value (zero is a real value), or the full scale when it was not measured. */
function observed(value, key) {
  return isNum(value) ? part(value, value, 1, []) : part(SCALE_MIN, SCALE_MAX, 0, [key]);
}

/**
 * items: [{ key, weight, value | part, notApplicable? }]. Weights are fixed BEFORE data is fetched:
 * a missing item keeps its weight. Only notApplicable (a property of the instrument) removes one.
 * A nested part carries its own coverage and missing list upward.
 */
function weighted(items) {
  let all = 0, lo = 0, hi = 0, cov = 0; const missing = [];
  for (const it of items) {
    if (!isNum(it.weight) || it.weight < 0) throw new Error(`Bad weight for "${it.key}"`);
    if (it.notApplicable) continue;
    const p = it.part ?? observed(it.value, it.key);
    all += it.weight; lo += it.weight * p.lo; hi += it.weight * p.hi; cov += it.weight * p.coverage;
    missing.push(...p.missing);
  }
  if (!(all > 0)) throw new Error('No applicable weight');
  return part(lo / all, hi / all, cov / all, missing);
}

/** A formula branch that cannot be decided (e.g. hypergrowth or not): both outcomes stay possible. */
function either(a, b) {
  return part(Math.min(a.lo, b.lo), Math.max(a.hi, b.hi), Math.min(a.coverage, b.coverage), [...a.missing, ...b.missing]);
}

/** A ceiling that applies (e.g. cyclical peak). Use either(p, capAt(p, cap)) when it MIGHT apply. */
function capAt(p, cap) {
  return part(Math.min(p.lo, cap), Math.min(p.hi, cap), p.coverage, p.missing);
}

/** An adjustment known only to lie between min and max (min = max when measured). */
function shiftBy(p, min, max = min) {
  return part(p.lo + min, p.hi + max, p.coverage, p.missing);
}

/** Band at both ends, using the same regime-aware function as the live score. */
function bandVerdict(p, marketRegime = 'NORMAL') {
  const low = scoreBand(p.lo, marketRegime), high = scoreBand(p.hi, marketRegime);
  const base = { range: [p.lo, p.hi], coverage: p.coverage, missing: p.missing, atLeast: low, atMost: high };
  if (p.coverage < PARAMS.gates.definitive.minCoverage) return { ...base, state: 'INSUFFICIENT_COVERAGE', verdict: null, atLeast: null, atMost: null };
  if (low !== high) return { ...base, state: 'RANGE_SPANS_BANDS', verdict: null };
  return { ...base, state: 'DEFINITIVE', verdict: low };
}

module.exports = { BANDS, observed, weighted, either, capAt, shiftBy, bandVerdict };
