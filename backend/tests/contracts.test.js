'use strict';
const C = require('../lib/contracts');
const { PARAMS } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };
const asOf = '2026-12-22T00:00:00Z';

t(C.observation({ value: 0 }).state === 'OK' && C.observation({ value: 0 }).value === 0, 'zero is a real value');
t(C.observation({ value: '' }).state === 'MISSING' && C.observation({ value: null, state: 'OK' }).state === 'MISSING', 'no value is never OK');
t(C.publicBy({ publicAt: '2026-12-21T00:00:00Z' }, asOf) && !C.publicBy({ publicAt: '2026-12-23T00:00:00Z' }, asOf) && !C.publicBy({}, asOf), 'only facts public by the cutoff');

// hand calculation: (0.4*8 + 0.3*6) / 1.0 = 5.0, coverage 0.7
const comps = [{ key: 'roic', weight: 0.4, value: 8, required: true }, { key: 'fcf', weight: 0.3, value: 6 }, { key: 'growth', weight: 0.3, value: null, state: 'MISSING' }];
const r = C.scoreResult({ profile: 'x', components: comps, asOf, modelVersion: 't' });
t(r.score === 5 && r.coverage === 0.7 && r.missing[0] === 'growth', 'missing weight stays in the denominator', JSON.stringify(r));
const g = C.gatesFor(r);
t(g.store && g.display && !g.definitive && !g.action && g.verdictState === 'PROVISIONAL', 'under 80% coverage: provisional, no action');
const na = C.scoreResult({ profile: 'x', components: [comps[0], { key: 'growth', weight: 0.6, state: 'NOT_APPLICABLE' }], allowNotApplicable: ['growth'], asOf, modelVersion: 't' });
t(na.score === 8 && na.coverage === 1 && C.gatesFor(na).action, 'documented not-applicable weight leaves the denominator');
const req = C.scoreResult({ profile: 'x', components: [{ key: 'roic', weight: 0.1, state: 'MISSING', required: true }, { key: 'b', weight: 0.9, value: 9 }], asOf, modelVersion: 't' });
t(req.coverage === 0.9 && !C.gatesFor(req).definitive, 'a missing required input blocks even at 90% coverage');
t(C.scoreResult({ profile: 'x', components: [comps[2]], asOf, modelVersion: 't' }).score === null, 'nothing observed gives no score, not 0');
t(PARAMS.gates.definitive.minCoverage === 0.8, 'definitive gate is 80%');
console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} contract tests passed`);
process.exit(fail ? 1 : 0);
