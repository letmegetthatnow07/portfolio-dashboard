'use strict';
/** Transcript client, completeness rules and the PROCEED / REJECT / PENDING decision. No network, no real key. */
const { createProvider } = require('../lib/provider');
const { createClient } = require('../lib/earnings-transcripts/client');
const C = require('../lib/earnings-transcripts/completeness');
const B = require('../lib/earnings-transcripts/benchmark');
const { operatingSymbols, summary } = require('../scripts/benchmark-transcripts');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const NOW = Date.parse('2026-12-20T00:00:00Z');
const KEY = 'test-key-not-real';
const ev = (y, q, date, extra = {}) => ({ id: `${y}-${q}`, eventType: 'EarningsCall', fiscalYear: y, fiscalQuarter: q, callDate: date, status: 'Concluded', hasTranscript: true, ...extra });
const YEAR = [ev(2026, 3, '2026-11-01'), ev(2026, 2, '2026-08-01'), ev(2026, 1, '2026-05-01'), ev(2025, 4, '2026-02-01')];
const turns = n => Array.from({ length: n }, (_, i) => ({ speakerIndex: i, text: `turn ${i}` }));

/** A fake provider server. opts change what it answers. */
function server({ events = YEAR, total = 5, status = null, head = {}, stopAfter = null, cap = 1000 } = {}) {
  const calls = [];
  let used = 0;
  const fetchImpl = async (url, { headers }) => {
    calls.push({ url, headers });
    if (status) return { ok: false, status, headers: { get: () => null } };
    const u = new URL(url), limit = Number(u.searchParams.get('limit')), offset = Number(u.searchParams.get('offset'));
    let body;
    if (u.pathname.endsWith('/investor-events')) {
      body = { data: events.slice(offset, offset + limit), meta: { hasMore: offset + limit < events.length } };
    } else {
      const [, symbol, y, q] = u.pathname.match(/stocks\/([^/]+)\/earnings-calls\/(\d+)\/(\d)/);
      const data = turns(total).slice(offset, offset + limit);
      body = { eventId: `${y}-${q}`, ticker: symbol, fiscalYear: Number(y), fiscalQuarter: Number(q), totalTurnCount: total,
        hasMore: stopAfter != null ? offset + data.length < stopAfter : offset + data.length < total, ...head,
        data: stopAfter != null ? data.slice(0, stopAfter - offset) : data };
    }
    return { ok: true, status: 200, json: async () => body, headers: { get: () => null } };
  };
  const provider = createProvider({ fetchImpl, reserve: async () => ++used <= cap, sleep: async () => {} });
  const settings = { ...require('../lib/earnings-transcripts/transcript-config.json'), turnsPageSize: 2 };
  return { client: createClient({ provider, apiKey: KEY, settings }), calls, settings };
}
const run = (s, symbols = ['AAA'], previous = null) => B.runBenchmark({ symbols, client: s.client, secret: KEY, previous, now: NOW, settings: s.settings });

(async () => {
  // paging: 5 turns, 2 per page = 3 requests per call; 1 list + 4 x 3 = 13 requests
  let s = server();
  let r = await run(s);
  t(r.decision === 'PROCEED' && r.counts.retrieved === 4 && r.share === 1, 'four whole transcripts proceed', r);
  t(s.calls.length === 13, '13 requests', s.calls.length);
  t(s.calls.every(c => c.headers.Authorization === `Bearer ${KEY}` && !c.url.includes(KEY)), 'key in the header, never in the URL');
  const written = JSON.stringify(r) + summary(r);
  t(!written.includes('AAA') && !written.includes(KEY) && !/20\d\d-0\d-01/.test(written), 'report names no company, key or call date');

  r = await run(server({ stopAfter: 4 }));
  t(r.decision === 'REJECT' && r.counts.pageMissing === 4, 'says done after 4 of 5 turns: missing page', r.counts);
  const stuck = await server({ total: 5, head: { hasMore: true }, stopAfter: 0 }).client.transcript('AAA', 2026, 3);
  t(stuck.guard === 'no_progress', 'an empty page that promises more stops the loop', stuck.guard);
  r = await run(server({ head: { ticker: 'BBB' } }));
  t(r.decision === 'REJECT' && r.counts.mismatch === 4, 'wrong company', r.counts);
  r = await run(server({ head: { fiscalQuarter: 4 } }));
  t(r.counts.mismatch >= 3 && r.decision === 'REJECT', 'wrong quarter', r.counts);
  t(C.sameTicker('AB.C', 'ab-c') && !C.sameTicker('ABC', 'ABD') && !C.sameTicker(null, null), 'share class punctuation');

  // quarters are consecutive: a gap is not filled with an older call
  const gap = C.pickQuarters([YEAR[0], YEAR[2], YEAR[3], ev(2025, 3, '2025-11-01')], NOW);
  t(gap.length === 4 && gap[1].event === null && gap[3].event.id === '2025-4', 'skipped quarter is a gap', gap.map(g => g.event?.id));
  const pending = date => C.pickQuarters([ev(2026, 4, date, { hasTranscript: false, materials: { transcript: { status: 'pending' } } }), ...YEAR], NOW)[0].event.id;
  t(pending('2026-12-18') === '2026-3', 'a two-day-old call still being transcribed is not counted');
  t(pending('2026-12-01') === '2026-4', 'a 19-day-old one is');
  t(C.pickQuarters([ev(2027, 1, '2027-02-01', { status: 'Scheduled' }), ...YEAR], NOW)[0].event.id === '2026-3', 'future call ignored');
  t(C.outOfOrder([{ index: 8, event: ev(2026, 1, '2026-01-01') }, { index: 7, event: ev(2025, 4, '2026-02-01') }]).join() === '0', 'dates out of order');

  const none = status => C.withoutReading({ index: 1, event: ev(2026, 1, '2026-05-01', { hasTranscript: false, materials: { transcript: { status } } }) }).outcome;
  t(none('notPublished') === 'EXPLAINED' && none('noCallHeld') === 'EXPLAINED', 'company published nothing: explained');
  t(none('failed') === 'MISSING' && none('notAttempted') === 'MISSING', 'provider could not get it: missing');
  r = await run(server({ head: { isFiledRecord: true } }));
  t(r.counts.retrieved === 0 && r.counts.missing === 4, 'a filed summary is not a transcript', r.counts);

  // decision boundary: 9 of 10 passes, 8 of 10 does not
  const of = (good, bad, kind = 'MISSING') => [{ outcomes: [...Array(good).fill({ outcome: 'RETRIEVED' }), ...Array(bad).fill({ outcome: kind })] }];
  t(B.decide(of(9, 1)).decision === 'PROCEED', '90% passes');
  t(B.decide(of(8, 2)).decision === 'REJECT', '80% fails');
  t(B.decide(of(39, 1, 'MISMATCH')).decision === 'REJECT', 'one mismatch rejects');
  t(B.decide(of(39, 1, 'DEFERRED')).decision === 'PENDING', 'unread quarter waits');
  t(B.decide(of(0, 4, 'EXPLAINED')).decision === 'REJECT', 'all explained, none retrieved');
  t(B.decide([]).decision === 'PENDING', 'nothing checked is not a pass');

  // quota: the cap defers, and the next run does not re-read finished companies
  const first = await run(server({ cap: 13 }), ['AAA', 'BBB']);
  t(first.decision === 'PENDING' && first.counts.retrieved === 4 && first.counts.deferred === 4, 'cap reached: pending', first.counts);
  s = server();
  const second = await run(s, ['AAA', 'BBB'], first);
  t(second.decision === 'PROCEED' && s.calls.length === 13 && second.startedAt === first.startedAt, 'resumed with one company only', s.calls.length);

  try { await run(server({ status: 401 })); t(false, 'bad key must stop'); } catch (e) { t(e instanceof B.Denied, 'bad key stops the run', e.message); }
  r = await run(server({ status: 404 }));
  t(r.decision === 'REJECT' && r.counts.missing === 4, 'unknown company is missing', r.counts);
  r = await run(server({ status: 500 }));
  t(r.decision === 'PENDING' && !/http/i.test(r.companies[0].outcomes[0].reason.replace(/^HTTP \d+$/, '')), 'server error defers without a link', r.companies[0].outcomes[0]);

  t(operatingSymbols({ stocks: [{ symbol: 'aaa', instrument_type: 'Stock' }, { symbol: 'BBB', instrument_type: 'ETF' }, { symbol: 'CCC', instrument_type: 'Unknown' }] }).join() === 'AAA', 'operating holdings only');

  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} transcript tests passed`);
  process.exit(fail ? 1 : 0);
})();
