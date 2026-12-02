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

module.exports = { classifyInstrument, FUND_TYPES, OTHER_FUND_TYPES };
