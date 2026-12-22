'use strict';
const { createProvider, redact, retryAfterMs } = require('../lib/provider');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };
const res = (status, body = {}, headers = {}) => ({ status, ok: status < 300, headers: { get: k => headers[k] ?? null }, json: async () => body });
const make = (responses, reserve = async () => true) => {
  let clock = 0, calls = 0; const waits = [];
  const p = createProvider({ reserve, now: () => clock, sleep: async ms => { waits.push(ms); clock += ms; }, fetchImpl: async () => responses[Math.min(calls++, responses.length - 1)] });
  return { p, waits, calls: () => calls };
};
(async () => {
  let h = make([res(200, { a: 1 })], async () => false);
  let r = await h.p.call('fmp', 'https://x/?apikey=SECRET123');
  t(r.state === 'STALE' && h.calls() === 0, 'over the daily cap: no call, STALE');
  h = make([res(200)], async () => { throw new Error('db down'); });
  t((await h.p.call('fmp', 'https://x')).state === 'STALE' && h.calls() === 0, 'counter unavailable: fail closed');
  h = make([res(429, {}, { 'retry-after': '7' }), res(200, { a: 1 })]);
  r = await h.p.call('finnhub', 'https://x');
  t(r.state === 'OK' && h.waits.includes(7000), 'Retry-After is honoured');
  h = make([res(200, { wrong: 1 })]);
  t((await h.p.call('fred', 'https://x', { shape: d => Array.isArray(d.observations) })).state === 'FAILED', 'wrong response shape is FAILED');
  h = make([res(404)]);
  r = await h.p.call('fmp', 'https://x/y?apikey=SECRET123');
  t(r.state === 'FAILED' && !r.reason.includes('SECRET123'), 'keys are redacted from reasons', r.reason);
  t(redact('redis://default:pw@host:1', {}) === 'redis://***@host:1', 'connection passwords are redacted');
  t(retryAfterMs(null, 0) === null && retryAfterMs('2', 0) === 2000, 'Retry-After parsing');
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} provider tests passed`);
  process.exit(fail ? 1 : 0);
})();
