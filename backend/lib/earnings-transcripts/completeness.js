'use strict';
/**
 * Pure rules: which quarters should exist, and whether what came back is that call, whole.
 * Outcomes: RETRIEVED, EXPLAINED (the company published nothing to get),
 *           PRESENTATION_ONLY (no recording of the questions was published), MISSING,
 *           MISMATCH (wrong company or period), PAGE_MISSING (presented as whole but is not), DEFERRED.
 */
const config = require('./transcript-config.json');

const DAY = 86400000;
const quarterIndex = (year, quarter) => year * 4 + (quarter - 1);
const sameTicker = (a, b) => {
  const clean = s => String(s || '').toUpperCase().replace(/[.\-/ ]/g, '');
  return clean(a) !== '' && clean(a) === clean(b);
};
const result = (outcome, reason = null) => ({ outcome, reason });

/**
 * The latest N fiscal quarters counted back from the newest held call, without skipping: a quarter the
 * provider does not list is a gap, not something to replace with an older one.
 */
function pickQuarters(events, now, settings = config) {
  const n = settings.quartersPerCompany;
  const held = new Map();
  for (const e of events || []) {
    const date = Date.parse(e.callDate);
    if (e.eventType !== 'EarningsCall' || !Number.isInteger(e.fiscalYear) || ![1, 2, 3, 4].includes(e.fiscalQuarter)) continue;
    if (e.status === 'Scheduled' || e.status === 'Live' || !(date <= now)) continue;
    const key = quarterIndex(e.fiscalYear, e.fiscalQuarter), old = held.get(key);
    const better = !old || (!!e.hasTranscript && !old.hasTranscript) || (!!e.hasTranscript === !!old.hasTranscript && date > Date.parse(old.callDate));
    if (better) held.set(key, e);
  }
  if (!held.size) return Array.from({ length: n }, () => ({ index: null, event: null }));
  let newest = Math.max(...held.keys());
  const justHeld = e => e && !e.hasTranscript && e.materials?.transcript?.status === 'pending' && now - Date.parse(e.callDate) <= settings.pendingGraceDays * DAY;
  while (justHeld(held.get(newest))) newest--;               // the newest call may still be being transcribed
  return Array.from({ length: n }, (_, i) => ({ index: newest - i, event: held.get(newest - i) || null }));
}

/** An outcome that needs no transcript request, or null when the transcript should be read. */
function withoutReading(slot, settings = config) {
  const e = slot.event;
  if (!e) return result('MISSING', 'quarter_not_listed');
  if (e.hasTranscript) return null;
  const status = e.materials?.transcript?.status || 'unknown';
  return result(settings.explainedStatuses.includes(status) ? 'EXPLAINED' : 'MISSING', status);
}

/** otherTickers: tickers already confirmed to be this same company (identity.js). */
function checkTranscript({ symbol, slot, read, otherTickers = new Set() }) {
  const { turns, heads, guard } = read;
  const year = Math.floor(slot.index / 4), quarter = (slot.index % 4) + 1;
  for (const h of heads) {
    if (!sameTicker(h.ticker, symbol) && !otherTickers.has(h.ticker)) return result('MISMATCH', 'company');
    if (h.fiscalYear !== year || h.fiscalQuarter !== quarter) return result('MISMATCH', 'period');
    if (slot.event.id && h.eventId !== slot.event.id) return result('MISMATCH', 'event');
  }
  if (guard) return result('PAGE_MISSING', guard);
  let before = 0;                                            // each page must continue where the last one ended
  for (const h of heads) {
    if (h.offset !== before) return result('PAGE_MISSING', 'page_offset');
    if (h.turnCount !== h.received) return result('PAGE_MISSING', 'page_count');
    before += h.received;
  }
  const totals = new Set(heads.map(h => h.totalTurnCount));
  if (totals.size !== 1 || turns.length !== heads[0].totalTurnCount) return result('PAGE_MISSING', 'turn_count');
  if (!turns.length) return result('MISSING', 'empty');
  if (turns.some(t => typeof t?.text !== 'string' || !t.text.trim())) return result('PAGE_MISSING', 'blank_turn');
  if (heads.some(h => h.isFiledRecord)) return result('MISSING', 'filed_summary_not_a_transcript');
  if (slot.event.partialRecording) return result('MISSING', 'partial_recording');
  if (slot.event.presentationOnly) return result('PRESENTATION_ONLY', 'company_published_no_questions');
  return result('RETRIEVED', heads.some(h => !sameTicker(h.ticker, symbol)) ? 'same_company_other_ticker' : null);
}

/** A later fiscal quarter cannot have been discussed before an earlier one. Returns positions that break this. */
function outOfOrder(slots) {
  const dated = slots.map((s, i) => ({ i, index: s.index, date: Date.parse(s.event?.callDate), exact: !s.event?.callDateIsPeriodEnd }))
    .filter(s => s.exact && Number.isFinite(s.date)).sort((a, b) => a.index - b.index);
  return dated.filter((s, k) => k && s.date <= dated[k - 1].date).map(s => s.i);
}

module.exports = { pickQuarters, withoutReading, checkTranscript, outOfOrder, sameTicker, quarterIndex };
