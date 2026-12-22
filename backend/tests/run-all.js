'use strict';
// node backend/tests/run-all.js   (npm test in backend/)
const { spawnSync } = require('child_process');
const fs = require('fs'), path = require('path');
// every *.test.js is found automatically; the four older suites have other names and are listed
const legacy = ['mb-scenarios.js', 'mb-fuzz.js', 'mb-sweep.js', 'regression-history.js'];
const suites = [...fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).sort(), ...legacy];
let bad = 0;
for (const s of suites) {
  const r = spawnSync(process.execPath, [path.join(__dirname, s)], { encoding: 'utf8', env: { ...process.env, LOG_FILE: path.join(require('os').tmpdir(), 'alpha-tests.log') } });
  const last = (r.stdout || '').trim().split('\n').filter(Boolean).pop() || '(no output)';
  console.log(`${r.status === 0 ? 'PASS' : 'FAIL'}  ${s.padEnd(28)} ${last}`);
  if (r.status !== 0) { bad++; console.log((r.stdout || '') + (r.stderr || '')); }
}
console.log(bad ? `\n${bad} suite(s) FAILED` : `\nAll ${suites.length} suites passed`);
process.exit(bad ? 1 : 0);
