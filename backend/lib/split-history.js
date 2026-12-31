'use strict';
/**
 * Stock splits between two dates, one implementation for the daily engine and the screener.
 * Says why it has no answer, retries refusals and caches only trusted answers.
 * The request address holds the key, so it is never returned or logged.
 */
const { PARAMS } = require('./shared/params');

const DAY = 86400000;
const KIND = 'split_history';
const wait = ms => new Promise(r => setTimeout(r, ms));

/** One trusted answer or the reason there is none. request(url) -> { ok, status, headers?, json() } */
async function fetchSplits({ symbol, from, to, key, request, sleep = wait }) {
  const url = `https://api.polygon.io/v3/reference/splits?ticker=${symbol}&execution_date.gt=${from}&execution_date.lte=${to}&apiKey=${key}`;
  const S = PARAMS.layer1.SPLIT_HISTORY;
  for (let attempt = 0; ; attempt++) {
    let res = null;
    try { res = await request(url); } catch (_) { res = null; }
    if (res?.ok) {
      let body = null;
      try { body = await res.json(); } catch (_) { body = null; }
      const list = body?.results ?? (body?.status === 'OK' ? [] : null);
      if (!Array.isArray(list) || body.next_url) return { state: 'POLYGON_INCOMPLETE', splits: null };
      return { state: list.length ? 'OK' : 'NO_SPLITS', splits: list };
    }
    const limited = res?.status === 429;
    const transient = limited || !res || res.status >= 500;
    if (!transient || attempt >= S.retries) return { state: limited ? 'POLYGON_RATE_LIMITED' : 'POLYGON_FAILED', splits: null };
    const after = Number(res?.headers?.['retry-after']) || PARAMS.providers.polygon.windowSeconds;
    await sleep(after * 1000 * (attempt + 1));
  }
}

/** The same window is asked once: a stored answer is used until it is cacheDays old or the filed dates move. */
async function splitHistory({ store, symbol, from, to, now = Date.now(), ...rest }) {
  if (!rest.key) return { state: 'POLYGON_FAILED', splits: null };
  const saved = await store.query('analytics_snapshots', { eq: { kind: KIND, symbol } });
  const hit = (saved.data || []).map(r => r.payload).find(p => p.from === from && p.to === to && now - p.at < PARAMS.layer1.SPLIT_HISTORY.cacheDays * DAY);
  if (hit) return { state: hit.splits.length ? 'OK' : 'NO_SPLITS', splits: hit.splits, cached: true };
  const out = await fetchSplits({ symbol, from, to, ...rest });
  if (out.splits) await store.saveSnapshot({ kind: KIND, symbol, as_of: new Date(now).toISOString(), payload: { from, to, at: now, splits: out.splits } });
  return out;
}

/** Why a share change is or is not known. figures = sec-figures output; history = splitHistory output. */
function shareStatus(figures, history, netPct) {
  if (!figures?.shares) return { missing: 'SEC_MISSING', stale: 'SEC_STALE', conflict: 'SEC_CONFLICT' }[figures?.sharesReason] || 'SEC_MISSING';
  if (!history?.splits) return history?.state || 'POLYGON_FAILED';
  if (netPct == null) return 'SPLIT_ADJUSTMENT_UNTRUSTED';
  return history.state;
}

module.exports = { fetchSplits, splitHistory, shareStatus };
