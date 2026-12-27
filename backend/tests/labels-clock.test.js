'use strict';
/** Cached industry labels are reused only while they are trustworthy; the screener keeps one clock. */
const fs = require('fs'), path = require('path');
const mb = require('../lib/multibagger');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
(async () => {
  let industry = 'Technology';
  const real = global.fetch;
  global.fetch = async url => ({ ok: true, status: 200, text: async () => '', json: async () =>
    (String(url).includes('profile2') ? { name: 'T', finnhubIndustry: industry } : String(url).includes('metric') ? { metric: { peTTM: 20, psTTM: 5 } } : []) });
  const AT = '2026-12-26T00:00:00.000Z';
  const entry = { asOf: '2026-12-10T00:00:00.000Z', source: 'FMP', finnhubIndustry: 'Technology', fmpIndustry: 'Semiconductors', fmpSector: 'Tech' };
  const get = known => mb.fetchInputs('T', 'k', null, known, AT);
  let r = await get(entry);
  t(r.labelsReused === true && r.profile.fmpIndustry === 'Semiconductors', 'fresh label reused', r.profile);
  for (const [name, bad] of [['30 days old', { asOf: '2026-11-26T00:00:00.000Z' }], ['dated in the future', { asOf: '2027-01-01T00:00:00.000Z' }], ['unreadable date', { asOf: 'soon' }], ['no source', { source: undefined }]]) {
    r = await get({ ...entry, ...bad });
    t(r.labelsReused === false && !r.profile.fmpIndustry, `${name}: not reused`, r.profile);
  }
  industry = 'Communications';                                   // the company was reclassified
  r = await get(entry);
  t(r.labelsReused === false && !r.profile.fmpIndustry, 'reclassified: old label dropped', r.profile);
  global.fetch = real;

  const code = fs.readFileSync(path.join(__dirname, '../scripts/multibagger-screen.js'), 'utf8');
  const sector = code.slice(code.indexOf('async function ensureSectorFund'), code.indexOf('async function sectorHealthFor'));
  t(sector.length > 500 && !/new Date\(\)|Date\.now\(\)/.test(sector), 'sector history and caches use the run clock');
  t(!/cohort/.test(code.match(/const args = \{[^\n]*/)[0]), 'the trial group does not enter the verdict');
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} labels-clock tests passed`);
  process.exit(fail ? 1 : 0);
})();
