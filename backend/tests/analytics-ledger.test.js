'use strict';
const L = require('../lib/analytics/ledger');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const opening = { date: '2026-01-02', positions: [{ symbol: 'A', quantity: 10, price: 100 }] };
const row = (id, type, o) => ({ id, type, symbol: 'A', trade_date: '2026-02-02', currency: 'USD', ...o });
const build = (transactions, extra = {}) => L.build({ opening, transactions, upTo: '2028-12-31', matchDays: 60, ...extra });

// bought 5 at 120 (fee 1), then a 4-for-1 split: 60 shares today, money paid stays 601
const split = { A: [{ date: '2026-03-02', ratio: 4 }] };
const a = build([row(1, 'BUY', { quantity: 5, price: 120, fees: 1 }), row(2, 'SPLIT', { quantity: 4 })], { splits: split });
t(a.held.get('A') === 60 && a.flows.length === 1 && a.flows[0].amount === 601, 'splits come from the provider, once', a.flows);
t(L.reconcile(a.held, new Map([['A', 60]]), 1e-6).length === 0 && L.reconcile(a.held, new Map([['A', 15]]), 1e-6)[0] === 'A', 'mismatch is reported');

const fixed = build([row(1, 'BUY', { quantity: 5, price: 120 }), row(2, 'BUY', { quantity: 3, price: 120, corrects_id: 1 })]);
t(fixed.held.get('A') === 13, 'a correction replaces the row it corrects');
const over = build([row(1, 'SELL', { quantity: 11, price: 100 })]);
t(over.problems.length === 1 && over.held.get('A') === 10, 'selling more than held is refused, not clipped');
t(build([row(1, 'BUY', { quantity: 1 })]).problems.length === 1 && build([row(1, 'BUY', { quantity: 1, price: 5, currency: 'INR' })]).problems.length === 1, 'missing price or other currency is a problem');

// dividend 1.00 a share on 10 shares: paid out once, whether or not you also recorded it
const div = { A: [{ date: '2026-02-10', amount: 1 }] };
t(build([], { dividends: div }).flows[0].amount === -10, 'provider dividend used');
const rec = build([row(3, 'DIVIDEND', { trade_date: '2026-03-01', amount: 9 })], { dividends: div });
t(rec.flows.length === 1 && rec.flows[0].amount === -9, 'recorded dividend replaces the provider one', rec.flows);

const tax = L.taxTiming(build([row(1, 'BUY', { quantity: 2, price: 1 })]).lots, '2028-02-02', 24);
t(tax[0].state === 'UNKNOWN_DATE' && tax[1].longTermOn === '2028-02-03' && tax[1].daysLeft === 1, 'long-term needs MORE than 24 months', tax);
const sold = build([row(1, 'BUY', { quantity: 2, price: 1, lot_id: 'x' }), row(2, 'SELL', { trade_date: '2026-02-03', quantity: 2, price: 1, lot_id: 'x' })]);
t(sold.lots.get('A').length === 1 && sold.lots.get('A')[0].quantity === 10, 'the named lot is sold first');
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} ledger tests passed`);
process.exit(fail ? 1 : 0);
