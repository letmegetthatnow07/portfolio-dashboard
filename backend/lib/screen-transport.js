'use strict';
/**
 * The screener's one way out to Finnhub, Polygon, FMP and FRED, through quota-http.js.
 * - Calls are spaced to the cap in params.json (a per-minute cap of 30 means one call every 2 seconds).
 * - With switches.providerQuota on, each call is also reserved in the shared counter; a refused call comes back
 *   as "not ok", so the data is treated as missing. It is never invented.
 * Only the screener loads this: dashboard requests must not wait on pacing.
 */
const { wrap } = require('./quota-http');
const { PARAMS } = require('./shared/params');

const HOSTS = { 'finnhub.io': 'finnhub', 'api.polygon.io': 'polygon', 'financialmodelingprep.com': 'fmp', 'api.stlouisfed.org': 'fred' };

/** Minimum milliseconds between two calls. Daily caps are counted, not spaced. */
function gapMs(provider) {
  const p = PARAMS.providers[provider];
  return Math.max(p.minGapMs, p.windowSeconds <= 60 ? Math.ceil((1000 * p.windowSeconds) / p.cap) : 0);
}

function createTransport({ fetchImpl, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), enabled, reserve } = {}) {
  const doFetch = (url, init) => (fetchImpl || globalThis.fetch)(url, init);
  const client = wrap({ get: async (url, config) => ({ raw: await doFetch(url, config.init) }) },
    { ...(enabled ? { enabled } : {}), ...(reserve ? { reserve } : {}), fetchImpl: doFetch, now, sleep });
  const next = {}, used = {}, refused = {};

  async function request(url, init = {}) {
    const name = HOSTS[new URL(url).hostname];
    if (!name) return doFetch(url, init);
    const at = Math.max(now(), next[name] ?? 0);
    next[name] = at + gapMs(name);                      // claimed before waiting, so parallel calls queue up
    if (at > now()) await sleep(at - now());
    used[name] = (used[name] || 0) + 1;
    try {
      const r = await client.get(url, { init, timeout: 12000 });
      return r.raw || { ok: true, status: 200, json: async () => r.data };
    } catch (e) {
      if (!/^(finnhub|polygon|fmp|fred) (STALE|FAILED):/.test(e.message)) throw e;
      refused[name] = (refused[name] || 0) + 1;
      return { ok: false, status: Number(/HTTP (\d{3})/.exec(e.message)?.[1]) || 429, json: async () => null };
    }
  }
  const usage = () => Object.keys(used).sort().map(p => ({ provider: p, calls: used[p], notAnswered: refused[p] || 0 }));
  return { request, usage };
}

module.exports = { createTransport, gapMs };
