'use strict';
/**
 * Are two tickers one company (share classes such as A and C)? Answered by the SEC's own ticker list: same CIK.
 * No hand-kept alias list. true / false, or null when the list could not be read.
 */
const { getCik } = require('../shared/sec');

const secTicker = s => String(s || '').toUpperCase().replace(/[./]/g, '-');

function createSameCompany({ lookup = getCik } = {}) {
  return async (held, answered) => {
    try {
      const a = await lookup(secTicker(held)), b = await lookup(secTicker(answered));
      return !!a && a === b;                                   // a ticker the SEC does not list is not confirmed
    } catch (_) { return null; }
  };
}

module.exports = { createSameCompany };
