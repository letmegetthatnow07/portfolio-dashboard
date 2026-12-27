'use strict';
/**
 * Analytics job: node lib/analytics/run.js   (DRY_RUN=true reads and calculates, saves nothing)
 * Reads : Redis portfolio, watchlist, industry_labels (never writes Redis); daily_metrics, multibagger_results,
 *         predictions, stock_registry, portfolio_transactions, price_history, etf_holdings
 * Writes: price_history, prediction_outcomes, analytics_snapshots, job_runs
 * Logs show counts only: this repository's logs are public.
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
const CFG = require('./config.json');
const S = require('./stats');
const { addDays, sortBars, barOnOrBefore, dailyReturns, splitFactor } = require('./series');
const L = require('./ledger');
const { performance } = require('./performance');
const R = require('./risk');
const O = require('./outcomes');
const { marketData } = require('./market-data');
const { createStore } = require('../evidence-store');
const { createProvider, redact } = require('../provider');
const { isFundLikeRecord } = require('../shared/instrument');
const { classifyDetailed } = require('../industry');
const { sessionDate, nyMinutes } = require('../market-calendar');

const PRICE_KEY = ['symbol', 'date', 'source'];
const upper = s => String(s || '').toUpperCase();
// logs are public: keys are hidden by redact(), and addresses (which carry tickers) are dropped
const hidden = message => redact(message).replace(/https?:\/\/\S+/g, '(address hidden)');

async function run({ store, redis, data, now = Date.now(), dryRun = false, resetOpening = false, maxRequests = CFG.fetch.maxRequestsPerRun, log = console.log }) {
  const session = nyMinutes(now) >= 16 * 60 ? sessionDate(now) : addDays(sessionDate(now), -1);   // last finished New York day
  const stamp = new Date(now).toISOString();
  const problems = [];
  const read = async (table, opts) => {
    const r = await store.query(table, opts);
    if (r.state === 'FAILED') throw new Error(`${table}: ${r.reason}`);   // a failed read must never look like an empty table
    return r.data || [];
  };
  const write = async (label, fn) => {
    if (dryRun) return;
    const r = await fn();
    if (r.state !== 'OK') problems.push(`${label}: ${r.reason}`);
  };
  const json = async key => { const v = await redis.get(key); return v ? JSON.parse(v) : null; };

  const [portfolio, watchlist, labels] = [await json('portfolio'), await json('watchlist'), (await json('industry_labels')) || {}];
  if (!portfolio?.stocks) throw new Error('portfolio list is missing from Redis');
  const stocks = portfolio.stocks.map(s => ({ ...s, symbol: upper(s.symbol) }));
  const live = new Map(stocks.filter(s => Number(s.quantity) > 0).map(s => [s.symbol, Number(s.quantity)]));

  const [predictions, screens, daily, registry, transactions] = [
    await read('predictions'), await read('multibagger_results'), await read('daily_metrics', { orderBy: ['date', 'symbol'] }),
    await read('stock_registry'), await read('portfolio_transactions'),
  ];
  const evals = O.evaluations({ predictions, screens, daily, registry });
  // only the snapshot kinds this job owns (other jobs keep their own in the same table)
  const kept = [];
  for (const kind of new Set(['market_data', 'ledger_opening', ...evals.map(O.entryKind)])) kept.push(...await read('analytics_snapshots', { eq: { kind } }));
  const tracked = new Set([...evals.map(e => e.symbol), ...registry.map(r => r.symbol), ...live.keys(),
    ...(watchlist?.entries || []).map(e => upper(e.symbol)), ...transactions.map(t => t.symbol)].filter(Boolean).map(upper));

  // ── 1. Market data, inside the request budget: benchmarks, then holdings, then everyone else, stalest first ──
  const state = new Map(kept.filter(k => k.kind === 'market_data').map(k => [k.symbol, k.payload]));
  const age = (s, f) => (state.get(s)?.[f] ? S.daysBetween(state.get(s)[f], session) : Infinity);
  const held = [...live.keys()];
  const others = [...tracked].filter(s => !live.has(s) && !CFG.benchmarks.includes(s)).sort((a, b) => age(b, 'barsOn') - age(a, 'barsOn') || a.localeCompare(b));
  const from = addDays(session, -CFG.historyDays);
  const bars = {}, splits = {}, dividends = {};
  let used = 0, fetchFailed = 0, waiting = 0;
  for (const symbol of [...new Set([...CFG.benchmarks, ...held, ...others])]) {
    const important = CFG.benchmarks.includes(symbol) || live.has(symbol);
    const old = state.get(symbol) || {};
    const wantBars = important ? age(symbol, 'barsOn') > 0 : age(symbol, 'barsOn') >= CFG.fetch.refreshAfterDays;
    const wantDividends = age(symbol, 'dividendsOn') >= (important ? CFG.fetch.holdingDividendsAfterDays : CFG.fetch.otherDividendsAfterDays);
    const next = { ...old };
    const cost = (wantBars ? 2 : 0) + (wantDividends ? 1 : 0);      // splits always travel with prices, so both are on one basis
    let fresh = [], failed = false;
    // holdings and benchmarks are never left waiting; the budget limits everyone else
    if (cost && (used + cost <= maxRequests || (important && !dryRun))) {
      used += cost;
      try {
        if (wantDividends) {
          const older = (old.dividends || []).filter(d => d.date < from);       // keep what has left the provider's window
          Object.assign(next, { dividends: [...older, ...await data.dividends(symbol, from)], dividendsOn: session });
        }
        if (wantBars) {
          const newSplits = await data.splits(symbol);
          fresh = await data.bars(symbol, from, session);
          Object.assign(next, { splits: newSplits, barsOn: session });
          await write('price_history', () => (fresh.length ? store.upsert('price_history',
            fresh.map(b => ({ symbol, ...b, adjustment: 'split', source: 'polygon', retrieved_at: stamp })), 'symbol,date,source') : Promise.resolve({ state: 'OK' })));
        }
        await write('market_data', () => store.upsert('analytics_snapshots', [{ kind: 'market_data', symbol, as_of: '1970-01-01T00:00:00Z', payload: next }], 'kind,symbol,as_of'));
      } catch (e) {
        fetchFailed++; fresh = []; failed = true;
        if (important) problems.push(`market data for a holding or benchmark: ${hidden(e.message)}`);
        log(`  a market-data request failed: ${hidden(e.message)}`);
      }
    } else if (cost) waiting++;
    const stored = await read('price_history', { eq: { symbol }, orderBy: PRICE_KEY });
    const saved = failed ? old : next;                                      // never pair old prices with newer splits
    splits[symbol] = (saved.splits || []).filter(x => x.date <= session);
    // rows older than the provider's window cannot be fetched again: apply any split made since they were saved
    const byDate = new Map([...stored.map(b => [b.date, { date: b.date,
      close: Number(b.close) / (b.date < from && b.retrieved_at ? splitFactor(splits[symbol], String(b.retrieved_at).slice(0, 10)) : 1) }]),
    ...fresh.map(b => [b.date, b])]);
    bars[symbol] = sortBars([...byDate.values()]).filter(b => b.date <= session);
    dividends[symbol] = saved.dividends || [];
    state.set(symbol, saved);
  }
  log(`Market data: ${used} requests, ${fetchFailed} failed, ${waiting} name(s) wait for a later run`);

  const calendar = (bars[CFG.benchmarks[0]] || []).map(b => b.date);
  if (!calendar.length) throw new Error(`no prices for the calendar benchmark ${CFG.benchmarks[0]}`);
  const asOfDate = calendar[calendar.length - 1];
  const asOf = `${asOfDate}T00:00:00Z`;
  const save = (kind, payload, at = asOf) => write(kind, () => store.upsert('analytics_snapshots', [{ kind, symbol: null, as_of: at, payload }], 'kind,symbol,as_of'));

  let rates = [], riskFree = [];
  try { rates = await data.fred(CFG.fx.series, from); riskFree = await data.fred(CFG.risk.riskFreeSeries, from); }
  catch (e) { log(`  rates unavailable: ${hidden(e.message)}`); }
  const rateOn = d => barOnOrBefore(rates, d, CFG.fx.maxAgeDays)?.close ?? null;
  const riskFreeOn = d => { const b = barOnOrBefore(riskFree, d, CFG.fx.maxAgeDays); return b ? b.close / 100 / CFG.tradingDaysPerYear : null; };

  // ── 2. Ledger and performance ──
  let opening = kept.filter(k => k.kind === 'ledger_opening').sort((a, b) => Date.parse(a.as_of) - Date.parse(b.as_of)).pop()?.payload || null;
  if (!opening || resetOpening) {
    const positions = [...live].map(([symbol, quantity]) => ({ symbol, quantity, price: barOnOrBefore(bars[symbol] || [], asOfDate, 0)?.close ?? null }));
    if (positions.length && positions.every(p => p.price !== null)) {
      opening = { date: asOfDate, positions };
      await write('ledger_opening', () => store.upsert('analytics_snapshots', [{ kind: 'ledger_opening', symbol: null, as_of: stamp, payload: opening }], 'kind,symbol,as_of'));
      log(`Opening record written for ${positions.length} holding(s)`);
    } else log('Opening record not written: not every holding has a price for the last session yet');
  }

  let perf = { historyState: 'HISTORY_INCOMPLETE', from: null, state: 'MISSING', reason: 'no opening record yet', usd: { xirr: null, twr: null }, inr: { xirr: null, twr: null } };
  let ledger = null;
  if (opening) {
    ledger = L.build({ opening, transactions, splits, dividends, upTo: sessionDate(now), matchDays: CFG.dividendMatchDays });
    const unknown = [...ledger.held.keys()].filter(s => !state.get(s)?.barsOn || !state.get(s)?.dividendsOn);
    const mismatch = L.reconcile(ledger.held, live, CFG.quantityTolerance);
    perf = { ...perf, from: opening.date, asOf: asOfDate, grossOfWithholding: !transactions.some(t => t.type === 'WITHHOLDING') };
    if (mismatch.length || ledger.problems.length) {
      Object.assign(perf, { state: 'UNVERIFIED', reason: 'the trade record does not match the holdings', mismatch, problems: ledger.problems });
    } else if (unknown.length) {
      Object.assign(perf, { state: 'MISSING', reason: `splits and dividends not yet known for ${unknown.length} holding(s)` });
    } else {
      const dates = calendar.filter(d => d >= opening.date);
      const benchmarkIndex = {};
      for (const name of CFG.benchmarks) {
        const returns = dailyReturns(bars[name] || [], dividends[name], calendar);
        let level = 1;
        const index = new Map([[dates[0], 1]]);
        for (const d of dates.slice(1)) { if (!returns.has(d)) break; level *= 1 + returns.get(d); index.set(d, level); }
        benchmarkIndex[name] = index;
      }
      const p = performance({ dates, steps: ledger.steps, flows: ledger.flows, bars, benchmarkIndex, rateOn, cfg: CFG });
      const realised = p.daily || [];
      delete p.daily;
      Object.assign(perf, p, { realised: realised.length >= CFG.risk.minReturns ? {
        state: 'OK', n: realised.length, volatility: S.annualVolatility(realised.map(x => x.r), CFG.tradingDaysPerYear), maxDrawdown: S.maxDrawdown(realised.map(x => x.r)),
      } : { state: 'INSUFFICIENT_HISTORY', n: realised.length } });
    }
    perf.taxTiming = mismatch.length ? [] : L.taxTiming(ledger.lots, sessionDate(now), CFG.longTermMonths);
  }
  await save('performance', perf);

  // ── 3. Risk, concentration, stress on today's holdings ──
  const positions = [], unpriced = [];
  for (const [symbol, quantity] of live) {
    const bar = barOnOrBefore(bars[symbol] || [], asOfDate, CFG.staleCloseDays);
    if (bar) positions.push({ symbol, value: quantity * bar.close }); else unpriced.push(symbol);
  }
  const returns = Object.fromEntries([...live.keys(), ...CFG.benchmarks].map(s => [s, dailyReturns(bars[s] || [], dividends[s], calendar)]));
  const info = new Map(stocks.map(s => [s.symbol, s]));
  const industryOf = symbol => {
    const l = labels[symbol] || {}, s = info.get(symbol) || {};
    const key = classifyDetailed(l.fmpIndustry, l.finnhubIndustry, s.industry, l.fmpSector, s.sector).key;
    return key === 'UNCLASSIFIED' ? null : key;
  };
  const funds = {};
  for (const { symbol } of positions) {
    if (!isFundLikeRecord(info.get(symbol))) continue;
    const rows = await read('etf_holdings', { eq: { etf_symbol: symbol } });
    const latest = rows.reduce((d, r) => (r.as_of > d ? r.as_of : d), '');
    funds[symbol] = latest ? { asOf: latest, rows: rows.filter(r => r.as_of === latest) } : null;
  }
  const risk = R.portfolioRisk({ positions, returns, benchmarks: Object.fromEntries(CFG.benchmarks.map(b => [b, returns[b]])), riskFreeOn, cfg: CFG });
  const marketName = CFG.benchmarks[0];
  const betaOf = symbol => {
    const both = [...returns[symbol].keys()].filter(d => returns[marketName].has(d)).sort().slice(-CFG.risk.windowReturns);
    return both.length < CFG.risk.minReturns ? null : S.beta(both.map(d => returns[symbol].get(d)), both.map(d => returns[marketName].get(d)));
  };
  if (unpriced.length && risk.state === 'OK') risk.state = 'PROVISIONAL';      // part of the portfolio is not in these figures
  await save('risk', { ...risk, unpriced, concentration: R.concentration({ positions, industryOf, funds }), stress: R.stress({ positions, industryOf, betaOf, scenarios: CFG.stress }) });

  // ── 4. Later performance of everything ever evaluated ──
  const benchmarkBars = Object.fromEntries(CFG.benchmarks.map(b => [b, bars[b] || []]));
  const market = { bars, splits, dividends, benchmarkBars, today: asOfDate, staleDays: CFG.staleCloseDays,
    // usable only once prices, splits and dividends are all known; the earlier date is how far they reach together
    fetchedOn: Object.fromEntries([...state].filter(([, v]) => v.barsOn && v.dividendsOn).map(([s, v]) => [s, v.barsOn < v.dividendsOn ? v.barsOn : v.dividendsOn])),
    basisOn: Object.fromEntries([...state].map(([s, v]) => [s, v.barsOn])) };
  const entries = new Map(kept.filter(k => k.kind.startsWith('evaluation_entry:')).map(k => [`${k.kind}|${k.symbol}|${new Date(k.as_of).toISOString()}`, k.payload]));
  const fresh = [];
  for (const e of evals) {
    if (entries.has(O.entryKey(e))) continue;
    const basis = market.fetchedOn[e.symbol] && market.basisOn[e.symbol];
    const entry = basis ? O.entryFor(e, bars, benchmarkBars, basis, CFG.staleCloseDays) : null;
    if (!entry) continue;
    entries.set(O.entryKey(e), entry);
    fresh.push({ kind: O.entryKind(e), symbol: e.symbol, as_of: e.asOf, payload: entry });
  }
  if (fresh.length) await write('entries', () => store.insert('analytics_snapshots', fresh, 'kind,symbol,as_of'));

  const matured = [], predicted = [], other = [];
  for (const e of evals) {
    const entry = entries.get(O.entryKey(e));
    if (!entry) continue;
    for (const months of CFG.outcomes.horizonMonths) {
      const o = O.outcomeFor(e, entry, months, market);
      if (!o) continue;
      matured.push({ type: e.type, symbol: e.symbol, ...o });
      if (e.predictionId !== null) predicted.push({ prediction_id: e.predictionId, horizon_days: Math.round(months * 365.25 / 12), outcome: o });
      else other.push({ kind: `outcome:${e.type}:${e.source}:${months}`, symbol: e.symbol, as_of: e.asOf, payload: o });
    }
  }
  // a matured result is history: insert only, so a later run never rewrites it
  if (predicted.length) await write('prediction_outcomes', () => store.insert('prediction_outcomes', predicted, 'prediction_id,horizon_days'));
  if (other.length) await write('outcomes', () => store.insert('analytics_snapshots', other, 'kind,symbol,as_of'));

  const lines = O.tracking({ evals, entries, registry, market });
  // one row per calendar week (the latest run of the week wins), so the table stays small
  const monday = addDays(asOfDate, -((new Date(asOf).getUTCDay() + 6) % 7));
  await save('tracking', { asOf: asOfDate, names: lines, summary: O.summary(matured, CFG.outcomes.minSample, marketName) }, `${monday}T00:00:00Z`);

  log(`Evaluations: ${evals.length}; entry prices: ${entries.size}; matured results: ${matured.length}; names tracked: ${lines.length}`);
  return { problems, fetchFailed, perf, risk, lines, matured, used };
}

async function main() {
  const dryRun = process.env.DRY_RUN === 'true';
  for (const k of ['REDIS_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'POLYGON_API_KEY']) if (!process.env[k]) throw new Error(`secret ${k} is not set`);
  const { createClient } = require('redis');
  const redis = createClient({ url: process.env.REDIS_URL });
  redis.on('error', e => console.error('Redis:', redact(e.message)));
  await redis.connect();
  const store = createStore();
  const reserve = dryRun ? async () => true : store.reserve;            // a dry run writes nothing, not even the quota counter
  const data = marketData({ provider: createProvider({ reserve }), polygonKey: process.env.POLYGON_API_KEY, fredKey: process.env.FRED_API_KEY });
  const job = dryRun ? null : await store.startRun('analytics');
  try {
    const out = await run({ store, redis, data, dryRun, resetOpening: process.env.RESET_OPENING === 'true',
      maxRequests: dryRun ? CFG.fetch.dryRunRequests : CFG.fetch.maxRequestsPerRun });
    for (const p of out.problems) job?.require({ state: 'FAILED', reason: p }, 'write');
    const done = job ? await job.finish() : { status: 'DRY RUN: nothing was saved', problems: [] };
    console.log(done.status);
    for (const p of done.problems) console.log(`  ${redact(p)}`);
    if (done.status === 'INCOMPLETE') process.exitCode = 1;
  } catch (e) {
    job?.require({ state: 'FAILED', reason: e.message }, 'run');
    await job?.finish();
    throw e;
  } finally { await redis.quit(); }
}

if (require.main === module) main().catch(e => { console.error('FATAL:', redact(e.message)); process.exit(1); });
module.exports = { run };
