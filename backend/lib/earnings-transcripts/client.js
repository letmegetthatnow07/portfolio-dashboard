'use strict';
/**
 * Equibles earnings-call reads. Every request goes through lib/provider.js (daily quota, Retry-After).
 * Reasons returned from here never contain a URL or a company: workflow logs are public.
 * state: OK | NOT_FOUND | DEFERRED (try again later) | DENIED (key refused)
 */
const config = require('./transcript-config.json');

/** A provider failure without its URL. 401/403 = the key; 404 = no such thing; anything else is retried later. */
function failure(result) {
  const status = Number((String(result.reason).match(/HTTP (\d{3})/) || [])[1]) || null;
  if (status === 401 || status === 403) return { state: 'DENIED', reason: `HTTP ${status}` };
  if (status === 404) return { state: 'NOT_FOUND', reason: 'HTTP 404' };
  return { state: 'DEFERRED', reason: status ? `HTTP ${status}` : String(result.reason).replace(/https?:\/\/\S+/g, '[link]') };
}

function createClient({ provider, apiKey, settings = config }) {
  if (!apiKey) throw new Error('EQUIBLES_API_KEY is not set');
  const headers = { Authorization: `Bearer ${apiKey}` };

  function get(path, params, shape) {
    const query = new URLSearchParams(params).toString();
    return provider.call('equibles', `${settings.baseUrl}${path}?${query}`, { headers, shape, timeoutMs: settings.timeoutMs });
  }

  /** Every earnings-call event of one company, including calls the provider could not capture. */
  async function listEvents(symbol) {
    const events = [];
    const limit = settings.eventsPageSize;
    for (let page = 0; page < settings.maxEventPages; page++) {
      const r = await get(`/stocks/${encodeURIComponent(symbol)}/investor-events`,
        { eventType: 'EarningsCall', includeUncaptured: 'true', limit, offset: events.length },
        d => Array.isArray(d?.data) && (!d.data.length || typeof d.meta?.hasMore === 'boolean'));
      if (r.state !== 'OK') return failure(r);
      events.push(...r.data.data);
      if (!r.data.data.length || !r.data.meta.hasMore) return { state: 'OK', events, listingNotice: r.data.listingNotice || null };
    }
    return { state: 'OK', events, listingNotice: null };        // newest first: the recent quarters are already in
  }

  /** All turns of one call. guard says why paging could not be completed; completeness.js judges it. */
  async function transcript(symbol, fiscalYear, fiscalQuarter) {
    const turns = [], heads = [];
    let guard = null;
    for (let page = 0; ; page++) {
      if (page >= settings.maxTranscriptPages) { guard = 'page_limit'; break; }
      const r = await get(`/stocks/${encodeURIComponent(symbol)}/earnings-calls/${fiscalYear}/${fiscalQuarter}/speakers`,
        { limit: settings.turnsPageSize, offset: turns.length },
        d => Array.isArray(d?.data) && typeof d.hasMore === 'boolean' && Number.isInteger(d.totalTurnCount));
      if (r.state !== 'OK') return failure(r);
      const { data, ...head } = r.data;
      heads.push(head);
      turns.push(...data);
      if (!head.hasMore) break;
      if (!data.length) { guard = 'no_progress'; break; }
    }
    return { state: 'OK', turns, heads, guard };
  }

  return { listEvents, transcript };
}

module.exports = { createClient, failure };
