'use strict';
/**
 * Hand reconciliation of filed cash flow, read only, for the public list in docs/handoff/share-check-companies.json.
 * For the newest full year it adds the four stored-style quarters and names the annual filing to compare with.
 */
const fs = require('fs'), path = require('path');
const { secGet, getCik } = require('../lib/shared/sec');
const { factRows } = require('../lib/sec/facts');
const config = require('../lib/sec/sec-config.json');
const { figures, series } = require('../lib/sec-figures');
const { redact } = require('../lib/provider');

const ANNUAL = /^(10-K|20-F|40-F)$/;
const bn = v => (v == null ? '-' : (v / 1e9).toFixed(3));

/** Newest annual filing that reports operating cash flow: { end, accession }. */
function latestAnnual(companyfacts) {
  const found = [];
  for (const tags of Object.values(companyfacts?.facts || {})) {
    for (const [tag, body] of Object.entries(tags)) {
      if (!/(NetCashProvidedByUsedIn|CashFlowsFromUsedIn)OperatingActivities/.test(tag)) continue;
      for (const list of Object.values(body.units || {})) {
        for (const x of list) if (ANNUAL.test(x.form) && x.start && (Date.parse(x.end) - Date.parse(x.start)) / 86400000 > 300) found.push({ end: x.end, accession: x.accn, filed: x.filed });
      }
    }
  }
  return found.sort((a, b) => a.end.localeCompare(b.end) || b.filed.localeCompare(a.filed)).pop() || null;
}

/** The year's four quarters from the rows, or null when they are not all there. */
function yearFrom(rows, end) {
  const unit = rows.find(r => r.concept === 'q:ocf')?.unit;
  const out = { unit };
  for (const name of ['ocf', 'capex']) {
    const m = series(rows, `q:${name}`, unit);
    const ends = [...m.keys()].filter(e => e <= end && (Date.parse(end) - Date.parse(e)) / 86400000 < 330).sort();
    out[name] = ends.length === 4 && ends[3] === end ? ends.reduce((s, e) => s + m.get(e), 0) : null;
  }
  return out;
}

async function main() {
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/handoff/share-check-companies.json'), 'utf8')).cashFlow;
  const now = new Date().toISOString(), out = ['### Filed cash flow to compare by hand', '',
    '| Company | Why | Year ending | Operating cash flow (bn) | Capex (bn) | Currency | Trailing year status | Restated periods | Annual filing |', '|---|---|---|---|---|---|---|---|---|'];
  let problems = 0;
  for (const { symbol, why } of list) {
    try {
      const cik = await getCik(symbol);
      if (!cik) { out.push(`| ${symbol} | ${why} | no SEC number found | | | | | | |`); continue; }
      const companyfacts = (await secGet(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { timeout: 30000 })).data;
      const rows = factRows({ companyfacts, symbol, cik, acceptedByAccession: new Map(), asOf: now, config });
      const annual = latestAnnual(companyfacts);
      const year = annual ? yearFrom(rows, annual.end) : {};
      const seen = new Map();
      for (const r of rows) if (r.concept === 'q:ocf') seen.set(r.period_end, new Set([...(seen.get(r.period_end) || []), Number(r.value)]));
      const restated = [...seen.values()].filter(v => v.size > 1).length;
      const link = annual ? `[${annual.accession}](https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${annual.accession.replace(/-/g, '')}/${annual.accession}-index.htm)` : '-';
      out.push(`| ${symbol} | ${why} | ${annual?.end ?? '-'} | ${bn(year.ocf)} | ${bn(year.capex)} | ${year.unit ?? '-'} | ${figures(rows, now).ttm.code} | ${restated} | ${link} |`);
    } catch (e) { problems++; out.push(`| ${symbol} | ${why} | failed: ${redact(e.message)} | | | | | | |`); }
  }
  console.log(out.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.join('\n')}\n`);
  process.exit(problems ? 1 : 0);
}

module.exports = { latestAnnual, yearFrom };
if (require.main === module) main().catch(e => { console.error(redact(e.message)); process.exit(1); });
