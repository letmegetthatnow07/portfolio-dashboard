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
const { readFiledFacts } = require('../lib/filed-facts');
const { getRetrying } = require('./shock-check');   // another check may be using the price provider at the same time
const { series, readSecFigures, verifiedShares, sharesNetOfSplits } = require('../lib/sec-figures');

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

/** Every tracked name with where it is listed. The screener's candidates are the watchlist and the holdings. */
function universe(portfolio, watchlist, screen) {
  const held = new Set((portfolio?.stocks || []).map(s => s.symbol));
  const watched = new Set((watchlist?.entries || []).map(s => s.symbol));
  const screened = new Set([...Object.keys(screen?.portfolio || {}), ...Object.keys(screen?.watchlist || {})]);
  const all = [...new Set([...held, ...watched, ...screened])].filter(Boolean);
  return {
    all,
    counts: {
      'Holdings': held.size, 'Watchlist': watched.size, 'In both': [...held].filter(s => watched.has(s)).length,
      'Screener results': screened.size, 'Only in screener results': [...screened].filter(s => !held.has(s) && !watched.has(s)).length,
      'Unique names checked': all.length,
    },
  };
}

async function symbols() {
  const { createClient } = require('redis');
  const redis = createClient({ url: process.env.REDIS_URL });
  redis.on('error', () => {});
  await redis.connect();
  try {
    const read = async key => JSON.parse((await redis.get(key)) || '{}');
    return universe(await read('portfolio'), await read('watchlist'), await read('multibagger_screen'));
  } finally { await redis.quit(); }
}

const tally = list => list.reduce((c, k) => ({ ...c, [k]: (c[k] || 0) + 1 }), {});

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
    const u = await symbols();
    list = u.all;
    out.push('| Source | Names |', '|---|---|', ...Object.entries(u.counts).map(([k, v]) => `| ${k} | ${v} |`), '');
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
      const r = await readFiledFacts(store, symbol);
      if (r.state === 'FAILED') unread++;
      counts.push(r.state === 'OK' ? completeQuarters(r.data) : 0);
    }
    if (unread) problems++;
    const at = n => counts.filter(c => c >= n).length;
    out.push('| Names with at least | Count |', '|---|---|', ...[1, 4, need, 12, 16].map(n => `| ${n} quarters | ${at(n)} of ${list.length} |`), ...(unread ? ['', `${unread} names could not be read.`] : []));
  });

  await step('4. Final usable figures from SEC filings', async () => {
    const n = { count: 0, raw: 0, sent: 0, agrees: 0 }, share = [], cash = [];
    for (const symbol of list) {
      const f = await readSecFigures(store, symbol, new Date().toISOString());
      cash.push(f.ttm.code);
      await wait(PARAMS.providers.finnhub.minGapMs || 2500);
      let profile = null;
      try { profile = Number((await axios.get('https://finnhub.io/api/v1/stock/profile2', { params: { symbol, token: process.env.FINNHUB_API_KEY }, timeout: 8000 })).data?.shareOutstanding) || null; } catch (_) { /* counted as not sent */ }
      if (f.shareCount) n.count++;
      if (profile) n.sent++;
      if (verifiedShares(profile, f.shareCount)) n.agrees++;
      if (!f.shares) { share.push(f.sharesReason === 'conflict' ? 'unknown: tags conflict' : `unknown: SEC data ${f.sharesReason}`); continue; }
      n.raw++;
      await wait(PARAMS.providers.polygon.minGapMs);
      let splits = null;
      try { splits = (await getRetrying('https://api.polygon.io/v3/reference/splits', { params: { ticker: symbol, 'execution_date.gt': f.shares.from, 'execution_date.lte': f.shares.to, apiKey: process.env.POLYGON_API_KEY }, timeout: 8000 })).data?.results ?? null; }
      catch (_) { splits = null; }
      share.push(!splits ? 'unknown: split check failed' : sharesNetOfSplits(f.shares, splits) == null ? 'unknown: change too large to trust' : 'verified');
    }
    // a check that could not run is a failed run, not a green one
    const failed = share.filter(x => x === 'unknown: split check failed').length;
    if (failed) { problems++; out.push(`FAILED: the split history could not be read for ${failed} names.`, ''); }
    const rows = o => Object.entries(o).map(([k, v]) => `| ${k} | ${v} of ${list.length} |`);
    out.push('| Share data | Names |', '|---|---|', ...rows({ 'SEC current count': n.count, 'SEC raw year-on-year change': n.raw, 'Profile 2 count sent': n.sent, 'Profile 2 agrees with the filing': n.agrees }),
      ...rows(tally(share).verified === undefined ? { 'Change after split check: verified': 0 } : {}), ...rows(Object.fromEntries(Object.entries(tally(share)).map(([k, v]) => [`Change after split check: ${k}`, v]))), '',
      '| Trailing-year cash flow (what secCashFlow would use) | Names |', '|---|---|', ...rows(tally(cash)));
  });

  console.log(out.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.join('\n')}\n`);
  process.exit(problems ? 1 : 0);
}

module.exports = { fields, limiter, completeQuarters, universe };
if (require.main === module) main().catch(e => { console.error(redact(e.message)); process.exit(1); });
