'use strict';
/** The comparison group: built from data, never includes the company itself, and says when it is too small. */
const fs = require('fs'), path = require('path');
const { peerComparison, recentQuarters } = require('../lib/sec/peers');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const fake = (ciks, now, then) => async url => {
  if (url.includes('browse-edgar')) return { data: url.includes('start=0&') ? ciks.map(c => `<cik>000000${c}</cik>`).join('') : '' };
  if (url.includes('/Revenues/')) return { data: { data: Object.entries(url.includes('CY2026') ? now : then).map(([cik, val]) => ({ cik: +cik, val })) } };
  const e = new Error('404'); e.response = { status: 404 }; throw e;
};
const now = { 1: 500, 2: 110, 3: 120, 4: 130, 9: 999 }, then = { 1: 100, 2: 100, 3: 100, 4: 100, 9: 100 };
(async () => {
  t(recentQuarters('2026-12-25')[0].q === 3 && recentQuarters('2026-02-01')[0].year === 2025, 'newest quarter old enough to be filed');
  const ask = (ciks, n = now) => peerComparison({ cik: '0000000001', sic: '3674', asOf: '2026-12-25' }, { get: fake(ciks, n, then), minPeers: 3, cache: new Map() });
  let r = await ask([1, 2, 3, 4]);
  t(r.state === 'OK' && r.growth.count === 3 && Math.abs(r.growth.median - 0.2) < 1e-9, 'company excluded from its own group; other industry ignored', r);
  t(r.growth.percentile === 100, 'own position', r.growth);
  t((await ask([1, 2, 3, 4, 9])).growth.count === 4, 'a new issuer enters with no code change');
  r = await ask([1, 2, 3]);
  t(r.state === 'INSUFFICIENT_PEERS' && r.count === 2, 'too few: unknown, not widened', r);
  t((await ask([])).state === 'UNKNOWN', 'empty list is unknown');

  const costs = async url => (url.includes('/CostOfRevenue/') ? { data: { data: [1, 2, 3, 4].map(cik => ({ cik, val: 55 })) } } : fake([1, 2, 3, 4], now, then)(url));
  r = await peerComparison({ cik: '1', sic: '3674', asOf: '2026-12-25' }, { get: costs, minPeers: 3, cache: new Map() });
  t(r.margin && r.margin.count === 3 && r.growth.count === 3, 'gross margin from revenue less cost when gross profit is absent', r);
  const many = [1, 2, 3, 4, 5, 6, 7, 8, 9], v = Object.fromEntries(many.map(c => [c, c * 100])), w = Object.fromEntries(many.map(c => [c, 100]));
  r = await peerComparison({ cik: '9', sic: '3674', asOf: '2026-12-25' }, { get: fake(many, v, w), minPeers: 3, cache: new Map() });
  t(r.sameSize.half === 'larger' && r.sameSize.growth.count === 4, 'a big company is also shown against the bigger half', r.sameSize);
  const other = await peerComparison({ cik: '1', sic: '3674', asOf: '2026-12-25' }, { get: fake(many, v, w), minPeers: 3, cache: new Map() });
  t(other.growth.count === 8 && r.growth.count === 8, 'leaving its own group, a company stays a peer for others');

  const { secGet } = require('../lib/shared/sec');
  let calls = 0;
  const flaky = async () => { if (++calls < 3) throw new Error('timeout of 20000ms exceeded'); return { data: 'ok' }; };
  t((await secGet('u', {}, { get: flaky, waitMs: 1 })).data === 'ok' && calls === 3, 'a timeout is retried');
  calls = 0;
  await secGet('u', {}, { get: async () => { calls++; const e = new Error('no'); e.response = { status: 404 }; throw e; }, waitMs: 1 }).catch(() => {});
  t(calls === 1, 'a 404 is not retried');

  const src = path.join(__dirname, '../..', 'src');
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const bad = walk(src).filter(f => /\.jsx?$/.test(f)).flatMap(f => fs.readFileSync(f, 'utf8').split('\n')
    .map((l, i) => (!l.includes('`') && /(^|[:=(,?]\s*)'[^'`]*\$\{[^'`]*'|(^|[:=(,?]\s*)"[^"`]*\$\{[^"`]*"/.test(l) ? `${path.basename(f)}:${i + 1}` : null)).filter(Boolean));
  t(bad.length === 0, 'no ${...} inside plain quotes (this fails the Vercel build)', bad);
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} peers tests passed`);
  process.exit(fail ? 1 : 0);
})();
