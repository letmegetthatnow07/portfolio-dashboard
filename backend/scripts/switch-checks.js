'use strict';
/**
 * Evidence for turning switches on. Changes no score, holding or history; the limiter test adds one row to provider_usage.
 * The repository is public, so only counts are printed, never a symbol from your lists.
 */
const fs = require('fs');
const axios = require('axios');
const { PARAMS } = require('../lib/shared/params');
const { createStore, client } = require('../lib/evidence-store');
const { redact } = require('../lib/provider');
const { series, readSecFigures, verifiedShares } = require('../lib/sec-figures');

const num = v => typeof v === 'number' && Number.isFinite(v);
const wait = ms => new Promise(r => setTimeout(r, ms));

/** Which inputs the provider really sends for one company. */
function fields(m) {
  const flows = num(m.operatingCashFlowTTM) && num(m.capitalExpendituresTTM);
  const margin = num(m.freeCashFlowMarginTTM) || (flows && m.revenueTTM > 0);
  return {
    'ROIC': num(m.roicTTM) || num(m.roiAnnual),
    '3-year revenue growth': num(m.revenueGrowth3Y),
    'Free-cash-flow margin': margin,
    'Free-cash-flow amount': !!m.freeCashFlowTTM || flows || (num(m.freeCashFlowMarginTTM) && m.revenueTTM > 0),
    'Debt / equity': num(m['totalDebt/totalEquityAnnual']) || num(m['totalDebt/totalEquityQuarterly']),
    'Share count change (52WeekShareChange)': num(m['52WeekShareChange']),
  };
}

/** The database must grant the first call of a window and refuse the one over the cap. */
async function limiter(reserve, windowStart) {
  const call = () => reserve({ provider: 'selfcheck', windowStart, n: 1, cap: 1 });
  const first = await call(), second = await call();
  return { ok: first === true && second === false, first, second };
}

/** Longest run of back-to-back quarters that have operating cash flow, capex and revenue, all in one currency. */
function completeQuarters(rows) {
  const [min, max] = PARAMS.layer1.SEC_FIGURES.quarterGapDays;
  let best = 0;
  for (const unit of new Set(rows.filter(r => r.concept === 'q:ocf').map(r => r.unit))) {
    const flows = ['ocf', 'capex', 'revenue'].map(n => series(rows, `q:${n}`, unit));
    const ends = [...flows[0].keys()].filter(e => flows.every(f => f.has(e))).sort();
    let run = 0;
    ends.forEach((e, i) => {
      const days = i ? (Date.parse(e) - Date.parse(ends[i - 1])) / 86400000 : 0;
      run = i && days >= min && days <= max ? run + 1 : 1;
      best = Math.max(best, run);
    });
  }
  return best;
}

async function symbols() {
  const { createClient } = require('redis');
  const redis = createClient({ url: process.env.REDIS_URL });
  redis.on('error', () => {});
  await redis.connect();
  try {
    const [p, w] = [await redis.get('portfolio'), await redis.get('watchlist')];
    return [...new Set([...(JSON.parse(p || '{}').stocks || []), ...(JSON.parse(w || '{}').entries || [])].map(s => s.symbol))];
  } finally { await redis.quit(); }
}

async function main() {
  const out = ['### Switch checks', ''];
  let problems = 0;
  const step = async (title, run) => {
    out.push(`**${title}**`, '');
    try { await run(); } catch (e) { problems++; out.push(`FAILED: ${redact(e.message)}`); }
    out.push('');
  };
  const store = createStore();
  let list = [];

  await step('1. Provider limits on your database', async () => {
    const r = await limiter(createStore(client()).reserve, new Date().toISOString());
    if (!r.ok) problems++;
    out.push(r.ok ? 'PASS: the first call was granted and the call over the cap was refused.' : `FAIL: granted=${r.first}, over the cap=${r.second}.`);
  });

  await step('2. What the data provider sends (funds and ETFs left out)', async () => {
    list = await symbols();
    const counts = {};
    let companies = 0, failed = 0;
    for (const symbol of list) {
      await wait(PARAMS.providers.finnhub.minGapMs || 2500);
      try {
        const m = (await axios.get('https://finnhub.io/api/v1/stock/metric', { params: { symbol, metric: 'all', token: process.env.FINNHUB_API_KEY }, timeout: 8000 })).data?.metric || {};
        if (!num(m.marketCapitalization)) continue;
        companies++;
        for (const [k, has] of Object.entries(fields(m))) counts[k] = (counts[k] || 0) + (has ? 1 : 0);
      } catch (_) { failed++; }
    }
    if (failed) problems++;
    out.push(`${list.length} names checked, ${companies} companies, ${failed} calls failed.`, '', '| Input | Sent for |', '|---|---|',
      ...Object.entries(counts).map(([k, v]) => `| ${k} | ${v} of ${companies} |`));
  });

  await step('3. Complete, back-to-back filed quarters (operating cash flow, capex and revenue)', async () => {
    const need = PARAMS.exitRule.priorFilings + PARAMS.exitRule.confirmFilings;
    const counts = [];
    let unread = 0;
    for (const symbol of list) {
      const r = await store.query('financial_facts', { eq: { symbol } });
      if (r.state === 'FAILED') unread++;
      counts.push(r.state === 'OK' ? completeQuarters(r.data) : 0);
    }
    if (unread) problems++;
    const at = n => counts.filter(c => c >= n).length;
    out.push('| Names with at least | Count |', '|---|---|', ...[1, 4, need, 12, 16].map(n => `| ${n} quarters | ${at(n)} of ${list.length} |`), ...(unread ? ['', `${unread} names could not be read.`] : []));
  });

  await step('4. Share counts from SEC filings (before the split check)', async () => {
    const n = { change: 0, count: 0, sent: 0, agrees: 0 };
    for (const symbol of list) {
      const f = await readSecFigures(store, symbol, new Date().toISOString());
      await wait(PARAMS.providers.finnhub.minGapMs || 2500);
      let profile = null;
      try { profile = Number((await axios.get('https://finnhub.io/api/v1/stock/profile2', { params: { symbol, token: process.env.FINNHUB_API_KEY }, timeout: 8000 })).data?.shareOutstanding) || null; } catch (_) { /* counted as not sent */ }
      if (f.shares) n.change++;
      if (f.shareCount) n.count++;
      if (profile) n.sent++;
      if (verifiedShares(profile, f.shareCount)) n.agrees++;
    }
    out.push('| Share data | Names |', '|---|---|', `| SEC: current filed count | ${n.count} of ${list.length} |`, `| SEC: year-on-year change | ${n.change} of ${list.length} |`,
      `| Finnhub Profile 2: count sent | ${n.sent} of ${list.length} |`, `| Profile 2 agrees with the filed count | ${n.agrees} of ${list.length} |`);
  });

  console.log(out.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.join('\n')}\n`);
  process.exit(problems ? 1 : 0);
}

module.exports = { fields, limiter, completeQuarters };
if (require.main === module) main().catch(e => { console.error(redact(e.message)); process.exit(1); });
