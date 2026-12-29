'use strict';
/** The "other property, plant and equipment" tag is used only where the usual tags are absent. */
const { factRows } = require('../lib/sec/facts');
const { run, memoryStore } = require('../scripts/ingest-sec');
const config = require('../lib/sec/sec-config.json');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const USUAL = 'PaymentsToAcquirePropertyPlantAndEquipment', OTHER = 'PaymentsToAcquireOtherPropertyPlantAndEquipment';
const f = (start, end, val) => ({ start, end, val, accn: `a${end}`, filed: '2026-11-01', form: '10-Q' });
const q = (y, v) => f(`${y}-01-01`, `${y}-03-31`, v), h = (y, v) => f(`${y}-01-01`, `${y}-06-30`, v);
const facts = tags => ({ facts: { 'us-gaap': Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, { units: { USD: v } }])) } });
const capex = tags => factRows({ companyfacts: facts(tags), symbol: 'Z', cik: '1', acceptedByAccession: new Map(), asOf: '2026-12-01T00:00:00Z', config })
  .filter(r => r.concept === 'q:capex').sort((a, b) => a.period_end.localeCompare(b.period_end));
const values = rows => rows.map(r => r.value).join(',');

let rows = capex({ [OTHER]: [q(2026, 10), h(2026, 25)] });
t(values(rows) === '10,15' && rows[0].reason.includes(OTHER), 'used when there is no usual tag, and says so', rows);
t(values(capex({ [USUAL]: [q(2026, 100), h(2026, 250)], [OTHER]: [q(2026, 1), h(2026, 2)] })) === '100,150', 'the usual tag wins');
t(values(capex({ [USUAL]: [q(2026, 100)], [OTHER]: [q(2026, 1), h(2026, 25)] })) === '100', 'usual tag incomplete: the quarter stays missing, not mixed');
t(values(capex({ [USUAL]: [q(2025, 100)], [OTHER]: [q(2026, 7)] })) === '100,7', 'a later year reported only under the other tag is filled');

(async () => {
  const sub = { sic: '1', filings: { recent: { form: ['10-Q'], filingDate: ['2026-11-01'], accessionNumber: ['a2026-06-30'], primaryDocument: ['q.htm'], items: [''], isXBRL: [1], acceptanceDateTime: ['2026-11-01T12:00:00.000Z'] }, files: [] } };
  let reads = 0;
  const get = async url => url.includes('companyfacts') ? (reads++, { data: facts({ [OTHER]: [q(2026, 10), h(2026, 25)] }) })
    : url.includes('submissions') ? { data: sub } : { data: '<p>text</p>' };
  const store = memoryStore(), log = console.log;
  const go = () => run({ symbols: ['ZZZZ'], store, get, cikOf: async () => '1', clock: () => Date.parse('2026-12-01'), record: false });
  console.log = () => {};
  await go(); await go();
  const settled = reads;
  store.tables.analytics_snapshots.find(r => r.kind === 'sec_facts_rules').payload.id = 'old';
  store.tables.financial_facts.length = 0;
  await go();
  console.log = log;
  t(settled === 1, 'unchanged rules: numbers are not downloaded again', settled);
  t(reads === 2 && store.tables.financial_facts.some(r => r.concept === 'q:capex'), 'changed tag list: an already-loaded company is read again', reads);
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} sec-capex tests passed`);
  process.exit(fail ? 1 : 0);
})();
