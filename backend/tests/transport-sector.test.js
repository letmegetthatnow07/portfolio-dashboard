'use strict';
/** Screener calls are paced and counted within the cap; the sector test needs four comparable companies. */
const { createTransport, gapMs } = require('../lib/screen-transport');
const mb = require('../lib/multibagger');
const { PARAMS } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const F = 'https://finnhub.io/api/v1/x?token=abc';
const ok = async () => ({ ok: true, status: 200, json: async () => ({ a: 1 }), headers: { get: () => null } });
(async () => {
  let clock = 0; const times = [];
  const fake = { now: () => clock, sleep: async ms => { clock += ms; } };
  const off = createTransport({ ...fake, enabled: () => false, fetchImpl: async () => { times.push(clock); return ok(); } });
  for (let i = 0; i < 31; i++) await off.request(F);
  t(gapMs('finnhub') === 1000 * PARAMS.providers.finnhub.windowSeconds / PARAMS.providers.finnhub.cap, 'gap comes from params.json');
  t(times.filter(x => x < 60000).length <= PARAMS.providers.finnhub.cap, 'never more than the cap in a minute', times.length);
  t(off.usage()[0].calls === 31, 'calls are counted', off.usage());

  // switch on: two jobs share one counter and cannot exceed it together
  const counts = {};
  const reserve = async ({ provider, windowStart, n, cap }) => { const k = provider + windowStart; if ((counts[k] || 0) + n > cap) return false; counts[k] = (counts[k] || 0) + n; return true; };
  let made = 0;
  const job = () => createTransport({ ...fake, enabled: () => true, reserve, fetchImpl: async () => { made++; return ok(); } });
  const fmp = 'https://financialmodelingprep.com/stable/profile?apikey=secret';
  const [a, b] = [job(), job()];
  const results = [];
  for (let i = 0; i < PARAMS.providers.fmp.cap; i++) results.push(await a.request(fmp), await b.request(fmp));
  t(made === PARAMS.providers.fmp.cap, 'two jobs together stop at the daily cap', made);
  const last = results.at(-1);
  t(last.ok === false && (await last.json()) === null && b.usage()[0].notAnswered > 0, 'a refused call gives no data', last.status);
  t((await job().request('https://finnhub.io/api/v1/y')).ok === true && (await job().request('https://example.com/z')).ok === true, 'other providers and hosts unaffected');
  const gone = createTransport({ ...fake, enabled: () => true, reserve, fetchImpl: async () => ({ ok: false, status: 404, headers: { get: () => null }, json: async () => null }) });
  t((await gone.request(F)).status === 404, 'a real error keeps its status');

  // sector fundamentals
  const peer = (rev, eps, fwd) => ({ revenueGrowthQuarterlyYoy: rev, epsGrowthTTMYoy: eps, ...(fwd ? { peTTM: 22, forwardPE: 20 } : {}) });
  const n = (k, ...a) => Array.from({ length: k }, () => peer(...a));
  t(mb.assessSectorFundamentals(n(3, 10, 10, true)).label === 'UNKNOWN' && mb.assessSectorFundamentals(n(4, 10, 10, true)).label !== 'UNKNOWN', 'three is unknown, four is judged');
  t(mb.assessSectorFundamentals(n(4, 10, -5, false)).rawBroken === false, 'missing forward earnings cannot create a break');
  t(mb.assessSectorFundamentals(n(4, -10, null, false), [], { cyclical: true }).rawBroken === false, 'missing earnings cannot break a cyclical group');
  t(mb.assessSectorFundamentals([...n(3, 10, -5, true), peer(10, null, true)]).medEpsYoY === null, 'earnings median needs four too');
  t(mb.assessSectorFundamentals(n(4, -10, -5, true)).rawBroken === true, 'a real decline still counts');
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} transport-sector tests passed`);
  process.exit(fail ? 1 : 0);
})();
