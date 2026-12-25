'use strict';
/**
 * ONE SEC client: real contact in the User-Agent, one ticker->CIK map per process (plus a 24h Redis copy),
 * and a throttle well inside the SEC fair-access limit (10 requests/second).
 */
const axios = require('axios');

const { PARAMS } = require('./params');
const MIN_GAP_MS = PARAMS.providers.sec.minGapMs;   // one SEC pace for the whole repo
let _last = 0, _map = null, _loading = null, _warned = false;

function userAgent() {
  const c = process.env.SEC_CONTACT_EMAIL;
  const real = c && /@/.test(c) && !/example\.com|\.local$/i.test(c);
  if (!real && !_warned) { _warned = true; console.warn('⚠ SEC_CONTACT_EMAIL is not set to a real address: the SEC asks for a monitored contact in the User-Agent.'); }
  return `AlphaCompounder/1.0 (${real ? c : 'contact-not-configured'})`;
}

async function throttle() {
  const wait = _last + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  _last = Date.now();
}

const passing = e => !e.response ? /timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(`${e.code} ${e.message}`) : e.response.status === 429 || e.response.status >= 500;

async function secGet(url, opts = {}, { get = axios.get, retries = PARAMS.providers.sec.retries, waitMs = 2000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    await throttle();
    try {
      return await get(url, { timeout: 12000, ...opts, headers: { 'User-Agent': userAgent(), ...(opts.headers || {}) } });
    } catch (e) {
      if (attempt >= retries || !passing(e)) throw e;            // a 404 or 403 is an answer, not a hiccup
      await new Promise(r => setTimeout(r, waitMs * (attempt + 1)));
    }
  }
}

/** symbol -> 10-digit CIK. Downloads the SEC file at most once per process. */
async function loadMap({ fetcher = url => secGet(url).then(r => r.data), redis = null, force = false } = {}) {
  if (_map && !force) return _map;
  if (_loading && !force) return _loading;
  _loading = (async () => {
    if (redis) {
      try { const c = await redis.get('sec_ticker_map_v1'); if (c) { _map = JSON.parse(c); return _map; } } catch (_) { /* cache miss */ }
    }
    const data = await fetcher('https://www.sec.gov/files/company_tickers.json');
    const m = {};
    for (const e of Object.values(data || {})) if (e && e.ticker) m[String(e.ticker).toUpperCase()] = String(e.cik_str).padStart(10, '0');
    _map = m;
    if (redis) { try { await redis.set('sec_ticker_map_v1', JSON.stringify(m), { EX: 86400 }); } catch (_) { /* optional */ } }
    return _map;
  })();
  try { return await _loading; } finally { _loading = null; }
}
async function getCik(symbol, opts) { const m = await loadMap(opts); return m[String(symbol).toUpperCase()] || null; }
const _reset = () => { _map = null; _loading = null; _last = 0; };

module.exports = { secGet, getCik, loadMap, userAgent, _reset };
