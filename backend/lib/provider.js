'use strict';
/**
 * The single path for outside calls: reserve quota, honour Retry-After, redact keys, check response shape.
 * Fails closed: if a call cannot be reserved it is not made and the data is STALE.
 * reserve: async ({ provider, windowStart, n, cap }) => boolean. In production this calls the SQL function
 * reserve_calls() (Stage 0 migration). Nothing imports this file yet.
 */
const { PARAMS } = require('./shared/params');

const SECRET_QUERY = /([?&](?:apikey|api_key|apiKey|token|key|access_token)=)[^&\s"']+/gi;
function redact(text, env = process.env) {
  let s = String(text).replace(SECRET_QUERY, '$1***').replace(/(redis|rediss|postgres|postgresql):\/\/[^@\s]*@/gi, '$1://***@')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/g, '$1***');
  for (const [k, v] of Object.entries(env)) if (/KEY|SECRET|TOKEN|PASSPHRASE|_URL$/.test(k) && v && v.length >= 8) s = s.split(v).join('***');
  return s;
}

const windowStart = (nowMs, seconds) => new Date(Math.floor(nowMs / (seconds * 1000)) * seconds * 1000).toISOString();

/** Retry-After as milliseconds: seconds or an HTTP date. null when absent or unreadable. */
function retryAfterMs(header, nowMs) {
  if (header == null || header === '') return null;
  if (/^\d+$/.test(String(header).trim())) return Number(header) * 1000;
  const d = Date.parse(header);
  return Number.isFinite(d) ? Math.max(0, d - nowMs) : null;
}

function createProvider({ reserve, fetchImpl = globalThis.fetch, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), maxAttempts = 3, maxWaitMs = 60000 }) {
  const last = {};
  async function call(provider, url, { headers, shape, timeoutMs = 12000 } = {}) {
    const limit = PARAMS.providers[provider];
    if (!limit) throw new Error(`Unknown provider "${provider}"`);
    const stale = reason => ({ state: 'STALE', data: null, reason: redact(reason) });
    const failed = reason => ({ state: 'FAILED', data: null, reason: redact(reason) });
    let lastError = 'no attempt';
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const gap = (last[provider] ?? -Infinity) + limit.minGapMs - now();
      if (gap > 0) await sleep(gap);
      let granted = false;
      try { granted = await reserve({ provider, windowStart: windowStart(now(), limit.windowSeconds), n: 1, cap: limit.cap }); }
      catch (e) { return stale(`quota counter unavailable: ${e.message}`); }
      if (granted !== true) {
        if (limit.windowSeconds > maxWaitMs / 1000) return stale(`${provider} cap of ${limit.cap} reached`);
        lastError = `${provider} window full`;
        if (attempt < maxAttempts) await sleep(limit.windowSeconds * 1000);
        continue;
      }
      last[provider] = now();
      try {
        const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
        if (res.status === 429 || res.status >= 500) {
          lastError = `HTTP ${res.status}`;
          const wait = retryAfterMs(res.headers?.get?.('retry-after'), now()) ?? attempt * 2000;
          if (wait > maxWaitMs) return stale(`${lastError}, Retry-After ${Math.round(wait / 1000)}s`);
          if (attempt < maxAttempts) await sleep(wait);
          continue;
        }
        if (!res.ok) return failed(`HTTP ${res.status} ${url}`);
        const data = await res.json();
        if (shape && !shape(data)) return failed(`unexpected response shape from ${provider}`);
        return { state: 'OK', data, reason: null };
      } catch (e) {
        lastError = e.message;
        if (attempt < maxAttempts) await sleep(attempt * 2000);
      }
    }
    return stale(lastError);
  }
  return { call };
}

module.exports = { createProvider, redact, retryAfterMs, windowStart };
