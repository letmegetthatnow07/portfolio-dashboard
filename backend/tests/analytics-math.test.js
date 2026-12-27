'use strict';
/** Hand-calculated fixtures for the portfolio maths. */
const S = require('../lib/analytics/stats');
const { addMonths, dailyReturns, splitFactor } = require('../lib/analytics/series');
const R = require('../lib/analytics/risk');
const P = require('../lib/analytics/performance');
const CFG = require('../lib/analytics/config.json');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const near = (a, b, e = 1e-6) => a !== null && Math.abs(a - b) < e;

// 1,000 in, 1,210 back after 730 days = 10% a year
t(near(S.xirr([{ date: '2024-01-01', amount: -1000 }, { date: '2025-12-31', amount: 1210 }]), 0.10), 'XIRR 10%');
t(S.xirr([{ date: '2024-01-01', amount: -1000 }, { date: '2025-01-01', amount: -5 }]) === null, 'XIRR without money back is unknown');
const bench = [0.01, -0.02, 0.03, -0.01];
t(near(S.beta(bench.map(x => 1.5 * x), bench), 1.5), 'beta 1.5');
t(near(S.maxDrawdown([0.1, -0.2, 0.05]), -0.2) && near(S.totalReturn([0.1, -0.1]), -0.01), 'drawdown and total return');
t(S.cagr(0.2, 100, 365) === null && near(S.cagr(0.21, 730, 365), 0.1), 'CAGR only for a year or more');
t(S.sharpe([0.01, 0.02], [0, null], 252) === null, 'a missing risk-free rate makes Sharpe unknown');
const loss = S.historicalLoss(Array.from({ length: 40 }, (_, i) => (i - 20) / 100), 0.95);
t(loss.days === 2 && near(loss.threshold, 0.19) && near(loss.average, 0.195), 'worst 5% of 40 days is 2 days', loss);
const rc = S.riskContribution([0.5, 0.5], [bench, bench.map(x => 3 * x)]);
t(near(rc[0], 0.25) && near(rc[1], 0.75), 'risk shares follow volatility and add to 1', rc);
t(addMonths('2026-08-31', 6) === '2027-02-28', 'month end stays inside the month');
t(splitFactor([{ date: '2026-07-02', ratio: 4 }], '2026-07-01') === 4 && splitFactor([{ date: '2026-07-02', ratio: 4 }], '2026-07-02') === 1, 'split factor');
const cal = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'];
const r = dailyReturns([{ date: '2026-01-05', close: 100 }, { date: '2026-01-06', close: 99 }, { date: '2026-01-08', close: 120 }], [{ date: '2026-01-06', amount: 2 }], cal);
t(r.size === 1 && near(r.get('2026-01-06'), 0.01), 'dividend counted, a gap is not a one-day return', [...r]);

// value 100, then 50 more put in while the price is flat, then +10%: time-weighted return is 10%, not 65%
const series = [{ date: 'a', value: 100 }, { date: 'b', value: 150 }, { date: 'c', value: 165 }];
t(near(S.totalReturn(P.timeWeighted(series, new Map([['b', 50]])).map(x => x.r)), 0.10), 'deposits are not returns');
const same = P.sameMoney(series.map((p, i) => ({ ...p, date: ['2026-01-05', '2026-01-06', '2026-01-07'][i] })), new Map([['2026-01-06', 50]]),
  new Map([['2026-01-05', 1], ['2026-01-06', 2], ['2026-01-07', 2]]));
t(near(same[2].value, 250), 'benchmark gets the same money on the same days', same);
t(P.inRupees(series, new Map(), () => null) === null, 'no exchange rate: no rupee figure');

const pos = [{ symbol: 'A', value: 60 }, { symbol: 'B', value: 40 }];
const c = R.concentration({ positions: pos, industryOf: s => (s === 'A' ? 'SEMIS' : null), funds: { B: { asOf: '2026-09-30', rows: [{ holding_symbol: 'A', name: 'x', weight: 0.5 }] } } });
t(near(c.hhi, 0.52) && near(c.lookThrough.find(x => x.name === 'A').weight, 0.8) && near(c.unseenWeight, 0.2), 'look-through adds direct and fund exposure', c);
const st = R.stress({ positions: pos, industryOf: s => (s === 'A' ? 'SEMIS' : 'PHARMA'), betaOf: () => 1.5, scenarios: CFG.stress });
const by = id => st.find(x => x.id === id);
t(near(by('ai_multiples').low, -0.24) && near(by('ai_multiples').high, -0.18), 'multiple shock on 60% of the value', by('ai_multiples'));
t(near(by('compound').low, 0.76 * 1.1 - 1) && near(by('market_down').low, -0.3), 'compound and beta scenarios');
t(by('real_yields').state === 'NOT_MODELLED' && by('real_yields').low === undefined, 'no measured link: no number');
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} analytics maths tests passed`);
process.exit(fail ? 1 : 0);
