'use strict';
const C = require('../lib/analytics/correlation');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const row = (symbol, o) => ({ symbol, date: '2026-12-01', action: 'HOLD', regime_status: 'NORMAL', beta_63d: 1.2, quality_score: 6, excess_return_pct: 3, ...o });

const s = C.regimeStats([row('A'), row('A', { excess_return_pct: null }), row('A', { beta_63d: 1, excess_return_pct: 0 })], '2026-11-01');
t(s.A.alpha21 === 3 && s.A.alpha63 === 3 && s.A.dataRows === 3, 'missing and failed figures are left out, not counted as 0', s.A);

const many = (sym, o) => Array.from({ length: 25 }, () => row(sym, o));
const st = C.regimeStats([...many('A'), ...many('B', { excess_return_pct: null })], '2026-11-01');
const [i] = C.insightsOf(['A', 'B'], { A: { A: 1, B: 0.9 }, B: { A: 0.9, B: 1 } }, st);
t(i.verdict === 'MONITOR' && i.winner === null, 'a missing alpha never wins or loses a comparison', i);

const days = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'];
const prices = { A: {}, B: {} };
for (const d of ['2026-11-02', '2026-11-03', '2026-11-05']) { prices.A[d] = 10; prices.B[d] = 10; }
t(C.matrixOf(prices, ['A', 'B'], days, days).dataPoints.A.B === 1, 'a missing session is not a one-day return');
t(C.matrixOf(prices, ['A', 'B'], days, []).dataPoints.A.B === 2, 'without a calendar the day-gap rule applies');
t(C.matrixOf(prices, ['A', 'B'], days, days).matrix.A.B === null, 'too few returns gives null');
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} correlation tests passed`);
process.exit(fail ? 1 : 0);
