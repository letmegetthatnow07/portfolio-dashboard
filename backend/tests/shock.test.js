'use strict';
const { detectShock } = require('../lib/shock');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };
const day = i => new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const N = 300;
// quiet series: alternate +-0.5% so volatility is non-zero and flat over time
const series = (moves = {}, amp = 0.005) => { let v = 100; return Array.from({ length: N }, (_, i) => { if (i) v *= 1 + (moves[i] ?? (i % 2 ? amp : -amp)); return { date: day(i), value: v }; }); };
const flat = value => Array.from({ length: N }, (_, i) => ({ date: day(i), value }));
const run = (o, at = N - 1) => detectShock({ asOf: day(at), spy: series(), vix: flat(15), dgs10: flat(4), stock: series(), ...o });

let r = run({});
t(r.state === 'OK' && !r.active, 'quiet market: no shock', JSON.stringify(r));
r = run({ stock: series({ [N - 1]: 0.20 }) });
t(r.active && r.type === 'STOCK' && r.catalyst === 'UNEXPLAINED', '+20% day is a stock shock', JSON.stringify(r));
t(!run({ stock: series({ [N - 1]: 0.11 }) }).active, '+11% is under the 12% floor');
t(run({ stock: series({ [N - 1]: 0.20 }), reportDates: [day(N - 2)] }).catalyst === 'EARNINGS', 'report one session earlier labels it EARNINGS');
r = run({ spy: series({ [N - 1]: -0.04 }) });
t(r.active && r.type === 'MARKET' && r.triggers.includes('SPY_MOVE') && r.catalyst === 'MARKET', 'SPY -4% is a market shock', JSON.stringify(r));
const yields = flat(4); yields[N - 1] = { date: day(N - 1), value: 4.25 };
t(run({ dgs10: yields }).triggers.includes('DGS10'), '10-year yield +25bp');
r = run({ stock: series({ [N - 6]: 0.20 }) });
t(!r.active, 'calm stock and market end the window early', JSON.stringify(r));
r = run({ stock: series({ [N - 1]: 0.20 }) }, N - 2);
t(!r.active, 'no look-ahead: a later move is invisible at an earlier asOf');
r = detectShock({ asOf: day(20), stock: series(), spy: series(), vix: flat(15), dgs10: flat(4) });
t(r.state === 'INSUFFICIENT_HISTORY' && r.insufficient.includes('STOCK_MOVE') && r.insufficient.includes('SPY_VOL'), 'short history is labelled, not cleared', JSON.stringify(r));
console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} shock tests passed`);
process.exit(fail ? 1 : 0);
