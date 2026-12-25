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
const bn = v => `${v < 0 ? '-' : ''}USD ${(Math.abs(v) / 1e9).toFixed(2)}bn`;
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
  lines.push(`- Gross margin, 12 months ${pct(b.grossMargin?.value)} (year earlier ${pct(b.grossMarginYearAgo?.value)}). No score: it needs comparable companies first.`);
  lines.push(`- Diluted share count change in a year: ${pct(b.dilution?.change)}`);
  try {
    const p = await peerComparison({ cik, sic: submissions.sic, asOf }, { get, cache, ...(minPeers ? { minPeers } : {}) });
    const row = (name, x) => `| ${name} | ${pct(x.own)} | ${pct(x.q1)} | ${pct(x.median)} | ${pct(x.q3)} | ${x.percentile ?? '-'} | ${x.count} |`;
    if (p.state !== 'OK') lines.push(`- Comparison group (same industry code): ${p.state}, ${p.reason}${p.count != null ? ` (found ${p.count})` : ''}`);
    else lines.push('', `Comparison with other SIC ${submissions.sic} filers, quarter ${p.quarter} (trial: nothing scores it yet)`, '',
      '| Measure | This company | Lower quarter | Middle | Upper quarter | Percentile | Peers |', '|---|---|---|---|---|---|---|',
      row('Revenue growth on a year earlier', p.growth), ...(p.margin ? [row('Gross margin, that quarter', p.margin)] : []),
      ...(p.sameSize ? [row(`Revenue growth, ${p.sameSize.half} half by size`, p.sameSize.growth), ...(p.sameSize.margin ? [row(`Gross margin, ${p.sameSize.half} half by size`, p.sameSize.margin)] : [])] : []), '',
      `- Revenue fields in the group: ${Object.entries(p.fields).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  } catch (e) { lines.push(`- Comparison group: not available (${why(e)})`); }

  const r = b.resilience, money = x => (x ? bn(x.val) : 'not reported'), times = v => (v == null ? '-' : v < 0 ? 'operating loss' : `${v.toFixed(1)}x`);
  lines.push(`- Balance sheet: cash ${money(r.cash)}, short-term investments ${money(r.shortInvestments)}; debt due within a year ${money(r.debtDueSoon)}, longer-term debt ${money(r.debtLong)}, lease liabilities ${money(r.leases)}`);
  if (r.seen) lines.push(`- Not found above; related fields this company does file: ${r.seen}`);
  lines.push(`- Current assets to current liabilities ${times(r.currentRatio)}; operating profit to interest cost ${times(r.interestCover)}`);
  lines.push(`- Stock-based pay: ${pct(r.sbcOfRevenue)} of revenue, ${pct(r.sbcOfOcf)} of operating cash`);
  lines.push(`- Change in a year: revenue ${pct(r.revenueChange)}, receivables ${pct(r.receivablesChange)}, inventory ${pct(r.inventoryChange)}`);

  try {
    const since = new Date(Date.parse(asOf) - 4 * 183 * 86400000).toISOString().slice(0, 10);
    ({ filings } = await loadForm4(cik, since, { get, maxFilings: 4000 }));
  } catch (e) { return lines.concat(`- Insider filings: not available (${why(e)}). This is missing data, not "no activity".`).join('\n'); }
  const w = E.insiderWindows(filings, b.shares, asOf, b.outstanding);
  const buys = filings.flatMap(f => f.rows).filter(r => r.code === 'P' && Date.parse(asOf) - Date.parse(r.date) < 183 * 86400000).length;
  lines.push(`- Insiders: ${filings.length} filings in 24 months; ${buys} buy rows in the last 6 months`);
  if (w.state !== 'OK') lines.push(`- Insider selling comparison: unknown (${w.reason})`);
  else {
    const n = v => Math.round(v).toLocaleString('en-US');
    lines.push('', '| Six months to | Officers/directors, no plan indicated (shares) | As % of shares outstanding | Sellers | Pre-planned (shares) | 10% holders (shares) |', '|---|---|---|---|---|---|',
      ...w.windows.map(x => `| ${x.to} | ${n(x.noPlan)} | ${x.pct == null ? 'unknown' : `${(100 * x.pct).toFixed(3)}%`} | ${x.sellers} | ${n(x.planned)} | ${n(x.holders)} |`), '',
      `- Latest six months is the highest of the four: **${w.latestIsHighest ? 'yes' : 'no'}**${w.latestIsHighest && w.timesPreviousHigh ? ` (${w.timesPreviousHigh.toFixed(1)} times the next highest)` : ''}. A fact, not a warning: no size test is applied.`);
  }
  return lines.join('\n');
}

/** What was NOT assessed, so a short report never looks like a complete one. */
function coverage(done) {
  const where = test => done.filter(([, t]) => test.test(t)).map(([s]) => s);
  const row = (name, list) => `| ${name} | ${list.length} | ${list.join(', ') || '-'} |`;
  return ['### Coverage', '', '| | Count | Which |', '|---|---|---|', row('Examined', done.map(d => d[0])),
    row('No SEC company number', where(/No SEC company number/)), row('Operating formulas not applicable or unknown', where(/formulas: \*\*(NOT_APPLICABLE|UNKNOWN)/)),
    row('Cash flow not usable', where(/- Cash flow:|no US-GAAP facts/)), row('No comparison group', where(/Comparison group/)),
    row('Insider comparison unknown', where(/Insider selling comparison: unknown|Insider filings: not available/)), row('Cash or short-term investments not found', where(/(cash|short-term investments) not reported/)), row('Failed to read', where(/could not be read|- Failed:/))].join('\n');
}

async function main() {
  const asOf = new Date().toISOString().slice(0, 10);
  const csv = fs.readFileSync(path.join(__dirname, '../data/score_history.csv'), 'utf8');
  const out = text => { console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`); };
  out(`## SEC evidence report, ${asOf} (information only: no score or signal uses it)`);
  const done = [];
  for (const symbol of symbolsToCheck(process.env.SYMBOLS, csv)) {
    let text;
    try { text = await report(symbol, asOf); }
    catch (e) { text = `### ${symbol}\n- Failed: ${why(e)}`; }
    out(text);                                              // written as each company finishes
    done.push([symbol, text]);
  }
  out(coverage(done));
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { report, symbolsToCheck, coverage };
