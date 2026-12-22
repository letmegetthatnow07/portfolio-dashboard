'use strict';
const reg = require('../../docs/formulas/registry.json');
const run = require('./formula-run');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };
for (const e of reg.entries) {
  t(e.fixtures.length > 0, `${e.id} has a fixture`);
  for (const f of e.fixtures) {
    const got = run(e, f.args);
    t(JSON.stringify(got) === JSON.stringify(f.expected), `${f.id}: output changed; bump the version`, JSON.stringify(got));
  }
}
// every exported function in these modules is either registered or listed as pending
const known = new Set([...reg.entries, ...reg.pending].map(e => `${e.module}.${e.function}`));
for (const m of ['lib/multibagger', 'lib/quant-engine']) {
  const mod = require(`../${m}`);
  const names = new Set([...Object.keys(mod), ...Object.getOwnPropertyNames(Object.getPrototypeOf(mod))]);
  for (const n of names) if (typeof mod[n] === 'function' && n !== 'constructor' && !(n in Object.prototype)) t(known.has(`${m}.${n}`), `${m}.${n} is not registered or pending`);
}
console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} registry checks passed`);
process.exit(fail ? 1 : 0);
