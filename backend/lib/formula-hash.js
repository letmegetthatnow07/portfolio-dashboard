'use strict';
const crypto = require('crypto');
// Compact fixtures: {"$bars":[n,start,step]} price bars, {"$fund":[n,start,step]} score history.
const expand = v => {
  if (Array.isArray(v)) return v.map(expand);
  if (!v || typeof v !== 'object') return v;
  if (v.$bars) { const [n, s, d] = v.$bars; return Array.from({ length: n }, (_, i) => ({ t: i * 86400000, c: s + i * d + (i % 5), v: 1000 + i, rsi: 50 })); }
  if (v.$fund) { const [n, s, d] = v.$fund; return Array.from({ length: n }, (_, i) => ({ fund_score: s + i * d })); }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)]));
};
const stable = (k, x) => (k === 'paramsVersion' ? undefined : typeof x === 'number' ? +x.toFixed(9) : x);

/** Output of one registered formula on one argument list, as it would be stored in JSON. */
function run(entry, args) {
  const mod = require(`./${entry.module.replace(/^lib\//, '')}`);
  const out = mod[entry.function].apply(mod, expand(JSON.parse(JSON.stringify(args))));
  return JSON.parse(JSON.stringify({ v: out ?? null }, stable)).v;
}
const hashEntry = e => crypto.createHash('sha256').update(JSON.stringify(e.fixtures.map(f => run(e, f.args)))).digest('hex');

module.exports = { run, hashEntry };
