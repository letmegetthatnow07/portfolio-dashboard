'use strict';
/** Which warning windows have enough history. UNAVAILABLE is not a clear: that window has simply not been tested. */
const { PARAMS } = require('./shared/params');

function cascadeStatus(history) {
  const n = history?.length ?? 0, c = PARAMS.cascade;
  const at = days => (n >= days ? 'OK' : 'UNAVAILABLE');
  return { w1: at(c.w1Days), w2: at(c.w2Days), w3: at(c.w3Days), w4: at(c.w4Days), observations: n };
}

module.exports = { cascadeStatus };
