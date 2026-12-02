'use strict';
/**
 * MARKET CALENDAR: one exchange-aware session service for every job.
 *   sessionDate()   the NEW YORK calendar date (not UTC), so a cron that fires late can never stamp Monday's close as Tuesday
 *   sessionStatus() { state, date, reason }  state = OPEN | CLOSED | EARLY_CLOSE | SESSION_NOT_COMPLETE | CALENDAR_UNKNOWN
 * CALENDAR_UNKNOWN is reported, never silently turned into "open". Callers decide (daily-update runs but records a PARTIAL issue).
 * FORCE_RUN=true (manual runs) is always OPEN.
 */
const axios = require('axios');
const TZ = 'America/New_York';

const sessionDate = (now = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));

function nyMinutes(now = Date.now()) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(now));
  const h = Number(p.find(x => x.type === 'hour').value) % 24, m = Number(p.find(x => x.type === 'minute').value);
  return h * 60 + m;
}

async function defaultFetchUpcoming() {
  const res = await axios.get(`https://api.polygon.io/v1/marketstatus/upcoming?apiKey=${process.env.POLYGON_API_KEY}`, { timeout: 6000 });
  return Array.isArray(res.data) ? res.data : [];
}
const safe = msg => String(msg).replace(/apiKey=[^&\s]+/gi, 'apiKey=[REDACTED]');

async function sessionStatus({ redisClient = null, now = Date.now(), date = sessionDate(now), force = process.env.FORCE_RUN === 'true', log = console.log, fetchUpcoming = defaultFetchUpcoming } = {}) {
  if (force) return { state: 'OPEN', date, reason: 'FORCE_RUN' };
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (dow === 0 || dow === 6) return { state: 'CLOSED', date, reason: 'weekend' };

  const key = `market_session_${date}`;
  let base = null, reason = null;
  if (redisClient) { try { const c = await redisClient.get(key); if (c === 'OPEN' || c === 'CLOSED' || c === 'EARLY_CLOSE') { base = c; reason = 'cached'; } } catch (_) { /* ignore */ } }
  if (!base) {
    try {
      const rows = await fetchUpcoming();
      const hit = rows.find(h => h && h.date === date && (!h.exchange || /^(NYSE|NASDAQ)$/i.test(h.exchange)) && /closed|early/i.test(String(h.status)));
      base = !hit ? 'OPEN' : /early/i.test(String(hit.status)) ? 'EARLY_CLOSE' : 'CLOSED';
      reason = hit ? (hit.name || 'holiday list') : 'not on holiday list';
      if (redisClient) { try { await redisClient.set(key, base, { EX: 86400 }); } catch (_) { /* optional */ } }
      log(`  [Market] ${date}: ${base} (${reason})`);
    } catch (e) {
      log(`  [Market] holiday lookup failed (${safe(e.message)}): calendar unknown`);
      return { state: 'CALENDAR_UNKNOWN', date, reason: safe(e.message) };
    }
  }
  if (base === 'CLOSED') return { state: 'CLOSED', date, reason };
  const closeMin = (base === 'EARLY_CLOSE' ? 13 * 60 : 16 * 60) + 5;
  if (date === sessionDate(now) && nyMinutes(now) < closeMin) return { state: 'SESSION_NOT_COMPLETE', date, reason: `${base}; close data not final yet` };
  return { state: base, date, reason };
}

/** Legacy boolean for older callers: only a confirmed CLOSED counts. Unknown is logged by sessionStatus and returns false. */
async function isMarketClosedToday(opts = {}) { return (await sessionStatus(opts)).state === 'CLOSED'; }

module.exports = { isMarketClosedToday, sessionStatus, sessionDate, nyMinutes, todayISO: sessionDate };
