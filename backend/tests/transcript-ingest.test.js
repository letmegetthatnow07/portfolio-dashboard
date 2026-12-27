'use strict';
/** Part B against a made-up service and an in-memory store. No network. */
const { run, switchedOn } = require('../scripts/ingest-transcripts');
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
    const turns = [{ speakerName: null, speakerRole: 'Operator', text: 'Welcome', startSeconds: 0 }, { speakerName: 'B', speakerRole: 'CEO', text: `${words} is strong`, startSeconds: 9 }];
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
  t(store.tables.analytics_snapshots.find(s => s.payload.eventId === '2026-3').payload.release8K === 'rel-1', 'linked to the results 8-K');
  t(store.tables.analytics_snapshots.find(s => s.payload.eventId === '2026-2').payload.release8K === null, 'no nearby release: no link');
  const again = await go(store);
  t(again.stored === 0 && again.unchanged === 4 && store.tables.transcript_turns.length === 8, 'running again adds nothing', again);

  words = 'supply';
  const fixed = await go(store, NOW + 1000);
  t(fixed.stored === 1 && store.tables.source_documents.length === 5 && store.tables.transcript_turns.length === 10, 'a correction to a recent call is a new version, the old one stays', fixed);
  const view = await readTranscripts(store, 'ZZZZ', { word: 'SUPPLY' });
  t(view.length === 4 && view[0].accession === '2026-3' && view[0].turns.length === 1 && view[1].turns.length === 0, 'readers see the newest version and can search it', view.map(v => v.turns.length));

  short = true;
  const partial = await go(memoryStore());
  t(partial.stored === 0 && partial.rejected === 4, 'an incomplete transcript is never stored', partial);
  t(!lines.join().includes('ZZZZ'), 'the public log names no company');
  t(docType('RETRIEVED', [{ startSeconds: null }]) === 'transcript_origin_unconfirmed' && docType('RETRIEVED', [{ startSeconds: 0 }]) === 'transcript_from_recording', 'origin is not claimed without evidence');
  t(releaseFor([], '2026-01-01') === null, 'no filings, no link');

  const flags = memoryStore();
  flags.getFlag = async () => ({ state: 'MISSING' });
  t((await switchedOn(flags, { decision: 'REJECT' })).on === false, 'no PROCEED, nothing is switched on');
  flags.getFlag = async () => ({ state: 'OK', data: { value: 'on' } });
  t((await switchedOn(flags, null)).on === true, 'once on, an old decision does not stop it');

  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} transcript-ingest tests passed`);
  process.exit(fail ? 1 : 0);
})();
