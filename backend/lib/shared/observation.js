'use strict';
/**
 * Missing is missing. Zero is zero. Unknown is unknown.
 * One vocabulary for every numeric observation so no script has to invent a default.
 */
const STATES = Object.freeze(['OK', 'MISSING', 'INSUFFICIENT_HISTORY', 'NOT_APPLICABLE', 'UNVERIFIED', 'STALE', 'FAILED', 'DISPUTED', 'REJECTED']);

const isNum = v => typeof v === 'number' && Number.isFinite(v);
/** Finite number or null. Never converts null/undefined/NaN/'' to 0. */
const num = v => (isNum(v) ? v : (typeof v === 'string' && v.trim() !== '' && isNum(Number(v)) ? Number(v) : null));

const ok = (value, meta = {}) => ({ ...meta, value: num(value), state: num(value) == null ? 'MISSING' : 'OK' });
const missing = (reason) => ({ value: null, state: 'MISSING', reason });
const unverified = (value, reason) => ({ value: num(value), state: 'UNVERIFIED', reason });
const notApplicable = (reason) => ({ value: null, state: 'NOT_APPLICABLE', reason });
const insufficient = (reason) => ({ value: null, state: 'INSUFFICIENT_HISTORY', reason });
const usable = o => !!o && o.state === 'OK' && isNum(o.value);

module.exports = { STATES, isNum, num, ok, missing, unverified, notApplicable, insufficient, usable };
