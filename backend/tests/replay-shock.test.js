'use strict';
/** Same inputs and clock give the same verdict; an open shock blocks buying only when its switch is on. */
const { S, mb, metric, fys, SEC_OK, quality } = require('./helpers');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const estimates = mb.parseEstimates(fys());                  // stored inputs, read once
const run = asOf => mb.screen({ asOf, symbol: 'T', metric: metric(), profile: { name: 'T', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates, stock: quality(), sectorHealth: SEC_OK, held: true, source: 'portfolio' });

const AT = '2026-12-26T00:00:00.000Z', real = Date.now;
const first = JSON.stringify(run(AT));
Date.now = () => real() + 40 * 86400000;                        // replay weeks later
const later = JSON.stringify(run(AT));
Date.now = real;
t(first === later, 'replay with the same clock is identical');
t(run(AT).history.at(-1).asOf === AT, 'the clock is stored with the result');

const q = { shock: { active: true, type: 'STOCK', startDate: '2026-12-22' } };
const off = S({ q }), calm = S();
t(off.action === 'HOLD_AND_ADD' && !off.flags.some(f => f.code === 'SHOCK'), 'switch off (the default): nothing changes', off.action);
const on = mb.screen({ symbol: 'T', metric: metric(), profile: { name: 'T', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates, stock: quality(q), sectorHealth: SEC_OK, held: true, source: 'portfolio', switches: { shockRules: true } });
t(on.action === 'HOLD_DONT_ADD' && on.status === calm.status && on.flags.some(f => f.code === 'SHOCK'), 'switch on: no adding, same verdict', [on.action, on.status]);
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} replay-shock tests passed`);
process.exit(fail ? 1 : 0);
