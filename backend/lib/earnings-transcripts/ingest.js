'use strict';
/**
 * Stores whole earnings-call transcripts for reading. Nothing here is scored.
 * A transcript is kept only if it passes the part A completeness rules. A changed text is a NEW version;
 * the earlier one stays. The source_documents row is written last, so a half-saved version is retried.
 */
const crypto = require('crypto');
const C = require('./completeness');
const rules = require('./transcript-config.json');
const config = require('./ingest-config.json');

const DAY = 86400000;
const sha = parts => crypto.createHash('sha256').update(parts.join('|')).digest('hex');
class Denied extends Error {}

async function write(store, table, rows, onConflict) {
  for (let i = 0; i < rows.length; i += config.batchSize) {
    const r = await store.insert(table, rows.slice(i, i + config.batchSize), onConflict);
    if (r.state !== 'OK') throw new Error(`${table}: ${r.reason}`);
  }
}
async function read(store, table, eq) {
  const r = await store.query(table, { eq });
  if (r.state === 'FAILED') throw new Error(`${table}: ${r.reason}`);        // a failed read is not "nothing stored"
  return r.data || [];
}

/** The 8-K with item 2.02 closest to the call. null when none is near enough: a link is never guessed. */
function releaseFor(flags, callDate) {
  const call = Date.parse(callDate);
  const near = flags.filter(f => f.kind === 'filing_flags' && f.payload?.items?.includes('2.02'))
    .map(f => ({ accession: f.payload.accession, gap: Math.abs(Date.parse(f.as_of) - call) }))
    .filter(f => f.gap <= config.releaseLinkDays * DAY).sort((a, b) => a.gap - b.gap);
  return near[0] ? { accession: near[0].accession, basis: 'date_match', verified: false } : null;
}

/** What the provider shows about the text. Timings mean it is aligned to a recording, not who published it. */
function docType(outcome, turns) {
  if (outcome === 'PRESENTATION_ONLY') return 'transcript_presentation_only';
  return turns.some(t => Number.isFinite(t.startSeconds)) ? 'transcript_recording_aligned' : 'transcript_origin_unconfirmed';
}

/** What makes one version different from another: who says what. Recompute from stored rows to verify them. */
const versionHash = (symbol, eventId, turns) => sha([symbol, eventId,
  sha([JSON.stringify(turns.map(t => [t.speaker_index ?? null, t.speaker ?? null, t.role ?? null, t.body]))])]);

const turnRow = t => ({
  speaker_index: Number.isInteger(t.speakerIndex) ? t.speakerIndex : null, speaker: t.speakerName ?? null, role: t.speakerRole ?? null,
  body: t.text, start_seconds: Number.isFinite(t.startSeconds) ? t.startSeconds : null, end_seconds: Number.isFinite(t.endSeconds) ? t.endSeconds : null,
});

/** True when the provider says it changed this call's text and that change has not been looked at yet. */
function changedSince(event, stored, snapshots) {
  const updated = Date.parse(event.transcriptUpdatedAt);
  if (!Number.isFinite(updated)) return false;
  const lastSaved = Math.max(...stored.filter(d => d.accession === event.id).map(d => Date.parse(d.retrieved_at)));
  return updated > lastSaved && !snapshots.some(s => s.kind === `transcript_checked:${event.id}` && Date.parse(s.as_of) === updated);
}

async function judge({ symbol, slot, reading, sameCompany }) {
  const otherTickers = new Set();
  for (const ticker of new Set(reading.heads.map(h => h.ticker))) {
    if (C.sameTicker(ticker, symbol)) continue;
    const same = await sameCompany(symbol, ticker);
    if (same === null) return { outcome: 'DEFERRED' };
    if (same) otherTickers.add(ticker);
  }
  return C.checkTranscript({ symbol, slot, read: reading, otherTickers });
}

async function ingestCompany({ symbol, client, store, sameCompany, now }) {
  const counts = { stored: 0, unchanged: 0, unavailable: 0, rejected: 0, deferred: 0, turns: 0 };
  const list = await client.listEvents(symbol);
  if (list.state === 'DENIED') throw new Denied(list.reason);
  if (list.state === 'DEFERRED') { counts.deferred++; counts.why = list.reason; return counts; }
  if (list.state !== 'OK' || list.listingNotice) { counts[list.state === 'NOT_FOUND' ? 'unavailable' : 'rejected']++; return counts; }

  const stored = await read(store, 'source_documents', { symbol, source: config.source });
  const flags = await read(store, 'analytics_snapshots', { symbol });
  const slots = C.pickQuarters(list.events, now, rules);
  const disordered = new Set(C.outOfOrder(slots));
  for (const [i, slot] of slots.entries()) {
    if (disordered.has(i)) { counts.rejected++; continue; }
    if (C.withoutReading(slot, rules)) { counts.unavailable++; continue; }
    const event = slot.event;
    const known = stored.some(d => d.accession === event.id);
    const changed = known && changedSince(event, stored, flags);
    if (known && !changed && now - Date.parse(event.callDate) > config.recheckDays * DAY) { counts.unchanged++; continue; }

    const reading = await client.transcript(symbol, Math.floor(slot.index / 4), (slot.index % 4) + 1);
    if (reading.state === 'DENIED') throw new Denied(reading.reason);
    if (reading.state !== 'OK') {
      counts[reading.state === 'NOT_FOUND' ? 'unavailable' : 'deferred']++;
      if (reading.state !== 'NOT_FOUND') counts.why = reading.reason;
      continue;
    }
    const { outcome } = await judge({ symbol, slot, reading, sameCompany });
    if (outcome === 'DEFERRED') { counts.deferred++; continue; }
    if (outcome !== 'RETRIEVED' && outcome !== 'PRESENTATION_ONLY') { counts.rejected++; continue; }

    const rows = reading.turns.map(turnRow);
    const documentHash = versionHash(symbol, event.id, rows);
    if (stored.some(d => d.hash === documentHash)) {
      if (changed) {
        await write(store, 'analytics_snapshots', [{ kind: `transcript_checked:${event.id}`, symbol,
          as_of: new Date(Date.parse(event.transcriptUpdatedAt)).toISOString(), payload: { documentHash } }], 'kind,symbol,as_of');
      }
      counts.unchanged++;
      continue;
    }

    await write(store, 'transcript_turns', rows.map((t, n) => ({
      ...t, symbol, event_date: event.callDate.slice(0, 10), turn_index: n, section: null,
      source: config.source, document_hash: documentHash, hash: sha([documentHash, n]),
    })), 'hash');
    await write(store, 'analytics_snapshots', [{
      kind: `transcript_version:${documentHash.slice(0, 16)}`, symbol, as_of: new Date(Date.parse(event.callDate)).toISOString(),
      payload: { documentHash, eventId: event.id, fiscalYear: Math.floor(slot.index / 4), fiscalQuarter: (slot.index % 4) + 1,
        callDate: event.callDate, turns: rows.length, corrections: reading.heads.flatMap(h => h.corrections || []),
        hasSpeakerLabels: reading.heads[0]?.hasSpeakerLabels ?? null, presentationOnly: !!event.presentationOnly,
        transcriptDocumentId: event.transcriptDocumentId ?? null, transcriptStatus: event.materials?.transcript?.status ?? null,
        hasAudio: event.hasAudio ?? null, audioStatus: event.materials?.audio?.status ?? null,
        transcriptUpdatedAt: event.transcriptUpdatedAt ?? null,
        // the provider's own link to the results release, and separately our date match to the SEC filing (not proof)
        providerReleaseId: event.earningsReleaseDocumentId ?? null, release8K: releaseFor(flags, event.callDate) },
    }], 'kind,symbol,as_of');
    await write(store, 'source_documents', [{
      symbol, source: config.source, doc_type: docType(outcome, reading.turns), accession: event.id,
      public_at: new Date(Date.parse(event.callDate)).toISOString(), retrieved_at: new Date(now).toISOString(), hash: documentHash,
    }], 'hash');
    stored.push({ accession: event.id, hash: documentHash });
    counts.stored++;
    counts.turns += reading.turns.length;
  }
  return counts;
}

/** For readers: the newest saved version of each call, its turns in order, optionally only those containing a word. */
async function readTranscripts(store, symbol, { word = null } = {}) {
  const versions = (await read(store, 'source_documents', { symbol, source: config.source }))
    .sort((a, b) => Date.parse(b.retrieved_at) - Date.parse(a.retrieved_at));
  const newest = new Map();
  for (const v of versions) if (!newest.has(v.accession)) newest.set(v.accession, v);
  const turns = await read(store, 'transcript_turns', { symbol });
  const details = new Map((await read(store, 'analytics_snapshots', { symbol }))
    .filter(s => s.kind.startsWith('transcript_version:')).map(s => [s.payload.documentHash, s.payload]));
  const needle = word && word.toLowerCase();
  return [...newest.values()].sort((a, b) => Date.parse(b.public_at) - Date.parse(a.public_at)).map(v => ({
    ...v, details: details.get(v.hash) || null, turns: turns.filter(t => t.document_hash === v.hash && (!needle || t.body.toLowerCase().includes(needle))).sort((a, b) => a.turn_index - b.turn_index),
  }));
}

module.exports = { ingestCompany, readTranscripts, releaseFor, docType, versionHash, Denied };
