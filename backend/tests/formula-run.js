'use strict';
// Runs one registry entry on one fixture. JSON round trip so results compare as stored.
module.exports = (entry, args) => {
  const mod = require(`../${entry.module}`);
  return JSON.parse(JSON.stringify({ v: mod[entry.function](...JSON.parse(JSON.stringify(args))) ?? null }, (k, x) => (typeof x === 'number' && k !== 'paramsVersion' ? +x.toFixed(9) : k === 'paramsVersion' ? undefined : x))).v;
};
