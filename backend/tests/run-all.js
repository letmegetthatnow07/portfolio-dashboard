'use strict';
// node backend/tests/run-all.js   (npm test in backend/)
const { spawnSync } = require('child_process');
const path = require('path');
const suites = ['shared.test.js', 'shared2.test.js', 'earnings-context.test.js', 'infra.test.js', 'wiring.test.js', 'mb-scenarios.js', 'mb-fuzz.js', 'mb-sweep.js', 'regression-history.js'];
let bad = 0;
for (const s of suites) {
  const r = spawnSync(process.execPath, [path.join(__dirname, s)], { encoding: 'utf8', env: { ...process.env, LOG_FILE: path.join(require('os').tmpdir(), 'alpha-tests.log') } });
  const last = (r.stdout || '').trim().split('\n').filter(Boolean).pop() || '(no output)';
  console.log(`${r.status === 0 ? 'PASS' : 'FAIL'}  ${s.padEnd(28)} ${last}`);
  if (r.status !== 0) { bad++; console.log((r.stdout || '') + (r.stderr || '')); }
}
console.log(bad ? `\n${bad} suite(s) FAILED` : '\nAll suites passed');
process.exit(bad ? 1 : 0);
