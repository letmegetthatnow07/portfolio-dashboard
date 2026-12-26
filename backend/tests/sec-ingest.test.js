'use strict';
/** The whole ingest against a made-up SEC. No network, no database. */
const { run, memoryStore, trialSymbol } = require('../scripts/ingest-sec');
const { insiderRows, currentInsiderRows } = require('../lib/sec/insiders');
const { holdingRows } = require('../lib/sec/nport');
const { textFlags, htmlToText, changedParagraphs } = require('../lib/sec/text-rules');
const config = require('../lib/sec/sec-config.json');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const form4 = (shares, price, code = 'S') => `<ownershipDocument><rptOwnerCik>9</rptOwnerCik><rptOwnerName>Person A</rptOwnerName><isDirector>1</isDirector>
<nonDerivativeTransaction><transactionDate><value>2026-11-02</value></transactionDate><transactionCode>${code}</transactionCode>
<transactionShares><value>${shares}</value></transactionShares>${price === null ? '' : `<transactionPricePerShare><value>${price}</value></transactionPricePerShare>`}</nonDerivativeTransaction></ownershipDocument>`;
const forms = [['10-Q', '2026-11-05', 'a-1', 'q.htm', '', 1], ['8-K', '2026-11-06', 'a-2', 'k.htm', '4.02,9.01', 0], ['4', '2026-11-03', 'a-3', 'xslF345X05/f.xml', '', 0]];
const column = i => forms.map(f => f[i]);
const submissions = { sic: '7372', filings: { recent: { form: column(0), filingDate: column(1), accessionNumber: column(2), primaryDocument: column(3), items: column(4), isXBRL: column(5), acceptanceDateTime: column(1).map(d => `${d}T12:00:00.000Z`) }, files: [] } };
const facts = { facts: { 'us-gaap': { NetCashProvidedByUsedInOperatingActivities: { units: { USD: [
  { start: '2026-01-01', end: '2026-03-31', val: 10, accn: 'old', filed: '2026-05-01', form: '10-Q' },
  { start: '2026-01-01', end: '2026-06-30', val: 25, accn: 'a-1', filed: '2026-11-05', form: '10-Q' }] } } } } };
let broken = false;
const get = async url => {
  if (url.includes('/submissions/')) return { data: submissions };
  if (url.includes('companyfacts')) return { data: facts };
  if (url.endsWith('f.xml')) { if (broken) throw new Error('boom https://x/y'); return { data: form4(100, 50) }; }
  return { data: '<p>Management concluded there is substantial doubt about our ability to continue as a going concern.</p>' };
};
const clock = () => Date.parse('2026-12-26T00:00:00Z');
const go = store => run({ symbols: ['ZZZZ'], store, get, cikOf: async () => '0000000001', clock, record: false });
const size = s => Object.fromEntries(Object.entries(s.tables).map(([k, v]) => [k, v.length]));

(async () => {
  const quiet = console.log; const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  const store = memoryStore();
  broken = true;
  const first = await go(store);
  const afterFail = size(store);
  broken = false;
  await go(store);
  const full = size(store);
  await go(store);
  console.log = quiet;

  t(first.partial === 1 && !afterFail.insider_transactions, 'a failed filing leaves the company incomplete', first);
  t(full.insider_transactions === 1, 'the failed filing is fetched on the next run');
  t(JSON.stringify(size(store)) === JSON.stringify(full), 'running again adds nothing', [full, size(store)]);
  t(!lines.join('\n').includes('ZZZZ') && !lines.join('\n').includes('https://'), 'the public log names no company and no link', lines);
  const q = store.tables.financial_facts.filter(r => r.concept === 'q:ocf').map(r => r.value);
  t(q.join(',') === '10,15', 'discrete quarters are stored for other stages', q);
  t(store.tables.analytics_snapshots.some(r => r.kind === 'filing_flags' && r.payload.items.includes('4.02') && r.payload.flags[0]?.rule === 'goingConcern'), '8-K item and exact sentence stored');
  const status = store.tables.analytics_snapshots.filter(r => r.kind === 'sec_ingest_status');
  t(status[0].payload.insidersComplete === false, 'partial insider history is marked');

  const filing = { accession: 'o', accepted: '2026-11-03T00:00:00Z', form: '4' };
  const one = insiderRows({ xml: form4(100, null), symbol: 'ZZZZ', cik: '1', filing });
  t(one[0].price === null && one[0].shares === 100, 'a missing price stays missing');
  t(insiderRows({ xml: form4(100, 0, 'P'), symbol: 'ZZZZ', cik: '1', filing })[0].price === 0, 'a reported zero stays zero');
  t(insiderRows({ xml: form4(100, 5, 'A'), symbol: 'ZZZZ', cik: '1', filing }).length === 0, 'awards are excluded');
  const amended = insiderRows({ xml: form4(80, 50), symbol: 'ZZZZ', cik: '1', filing: { ...filing, accession: 'n', form: '4/A' }, stored: one });
  t(amended[0].amends_accession === 'o', 'an amendment points at the original');
  const now = currentInsiderRows([...one, ...amended]);
  t(now.length === 1 && now[0].shares === 80, 'the amendment replaces the original', now);

  const h = holdingRows({ xml: '<repPdDate>2026-09-30</repPdDate><invstOrSec><name>Co</name><cusip>111</cusip><pctVal>7.5</pctVal></invstOrSec><invstOrSec><name>Co</name><cusip>222</cusip></invstOrSec>', symbol: 'ZZZZ', filing });
  t(h.length === 2 && h[0].weight === 0.075 && h[1].weight === null, 'two share classes kept, missing weight is null', h);
  t(textFlags(htmlToText('<p>We could identify a material weakness.</p>'), config).length === 0, 'hypothetical risk wording is not a finding');
  t(changedParagraphs(['a'], [], config) === null, 'no earlier report is unknown, not "unchanged"');

  const list = async () => ({ AAAA: '1', BBBB: '2' });
  t(await trialSymbol('', list) === 'AAAA' && await trialSymbol(' bbbb ', list) === 'BBBB', 'trial company: yours if set, else the first in the SEC list');
  t(store.tables.financial_facts.some(r => r.concept === 'q:ocf' && r.reason.includes('(25 minus 10)')), 'a subtracted quarter shows its two inputs');

  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} sec-ingest tests passed`);
  process.exit(fail ? 1 : 0);
})();
