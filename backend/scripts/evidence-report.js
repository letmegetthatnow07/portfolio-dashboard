'use strict';
/**
 * On-demand report of SEC facts per company. Writes ONLY to the run summary: no database, no Redis, no scores.
 * SYMBOLS="LLY,GOOG" picks companies; blank = those in the latest day of data/score_history.csv.
 */
const fs = require('fs');
const path = require('path');
const { secGet, getCik } = require('../lib/shared/sec');
const { loadForm4 } = require('../lib/sec/form4');
const E = require('../lib/sec/evidence');
const { peerComparison } = require('../lib/sec/peers');
const peerCache = new Map();

function symbolsToCheck(env, csv) {
  const typed = (env || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
  if (typed.length) return typed;
  const rows = csv.split('\n').map(l => l.split(',')).filter(c => /^\d{4}-\d\d-\d\d$/.test(c[0]));
  const last = rows.reduce((a, c) => (c[0] > a ? c[0] : a), '');
  return [...new Set(rows.filter(c => c[0] === last).map(c => c[1]))];
}

const pct = v => (v == null ? '-' : `${(100 * v).toFixed(1)}%`);
const bn = v => `$${(v / 1e9).toFixed(2)}bn`;
const why = e => (e.response?.status ? `SEC answered ${e.response.status}` : e.message);

async function report(symbol, asOf, { get = secGet, cikOf = getCik, cache = peerCache, minPeers } = {}) {
  const lines = [`### ${symbol}`];
  const cik = await cikOf(symbol);
  if (!cik) return lines.concat('- No SEC company number (normal for some funds).').join('\n');

  let facts = null, filings = null, submissions = null;
  try {
    submissions = (await get(`https://data.sec.gov/submissions/CIK${cik}.json`, { timeout: 20000 })).data;
    facts = (await get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { timeout: 30000 })).data;
  } catch (e) { return lines.concat(`- Filings could not be read: ${why(e)}`).join('\n'); }

  const fit = E.applicability(submissions.sic);
  lines.push(`- Industry: ${submissions.sicDescription || 'unknown'} (SIC ${submissions.sic || '-'}). Operating-company formulas: **${fit}**`);
  if (fit !== 'APPLICABLE') return lines.join('\n');

  const b = E.businessFacts(facts, asOf);
  if (b.state !== 'OK') return lines.concat(`- ${b.reason}`).join('\n');
  const c = b.cash;
  lines.push(c.state === 'OK'
    ? `- Cash, 12 months to ${c.periodEnd}: operating ${bn(c.ocf)}, capital spending ${bn(c.capex)}, free ${bn(c.fcf)}, revenue ${bn(c.revenue)}`
    : `- Cash flow: ${c.reason}`);
  if (c.state === 'OK') lines.push(`- Capital spending field: ${c.capexField}${c.capexYtd != null ? `; year to date ${bn(c.capexYtd)}` : ''}${c.capexFallback ? ' (**fallback field: check it against the filing**)' : ''}`);
  if (b.margins) lines.push(`- Operating cash margin ${pct(b.margins.ocf)} (year earlier ${pct(b.marginsYearAgo?.ocf)}); free cash margin ${pct(b.margins.fcf)} (year earlier ${pct(b.marginsYearAgo?.fcf)})`);
  lines.push(`- Gross margin ${pct(b.grossMargin?.value)} (year earlier ${pct(b.grossMarginYearAgo?.value)}). No score: it needs comparable companies first.`);
  lines.push(`- Diluted share count change in a year: ${pct(b.dilution?.change)}`);
  try {
    const p = await peerComparison({ cik, sic: submissions.sic, asOf }, { get, cache, ...(minPeers ? { minPeers } : {}) });
    const row = (name, x) => `| ${name} | ${pct(x.own)} | ${pct(x.q1)} | ${pct(x.median)} | ${pct(x.q3)} | ${x.percentile ?? '-'} | ${x.count} |`;
    if (p.state !== 'OK') lines.push(`- Comparison group (same industry code): ${p.state}, ${p.reason}${p.count != null ? ` (found ${p.count})` : ''}`);
    else lines.push('', `Comparison with other SIC ${submissions.sic} filers, quarter ${p.quarter} (trial: nothing scores it yet)`, '',
      '| Measure | This company | Lower quarter | Middle | Upper quarter | Percentile | Peers |', '|---|---|---|---|---|---|---|',
      row('Revenue growth on a year earlier', p.growth), ...(p.margin ? [row('Gross margin', p.margin)] : []), '');
  } catch (e) { lines.push(`- Comparison group: not available (${why(e)})`); }

  try {
    const since = new Date(Date.parse(asOf) - 4 * 183 * 86400000).toISOString().slice(0, 10);
    ({ filings } = await loadForm4(cik, since, { get, maxFilings: 4000 }));
  } catch (e) { return lines.concat(`- Insider filings: not available (${why(e)}). This is missing data, not "no activity".`).join('\n'); }
  const w = E.insiderWindows(filings, b.shares, asOf);
  const buys = filings.flatMap(f => f.rows).filter(r => r.code === 'P' && Date.parse(asOf) - Date.parse(r.date) < 183 * 86400000).length;
  lines.push(`- Insiders: ${filings.length} filings in 24 months; ${buys} buy rows in the last 6 months`);
  if (w.state !== 'OK') lines.push(`- Unusual-selling flag: unknown (${w.reason})`);
  else {
    lines.push('', '| Six months to | Officers and directors, no plan indicated (% of shares) | Officers and directors, pre-planned | 10% holders | Sale rows |', '|---|---|---|---|---|',
      ...w.windows.map(x => `| ${x.to} | ${(100 * x.noPlan).toFixed(3)}% | ${(100 * x.planned).toFixed(3)}% | ${(100 * x.holders).toFixed(3)}% | ${x.rows} |`), '',
      `- Unusual selling: **${w.unusual ? 'YES (a flag to look at, not a score)' : 'no'}**`);
  }
  return lines.join('\n');
}

async function main() {
  const asOf = new Date().toISOString().slice(0, 10);
  const csv = fs.readFileSync(path.join(__dirname, '../data/score_history.csv'), 'utf8');
  const out = text => { console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`); };
  out(`## SEC evidence report, ${asOf} (information only: no score or signal uses it)`);
  for (const symbol of symbolsToCheck(process.env.SYMBOLS, csv)) {
    try { out(await report(symbol, asOf)); }               // written as each company finishes
    catch (e) { out(`### ${symbol}\n- Failed: ${why(e)}`); }
  }
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { report, symbolsToCheck };
