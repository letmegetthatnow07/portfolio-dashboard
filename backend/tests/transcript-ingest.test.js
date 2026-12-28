'use strict';
/** Part B against a made-up service and an in-memory store. No network. */
const { run, switchedOn, verify, dailyOrder, didNothing } = require('../scripts/ingest-transcripts');
const { readTranscripts, releaseFor, docType } = require('../lib/earnings-transcripts/ingest');
const { memoryStore } = require('../scripts/ingest-sec');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const NOW = Date.parse('2026-12-20T00:00:00Z');
const ev = (y, q, date) => ({ id: `${y}-${q}`, eventType: 'EarningsCall', fiscalYear: y, fiscalQuarter: q, callDate: date, status: 'Concluded', hasTranscript: true });
const EVENTS = [ev(2026, 3, '2026-12-15T14:00:00+00:00'), ev(2026, 2, '2026-08-01T14:00:00+00:00'), ev(2026, 1, '2026-05-01T14:00:00+00:00'), ev(2025, 4, '2026-02-01T14:00:00+00:00')];
let words = 'demand', short = false;
const client = {
  listEvents: async () => ({ state: 'OK', events: EVENTS, listingNotice: null }),
  transcript: async (symbol, y, q) => {
    const turns = [{ speakerIndex: 1, speakerName: null, speakerRole: 'Operator', text: 'Welcome', startSeconds: 0, endSeconds: 8 }, { speakerIndex: 2, speakerName: 'B', speakerRole: 'CEO', text: `${words} is strong`, startSeconds: 9, endSeconds: 20 }];
    return { state: 'OK', turns, guard: null, heads: [{ ticker: symbol, fiscalYear: y, fiscalQuarter: q, eventId: `${y}-${q}`, offset: 0, turnCount: 2, received: 2, totalTurnCount: short ? 3 : 2, isFiledRecord: false, corrections: [] }] };
  },
};
const lines = [];
const go = (store, now = NOW) => run({ symbols: ['ZZZZ'], client, store, sameCompany: async () => false, now, log: l => lines.push(l) });

(async () => {
  const store = memoryStore();
  await store.insert('analytics_snapshots', [{ kind: 'filing_flags', symbol: 'ZZZZ', as_of: '2026-12-15T12:00:00Z', payload: { items: ['2.02'], accession: 'rel-1' } }], 'kind,symbol,as_of');
  const first = await go(store);
  t(first.stored === 4 && store.tables.transcript_turns.length === 8 && store.tables.source_documents.length === 4, 'four calls stored with their turns', first);
  t(store.tables.analytics_snapshots.length === 5, 'one version record per call, none lost to a clash');
  const linked = store.tables.analytics_snapshots.find(s => s.payload.eventId === '2026-3').payload.release8K;
  t(linked.accession === 'rel-1' && linked.verified === false, 'date-matched 8-K is kept and marked unverified');
  const stored = store.tables.transcript_turns[0];
  t(stored.speaker_index === 1 && stored.start_seconds === 0 && stored.end_seconds === 8, 'speaker number and timings kept, zero included');
  const check = await verify(store, 'ZZZZ');
  t(check.calls === 4 && check.turns === 8 && check.problems === 0 && check.withTimings === 8, 'read back matches', check);
  t(store.tables.analytics_snapshots.find(s => s.payload.eventId === '2026-2').payload.release8K === null, 'no nearby release: no link');
  const again = await go(store);
  t(again.stored === 0 && again.unchanged === 4 && store.tables.transcript_turns.length === 8, 'running again adds nothing', again);

  words = 'supply';
  const fixed = await go(store, NOW + 1000);
  t(fixed.stored === 1 && store.tables.source_documents.length === 5 && store.tables.transcript_turns.length === 10, 'a correction to a recent call is a new version, the old one stays', fixed);
  const view = await readTranscripts(store, 'ZZZZ', { word: 'SUPPLY' });
  t(view.length === 4 && view[0].accession === '2026-3' && view[0].turns.length === 1 && view[1].turns.length === 0, 'readers see the newest version and can search it', view.map(v => v.turns.length));

  t(view[0].details.eventId === '2026-3' && Array.isArray(view[0].details.corrections), 'readers get the version details too');
  EVENTS[2].transcriptUpdatedAt = new Date(NOW + 5000).toISOString();
  words = 'margin';
  const updated = await go(store, NOW + 9000);
  t(updated.stored === 2, 'an old call is read again when the provider says it changed', updated);
  EVENTS[3].transcriptUpdatedAt = new Date(NOW + 20000).toISOString();
  words = 'margin';
  await go(store, NOW + 30000);
  const quiet = store.tables.source_documents.length;
  const after = await go(store, NOW + 40000);
  t(after.stored === 0 && store.tables.source_documents.length === quiet, 'a change already looked at is not saved again', after);
  delete EVENTS[2].transcriptUpdatedAt; delete EVENTS[3].transcriptUpdatedAt;
  const newest = (await readTranscripts(store, 'ZZZZ'))[0];
  store.tables.transcript_turns.find(r => r.document_hash === newest.hash).body = 'tampered';
  t((await verify(store, 'ZZZZ')).problems === 1, 'altered text is caught on read-back');

  const capped = { listEvents: async () => ({ state: 'DEFERRED', reason: 'equibles cap of 70 reached' }) };
  const stopped = await run({ symbols: ['ZZZZ'], client: capped, store: memoryStore(), sameCompany: async () => false, now: NOW, log: l => lines.push(l) });
  t(stopped.deferred === 1 && lines.some(l => l.includes('cap of 70')) && !('why' in stopped), 'the log says why nothing was read', stopped);

  short = true;
  const partial = await go(memoryStore());
  t(partial.stored === 0 && partial.rejected === 4, 'an incomplete transcript is never stored', partial);
  t(!lines.join().includes('ZZZZ'), 'the public log names no company');
  t(docType('RETRIEVED', [{ startSeconds: null }]) === 'transcript_origin_unconfirmed' && docType('RETRIEVED', [{ startSeconds: 0 }]) === 'transcript_recording_aligned', 'origin is not claimed without evidence');
  t(releaseFor([], '2026-01-01') === null, 'no filings, no link');

  const flags = memoryStore();
  flags.getFlag = async () => ({ state: 'MISSING' });
  t((await switchedOn(flags, { decision: 'REJECT' })).on === false, 'no PROCEED, nothing is switched on');
  const { runBenchmark } = require('../lib/earnings-transcripts/benchmark');
  const current = (await runBenchmark({ symbols: [], client, secret: 'k', now: NOW })).rules;
  flags.getFlag = async () => ({ state: 'OK', data: { value: { state: 'on', rules: current } } });
  t((await switchedOn(flags, null)).on === true, 'on, same rules: an old decision does not stop it');
  flags.getFlag = async () => ({ state: 'OK', data: { value: { state: 'on', rules: 'older' } } });
  t((await switchedOn(flags, null)).on === false, 'rules changed and no new PROCEED: stops');

  // 40 made-up companies: same list every day, a different order, everyone gets a turn near the front
  const names = Array.from({ length: 40 }, (_, n) => `Q${n}Z`), day = 86400000;
  t(dailyOrder(names, NOW).join() === dailyOrder(names, NOW + 1000).join() && [...dailyOrder(names, NOW)].sort().join() === [...names].sort().join(), 'same day, same order, nobody lost');
  const early = new Set(Array.from({ length: 30 }, (_, d) => dailyOrder(names, NOW + d * day).slice(0, 14)).flat());
  t(early.size === 40, 'within 30 days each was among the first 14', early.size);
  t(didNothing({ deferred: 3, stored: 0, unchanged: 0 }) && !didNothing({ deferred: 3, stored: 1, unchanged: 0 }) && !didNothing({ deferred: 0, stored: 0, unchanged: 0 }), 'all put off is a failed run');

  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} transcript-ingest tests passed`);
  process.exit(fail ? 1 : 0);
})();
