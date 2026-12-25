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

  const src = path.join(__dirname, '../..', 'src');
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const bad = walk(src).filter(f => /\.jsx?$/.test(f)).flatMap(f => fs.readFileSync(f, 'utf8').split('\n')
    .map((l, i) => (!l.includes('`') && /(^|[:=(,?]\s*)'[^'`]*\$\{[^'`]*'|(^|[:=(,?]\s*)"[^"`]*\$\{[^"`]*"/.test(l) ? `${path.basename(f)}:${i + 1}` : null)).filter(Boolean));
  t(bad.length === 0, 'no ${...} inside plain quotes (this fails the Vercel build)', bad);
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} peers tests passed`);
  process.exit(fail ? 1 : 0);
})();
