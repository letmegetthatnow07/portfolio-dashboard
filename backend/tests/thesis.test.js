'use strict';
const { evaluateThesis } = require('../lib/thesis');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const AS = '2026-12-27';
const ends = ['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31', '2025-09-30', '2025-06-30', '2025-03-31', '2024-12-31', '2024-09-30', '2024-06-30'];
const q = (concept, values, unit = 'USD') => values.map((value, i) => ({ concept, value, unit, state: 'OK', period_end: ends[i], public_at: `${ends[i]}T00:00:00Z` }));
const flat = v => Array(10).fill(v);
const healthy = over => {
  const d = { revenue: flat(100), gross: flat(60), ocf: flat(20), capex: flat(5), op: flat(30), int: flat(1), ...over };
  return [...q('q:revenue', d.revenue), ...q('q:grossProfit', d.gross), ...q('q:ocf', d.ocf), ...q('q:capex', d.capex),
    ...q('q:operatingIncome', d.op), ...q('q:interestExpense', d.int),
    { concept: 'b:sharesOutstanding', value: d.sharesNow || 101, unit: 'shares', state: 'OK', period_end: ends[0], public_at: ends[0] },
    { concept: 'b:sharesOutstanding', value: 100, unit: 'shares', state: 'OK', period_end: ends[4], public_at: ends[4] }];
};
const screen = { qualityGate: { state: 'PASS' }, thesis: { brokenReasons: [] } };
const get = (over, s = screen) => evaluateThesis(healthy(over), s, AS);
const of = (r, id) => r.rules.find(x => x.id === id).state;

t(get({}).state === 'INTACT', 'healthy', get({}));
let r = get({ gross: [50, 50, ...Array(8).fill(60)] });
t(of(r, 'gross_margin') === 'BROKEN' && r.state === 'BROKEN', 'margin down 10 points for two quarters', r);
t(of(get({ gross: [50, ...Array(9).fill(60)] }), 'gross_margin') === 'WATCH', 'one quarter: watch');
t(of(get({ gross: [56, 56, ...Array(8).fill(60)] }), 'gross_margin') === 'INTACT', 'under five points: intact');
t(of(get({ ocf: [1, 1, 1, 1, 20, 20, 20, 20, 20, 20] }), 'free_cash_turned_negative') === 'BROKEN', 'free cash turned negative');
t(of(get({ sharesNow: 106 }), 'share_count') === 'BROKEN' && of(get({ sharesNow: 400 }), 'share_count') === 'UNVERIFIED', 'dilution, but not a split');
t(of(get({ int: flat(20) }), 'interest_cover') === 'BROKEN', 'interest cover below 3');
r = evaluateThesis([], screen, AS);
t(r.state === 'UNVERIFIED' && !r.rules.some(x => x.id !== 'quality_gate' && x.id !== 'screen_breaks' && x.state === 'INTACT'), 'no facts is never intact', r);
t(get({}, { qualityGate: { state: 'PASS' }, thesis: { brokenReasons: ['SECTOR_BROKEN'] } }).state === 'BROKEN', 'screen break carries through');
t(evaluateThesis(healthy({}), screen, '2024-07-01').rules[0].state === 'INSUFFICIENT_HISTORY', 'facts published later are invisible');
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} thesis tests passed`);
process.exit(fail ? 1 : 0);
