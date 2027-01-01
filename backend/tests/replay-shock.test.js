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
const calm = S();
// both states are passed in, so turning the real switch on cannot break this test
const off = mb.screen({ symbol: 'T', metric: metric(), profile: { name: 'T', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates, stock: quality(q), sectorHealth: SEC_OK, held: true, source: 'portfolio', switches: { shockRules: false } });
t(off.action === 'HOLD_AND_ADD' && !off.flags.some(f => f.code === 'SHOCK'), 'switch off: nothing changes', off.action);
const on = mb.screen({ symbol: 'T', metric: metric(), profile: { name: 'T', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates, stock: quality(q), sectorHealth: SEC_OK, held: true, source: 'portfolio', switches: { shockRules: true } });
t(on.action === 'HOLD_DONT_ADD' && on.status === calm.status && on.flags.some(f => f.code === 'SHOCK'), 'switch on: no adding, same verdict', [on.action, on.status]);
// plan acceptance: a 30% one-day drop on a stable business leaves the verdict unchanged while the shock is open
const bars = [...Array.from({ length: 19 }, () => ({ c: 100 })), { c: 70 }];
const before = metric(), after = { ...before, peTTM: before.peTTM * 0.7, psTTM: before.psTTM * 0.7 };
const view = (m, price, open, extra = {}) => mb.screen({ symbol: 'T', metric: m, profile: { name: 'T', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates, stock: quality({ current_price: price, ...(open ? q : {}) }), sectorHealth: SEC_OK, held: true, source: 'portfolio', switches: { shockRules: true }, ...extra });
const calmView = view(before, 100, false), dropped = view(after, 70, true, { priceBars: bars });
t(dropped.score === calmView.score && dropped.verdict === calmView.verdict && dropped.action === 'HOLD_DONT_ADD', 'price drop: same score and verdict, no adding', [calmView.score, dropped.score]);
t(!view(after, 70, true, { priceBars: bars.slice(-5) }).flags.some(f => /median/.test(f.message || f.text || '')), 'under 20 sessions: no median claimed');

// market-wide shock reaches watchlist names and the dashboard's own checks, through the sector data
const marketSec = { ...SEC_OK, _marketShock: { active: true, type: 'MARKET', startDate: AT.slice(0, 10), asOf: new Date().toISOString() } };
const watch = (switches, sectorHealth, extra = {}) => mb.screen({ symbol: 'W', metric: metric(), profile: { name: 'W', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates, sectorHealth, held: false, source: 'watchlist', priceBars: Array.from({ length: 253 }, () => ({ c: 100 })), switches, ...extra });
const open = watch({ shockRules: true }, marketSec);
t(open.action !== 'CANDIDATE_READY' && open.flags.some(f => f.code === 'SHOCK'), 'no new buying signal escapes a market shock', open.action);
t(watch({ shockRules: true }, SEC_OK).flags.every(f => f.code !== 'SHOCK') && watch({ shockRules: false }, marketSec).flags.every(f => f.code !== 'SHOCK'), 'no shock, or switch off: no effect');
// market value uses the same median price as the ratios
const cap = (bars, on) => view({ ...after, marketCapitalization: 70000 }, 70, on, { priceBars: bars }).valuation.impliedCapM;
const usual = view({ ...before, marketCapitalization: 100000 }, 100, false).valuation.impliedCapM;
t(Math.abs(cap(bars, true) / usual - 1) < 0.01, 'implied market value unchanged by the one-day drop', [usual, cap(bars, true)]);

console.log(fail ? `FAILED ${fail}` : `OK: ${pass} replay-shock tests passed`);
process.exit(fail ? 1 : 0);
