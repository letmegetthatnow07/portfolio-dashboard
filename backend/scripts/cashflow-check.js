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

const DAY = 86400000;
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;

/**
 * Trailing year worked from reported periods only: last full year + this year to date - last year to date.
 * It does not use the rebuilt quarters, so the two can be compared. null = the filings do not give all three.
 */
function reportedTtm(companyfacts, tags) {
  const perTag = tags.map(full => {
    const [taxonomy, tag] = full.split(':'), latest = new Map();
    for (const x of companyfacts?.facts?.[taxonomy]?.[tag]?.units?.USD || []) {
      if (!x.start) continue;
      const key = `${x.start}|${x.end}`;
      if (!latest.has(key) || latest.get(key).filed < x.filed) latest.set(key, x);
    }
    return latest;
  });
  // a company may change tag between filings: fill each period from the first tag that has it, as the ingest does
  const merged = new Map();
  for (const m of perTag) for (const [key, x] of m) if (!merged.has(key)) merged.set(key, x);
  let best = null;
  for (const map of [...perTag, merged]) {
    const all = [...map.values()];
    const year = all.filter(x => days(x.start, x.end) > 300 && days(x.start, x.end) < 380).sort((a, b) => a.end.localeCompare(b.end)).pop();
    if (!year) continue;
    const now = all.filter(x => days(year.end, x.start) >= 0 && days(year.end, x.start) < 10 && days(x.start, x.end) < 300).sort((a, b) => a.end.localeCompare(b.end)).pop();
    let found = { end: year.end, value: year.val };
    if (now) {
      const before = all.find(x => Math.abs(days(x.end, now.end) - 365) <= 20 && Math.abs(days(x.start, x.end) - days(now.start, now.end)) <= 20);
      found = { end: now.end, value: before ? year.val + now.val - before.val : null };
    }
    // newest end wins; at the same end, a complete figure beats an incomplete one
    if (!best || found.end > best.end || (found.end === best.end && best.value == null)) best = found;
  }
  return best;
}

/** The last four stored-style quarters ending on a date. */
function quarterSum(rows, name, end) {
  const unit = rows.find(r => r.concept === 'q:ocf')?.unit;
  const m = series(rows, `q:${name}`, unit);
  const ends = [...m.keys()].filter(e => e <= end).sort().slice(-4);
  return ends.length === 4 && ends[3] === end && days(ends[0], end) < 330 ? ends.reduce((s, e) => s + m.get(e), 0) : null;
}

const same = (a, b) => (a == null || b == null ? 'cannot compare' : Math.abs(a - b) <= Math.max(1e6, Math.abs(a) * 0.001) ? 'match' : 'DIFFERENT');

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
  // names typed into "Run workflow" are checked instead of the file's list, so none has to be committed
  const typed = String(process.env.SYMBOLS || '').split(',').map(x => x.trim().toUpperCase()).filter(x => /^[A-Z.-]{1,8}$/.test(x));
  const list = typed.length ? typed.map(symbol => ({ symbol, why: 'chosen by hand' }))
    : JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/handoff/share-check-companies.json'), 'utf8')).cashFlow;
  const trailing = ['', '### Trailing year: reported periods against the four stored quarters (USD bn)', '',
    '| Company | Year to | Operating cash, reported | Operating cash, quarters | Result | Capex, reported | Capex, quarters | Result |', '|---|---|---|---|---|---|---|---|'];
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
      const ocf = reportedTtm(companyfacts, config.quarterly.ocf), capex = reportedTtm(companyfacts, config.quarterly.capex);
      const q = ocf ? { ocf: quarterSum(rows, 'ocf', ocf.end), capex: quarterSum(rows, 'capex', ocf.end) } : {};
      const paid = capex && capex.end === ocf?.end ? capex.value : null;
      trailing.push(`| ${symbol} | ${ocf?.end ?? '-'} | ${bn(ocf?.value)} | ${bn(q.ocf)} | ${same(ocf?.value, q.ocf)} | ${bn(paid)} | ${bn(q.capex)} | ${same(paid, q.capex)} |`);
      const year = annual ? yearFrom(rows, annual.end) : {};
      const seen = new Map();
      for (const r of rows) if (r.concept === 'q:ocf') seen.set(r.period_end, new Set([...(seen.get(r.period_end) || []), Number(r.value)]));
      const restated = [...seen.values()].filter(v => v.size > 1).length;
      const link = annual ? `[${annual.accession}](https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${annual.accession.replace(/-/g, '')}/${annual.accession}-index.htm)` : '-';
      out.push(`| ${symbol} | ${why} | ${annual?.end ?? '-'} | ${bn(year.ocf)} | ${bn(year.capex)} | ${year.unit ?? '-'} | ${figures(rows, now).ttm.code} | ${restated} | ${link} |`);
    } catch (e) { problems++; out.push(`| ${symbol} | ${why} | failed: ${redact(e.message)} | | | | | | |`); }
  }
  out.push(...trailing);
  console.log(out.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.join('\n')}\n`);
  process.exit(problems ? 1 : 0);
}

module.exports = { latestAnnual, yearFrom, reportedTtm, quarterSum };
if (require.main === module) main().catch(e => { console.error(redact(e.message)); process.exit(1); });
