'use strict';
/** Stage 1: no AI output moves a multibagger verdict, and missing price data is never "not stretched". */
const fs = require('fs'), path = require('path');
const FIXED = Date.now(); Date.now = () => FIXED;          // one clock, so two runs can be compared exactly
const RealDate = Date; global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [FIXED])); } static now() { return FIXED; } };
const { S, mb, metric, fys, SEC_OK, quality } = require('./helpers');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

// 1. code gate
for (const f of ['lib/multibagger.js', 'lib/earnings-context.js', 'lib/quant-engine.js', 'scripts/daily-update.js']) {
  const code = fs.readFileSync(path.join(__dirname, '..', f), 'utf8').split('\n').filter(l => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  t(!/gemini|thesis_status|management_confidence/i.test(code), `${f} reads no AI field`);
}

const daily = fs.readFileSync(path.join(__dirname, '../scripts/daily-update.js'), 'utf8');
t(!/1_000_000, sold|rawBought: Infinity/.test(daily), 'no ratio turned into insider dollars');

// 2. perturbation: extreme AI values change nothing
const strip = r => JSON.stringify(r, (k, v) => (k === 'asOf' || k === 'daysSince' ? undefined : v));
const run = (filing, earnings) => mb.screen({ symbol: 'T', metric: metric(), profile: { name: 'T', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates: mb.parseEstimates(fys()), stock: quality(), sectorHealth: SEC_OK, held: true, source: 'portfolio', filing, earnings });
const base = strip(run(null, null));
for (const status of ['weakening', 'strengthening', null])
  for (const c of [1, 5, null]) {
    const g = { gemini: { thesis_status: status, management_confidence: c, guidance_direction: 'lowered', revenue_beat: false, eps_beat: false }, date: '2026-12-01' };
    t(strip(run(g, g)) === base, `AI ${status}/${c} changes nothing`);
  }

// 3. price data
const noPrice = S({ held: false, source: 'watchlist', q: null });
t(noPrice.timing === 'UNVERIFIED' && noPrice.action !== 'CANDIDATE_READY', 'no price trend: never ready', [noPrice.timing, noPrice.action]);
t(S({ q: { sma200: null } }).action !== 'HOLD_AND_ADD', 'holding without a 200-day average: no add');
t(S({ m: { '52WeekPriceReturnDaily': null } }).timing === 'UNVERIFIED', 'no 52-week return: unverified');
const bars = n => Array.from({ length: n }, (_, i) => ({ c: 100, t: i * 86400000 }));
const withBars = n => mb.screen({ symbol: 'T', metric: metric(), profile: { name: 'T', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates: mb.parseEstimates(fys()), stock: null, sectorHealth: SEC_OK, held: false, priceBars: bars(n) });
t(withBars(199).timing === 'UNVERIFIED' && withBars(200).timing === 'OK', '200 sessions needed, not 199');

// 4. currency
const twd = S({ profile: { currency: 'TWD' } });
t(twd.action !== 'HOLD_AND_ADD' && twd.flags.some(f => f.code === 'CURRENCY_UNVERIFIED'), 'non-dollar reporter: no add', twd.action);
t(S({ profile: { currency: 'USD' } }).action === 'HOLD_AND_ADD', 'dollar reporter unaffected');

// currency: a dollar price is never divided by local-currency earnings
const usd = S({ profile: { currency: 'USD' } }), local = S({ profile: { currency: 'TWD' } });
t(usd.growth.epsFwdImplied > 0 && local.growth.epsFwdImplied === null, 'no forward P/E across currencies', [usd.growth.epsFwdImplied, local.growth.epsFwdImplied]);
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} no-ai tests passed`);
process.exit(fail ? 1 : 0);
