'use strict';
const { createStore, periodType } = require('../lib/evidence-store');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };
// minimal stand-in for the supabase query builder
const fake = (tables, error = null) => ({
  from(name) {
    const q = { then: (res, rej) => Promise.resolve({ data: q.one ? { id: 1 } : (tables[name] || []), error }).then(res, rej) };
    for (const m of ['select', 'eq', 'lte', 'gte', 'in', 'is', 'order', 'range', 'limit', 'insert', 'update', 'upsert']) q[m] = () => q;
    q.single = () => { q.one = true; return q; };
    return q;
  },
});
(async () => {
  const asOf = '2026-12-22T00:00:00Z';
  const q = { concept: 'Revenue', unit: 'USD' };
  const facts = [{ ...q, period_start: '2026-04-01', period_end: '2026-06-30', public_at: '2026-08-01', hash: 'a', value: 1 },
    { ...q, period_start: '2026-07-01', period_end: '2026-09-30', public_at: '2026-11-01', hash: 'b', value: 2 },
    { ...q, period_start: '2026-01-01', period_end: '2026-09-30', public_at: '2026-11-01', hash: 'c', value: 7 },
    { ...q, period_start: '2026-07-01', period_end: '2026-09-30', public_at: '2026-11-02', hash: 'd', value: 99, dimensions: { segment: 'x' } }];
  const K = 'Revenue|QUARTER|USD';
  let s = createStore(fake({ financial_facts: facts }));
  const d = (await s.getEvidenceDigest('T', asOf)).data.facts;
  t(d[K].value === 2, 'latest quarter wins and a segment fact never replaces the total');
  t(d['Revenue|NINE_MONTHS|USD'].value === 7, 'year-to-date is kept apart from the quarter');
  t(periodType({ period_end: '2026-09-30' }) === 'INSTANT' && periodType({ period_start: '2025-10-01', period_end: '2026-09-30' }) === 'ANNUAL', 'period lengths');
  t((await s.query('financial_facts')).data.length === 4 && (await createStore(fake({})).query('theses')).state === 'MISSING', 'query returns rows, or MISSING');
  s = createStore(fake({ financial_facts: facts, data_quarantine: [{ record_ref: 'b' }] }));
  t((await s.getEvidenceDigest('T', asOf)).data.facts[K].value === 1, 'quarantined fact is excluded');
  // hand calculation: 10 x 5 = 50; the unpriced sale is counted but not valued
  s = createStore(fake({ insider_transactions: [{ code: 'P', shares: 10, price: 5 }, { code: 'S', shares: 3, price: null }] }));
  const i = (await s.getInsiderSummary('T', asOf)).data;
  t(i.buyValue === 50 && i.sellValue === null && i.unpriced === 1 && i.sells === 1, 'no invented insider value', JSON.stringify(i));
  t((await createStore(fake({})).getEvidenceDigest('T', asOf)).state === 'MISSING', 'empty is MISSING');
  s = createStore(fake({}, { message: 'down' }));
  const run = await s.startRun('x');
  t(!run.canPublish() && (await run.finish()).status === 'INCOMPLETE', 'failed store marks the run INCOMPLETE without crashing');
  t((await createStore(null).insert('t', [{}], 'id')).state === 'FAILED', 'unconfigured store does not throw');
  t((await createStore(fake({})).insert('t', [{}])).state === 'FAILED', 'insert without a conflict key is refused');
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} store tests passed`);
  process.exit(fail ? 1 : 0);
})();
