'use strict';
const reg = require('../../docs/formulas/registry.json');
const run = require('./formula-run');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };
for (const e of reg.entries) {
  t(e.fixtures.length > 0, `${e.id} has a fixture`);
  for (const f of e.fixtures) {
    const got = run(e, f.args);
    t(JSON.stringify(got) === JSON.stringify(f.expected), `${f.id}: output changed; bump the version`, JSON.stringify(got)?.slice(0, 200));
  }
}
t(new Set(reg.entries.map(e => e.id)).size === reg.entries.length, 'ids are unique');
// every exported function is registered, or excluded with a reason
const known = new Set([...reg.entries, ...reg.excluded].map(e => `${e.module}.${e.function}`));
// a function re-exported by another module counts once
const same = new Set([...known].map(k => { const i = k.lastIndexOf('.'); return require(`../${k.slice(0, i)}`)[k.slice(i + 1)]; }));
for (const m of ['lib/multibagger', 'lib/quant-engine', 'lib/earnings-context', 'lib/industry', 'lib/shared/returns', 'lib/shared/score-band', 'lib/contracts', 'lib/shock']) {
  const mod = require(`../${m}`);
  const names = new Set([...Object.keys(mod), ...Object.getOwnPropertyNames(Object.getPrototypeOf(mod))]);
  for (const n of names) if (typeof mod[n] === 'function' && n !== 'constructor' && !(n in Object.prototype)) t(known.has(`${m}.${n}`) || same.has(mod[n]), `${m}.${n} is not registered or excluded`);
}
console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} registry checks passed`);
process.exit(fail ? 1 : 0);
