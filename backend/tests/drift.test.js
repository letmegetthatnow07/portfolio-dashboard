'use strict';
const { checkDrift } = require('../scripts/formula-drift');
const reg = require('../../docs/formulas/registry.json');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };
const db = { formula_fingerprints: [], findings: [] };
const sb = { from: n => { const f = {}; const q = { select: () => q, eq: (k, v) => { f[k] = v; return q; },
  insert: async r => { db[n].push(r); return { error: null }; },
  then: res => res({ data: db[n].filter(r => Object.entries(f).every(([k, v]) => r[k] === v)), error: null }) }; return q; } };
(async () => {
  const two = reg.entries.slice(0, 2);
  t((await checkDrift(sb, two)).recorded === 2, 'first run records fingerprints');
  const again = await checkDrift(sb, two);
  t(again.recorded === 0 && !again.drifted.length, 'unchanged formulas are quiet');
  db.formula_fingerprints[0].output_hash = 'x';
  t((await checkDrift(sb, two)).drifted[0] === two[0].id && db.findings.length === 1, 'same version with new output is drift');
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} drift tests passed`);
  process.exit(fail ? 1 : 0);
})();
