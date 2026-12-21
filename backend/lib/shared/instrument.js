'use strict';
/**
 * INSTRUMENT TAXONOMY: one place that decides "what is this security?"
 * An unknown security stays UNKNOWN. A failed lookup is never a Common Stock.
 *
 * type        STOCK | ADR | PREFERRED | REIT | ETF | FUND_OTHER | UNKNOWN
 * scoringPath OPERATING_COMPANY  full company model
 *             FUND_TECH_NEWS     ETFs and fund-like securities (trend + news, plus ratings when present)
 *             BLOCKED            not scored until verified
 * verified    VERIFIED (provider data) | MANUAL (user said so) | UNVERIFIED
 */
const FUND_TYPES = new Set(['ETP', 'ETF', 'Open-End Fund']);
const OTHER_FUND_TYPES = new Set(['Closed-End Fund']);

function classifyInstrument({ finnhubType = null, fmpIsEtf = null, fmpIsFund = null, lookupOk = null, manualType = null } = {}) {
  const flags = [];
  const manual = typeof manualType === 'string' ? manualType.trim().toLowerCase() : null;
  const providerKnown = (typeof finnhubType === 'string' && finnhubType.trim() !== '') || fmpIsEtf === true || fmpIsFund === true;

  let type = 'UNKNOWN', verified = 'UNVERIFIED';
  if (providerKnown) {
    verified = 'VERIFIED';
    if (fmpIsEtf === true || FUND_TYPES.has(finnhubType)) type = 'ETF';
    else if (fmpIsFund === true || OTHER_FUND_TYPES.has(finnhubType)) type = 'FUND_OTHER';
    else if (finnhubType === 'REIT') type = 'REIT';
    else if (finnhubType === 'DR') type = 'ADR';
    else if (finnhubType === 'Preferred Stock') type = 'PREFERRED';
    else if (finnhubType === 'Common Stock') type = 'STOCK';
    else { type = 'UNKNOWN'; verified = 'UNVERIFIED'; flags.push('UNRECOGNISED_PROVIDER_TYPE'); }
    if (finnhubType === 'Common Stock' && (fmpIsEtf === true || fmpIsFund === true)) flags.push('SOURCE_CONFLICT_FUND_VS_STOCK');
  }
  if (manual && type === 'UNKNOWN') {
    if (manual === 'etf') { type = 'ETF'; verified = 'MANUAL'; }
    else if (manual === 'stock') { type = 'STOCK'; verified = 'MANUAL'; }
    flags.push('USER_ASSERTED_TYPE');
  } else if (manual && ((manual === 'stock' && (type === 'ETF' || type === 'FUND_OTHER')) || (manual === 'etf' && type === 'STOCK'))) {
    flags.push('USER_TYPE_DIFFERS_FROM_PROVIDER');   // provider wins; the user is told
  }
  if (type === 'UNKNOWN' && lookupOk === false) flags.push('LOOKUP_FAILED');

  const scoringPath = type === 'STOCK' || type === 'ADR' || type === 'PREFERRED' ? 'OPERATING_COMPANY'
    : type === 'ETF' || type === 'FUND_OTHER' || type === 'REIT' ? 'FUND_TECH_NEWS'
    : 'BLOCKED';
  return { type, scoringPath, verified, isFundLike: scoringPath === 'FUND_TECH_NEWS', flags };
}

/**
 * Legacy value every older reader understands: 'ETF' for anything on the fund path (ETF, REIT, other funds),
 * 'ADR', 'Stock', or 'Unknown' (never silently 'Stock'). New code should also read scoringPath / instrument_class.
 */
function legacyInstrumentType(c) {
  if (!c) return 'Unknown';
  if (c.scoringPath === 'FUND_TECH_NEWS') return 'ETF';
  if (c.type === 'ADR') return 'ADR';
  if (c.scoringPath === 'OPERATING_COMPANY') return 'Stock';
  return 'Unknown';
}
/** True for a stored portfolio record that belongs on the fund path. Works for old and new records. */
function isFundLikeRecord(s) {
  if (!s) return false;
  if (s.scoring_path) return s.scoring_path === 'FUND_TECH_NEWS';
  return s.instrument_type === 'ETF' || s.type === 'ETF';
}
/** True when the security must NOT be scored yet (type unverified). */
const isBlockedRecord = s => !!s && (s.scoring_path === 'BLOCKED' || s.instrument_type === 'Unknown');

module.exports = { classifyInstrument, legacyInstrumentType, isFundLikeRecord, isBlockedRecord, FUND_TYPES, OTHER_FUND_TYPES };
