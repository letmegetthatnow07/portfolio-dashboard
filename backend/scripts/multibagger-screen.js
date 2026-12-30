#!/usr/bin/env node
'use strict';
/**
 * MULTIBAGGER SCREEN RUNNER — runs after the EOD master run (or manually).
 * (The methodology/formulas live in backend/lib/multibagger.js.)
 *
 *   npm run multibagger                    # portfolio stocks that are DUE + pending/stale watchlist
 *   npm run multibagger -- --force         # re-screen everything (ignores cadence and caches)
 *   npm run multibagger -- --only=CRWD     # one symbol
 *   npm run multibagger -- --watchlist-only  # only pending/stale watchlist stocks (what the Screener 'Run' button triggers on GitHub)
 *   npm run multibagger -- --estimates=CRWD  # DIAGNOSTIC: show FMP analyst-estimate fields + how they parse (no writes)
 *
 * CADENCE: the portfolio thesis check runs every 15 days per stock (MB_REFRESH_DAYS to change; the quality check itself is DAILY in daily-update.js). A stock is re-checked sooner when
 *   - the old quality engine turned bearish (TRIM_25 / SELL / REDUCE), a critical 8-K appeared, or the score dropped sharply
 *   - a new earnings or filing analysis landed since the last check
 *   - its last result is stale or missing
 * Everything the check uses is already gathered by the daily pipeline (quality score, filing + earnings analysis, 8-K).
 *
 * Reads : Redis portfolio, watchlist, earnings_event_*, sector_health, sector_fundamentals
 * Calls : Finnhub (2/stock + 5/sector/week), FMP estimates (1/stock), Polygon then FMP for sector ETF + timing bars
 * Writes: Redis multibagger_screen, watchlist (statuses), sector_health, sector_fundamentals
 * ETFs are skipped: this screen is for individual operating companies only.
 */
const { getCik, secGet } = require('../lib/shared/sec');
const { peerComparison } = require('../lib/sec/peers');
const { PARAMS } = require('../lib/shared/params');
const fs = require('fs');
const { createTransport } = require('../lib/screen-transport');
const { readFiledFacts } = require('../lib/filed-facts');
const transport = createTransport();
const FX = require('../../config/fx.json');
const { evaluateThesis, salesEvidence } = require('../lib/thesis');
const { createStore } = require('../lib/evidence-store');
const COHORT_BUDGET_MS = 10 * 60000;
const MIN_VALID_PEERS = 4;
const HISTORY_PENDING_MAX = 300;                               // newest results kept while Supabase is unavailable                                        // plan, Stage 1: fewer comparable companies means unknown
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const { createClient } = require('redis');
const mb = require('../lib/multibagger');
mb.setTransport(transport.request);                 // every limited-provider call is paced and counted
const store = require('../lib/mb-store');
const { isFundLikeRecord } = require('../lib/shared/instrument');
const ci = require('../lib/ci-report');

const SLEEP_MS = 2500;                        // 2 Finnhub calls/stock => ~48 calls/min (free limit 60)
const POLY_SLEEP_MS = 13000;                  // Polygon free tier: 5 calls/min
const WATCHLIST_MAX = Number(process.env.WATCHLIST_MAX_PER_RUN) || 60;
const TIMING_MAX = 8;                         // entry-timing overlays per run (price-bar calls)
const PRICE_MAX_AGE_MS = 7 * 86400000;        // a sector price leg older than this is dropped, never carried forward
const args = process.argv.slice(2);
const FORCE = args.includes('--force') || process.env.FORCE_RUN === 'true';
const ONLY = (args.find(a => a.startsWith('--only=')) || '').split('=')[1]?.toUpperCase() || null;
const WATCHLIST_ONLY = args.includes('--watchlist-only');
const DIAG = (args.find(a => a.startsWith('--estimates=')) || '').split('=')[1]?.toUpperCase() || null;
const DAY = 86400000;
const runFailures = [];
const parse = raw => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

// ── Diagnostic: confirm the FMP field names/analyst counts the parser relies on ──────────
async function diagnoseEstimates(sym) {
  const key = process.env.FMP_API_KEY;
  if (!key) { console.error('FMP_API_KEY missing'); process.exit(1); }
  const urls = [
    `https://financialmodelingprep.com/stable/analyst-estimates?symbol=${sym}&period=annual&limit=10&apikey=${key}`,
    `https://financialmodelingprep.com/api/v3/analyst-estimates/${sym}?limit=10&apikey=${key}`,
  ];
  for (const url of urls) {
    const label = url.includes('/stable/') ? 'stable' : 'v3';
    try {
      const res = await transport.request(url, { signal: AbortSignal.timeout(10000) });
      console.log(`[${label}] HTTP ${res.status}`);
      if (!res.ok) continue;
      const rows = await res.json();
      if (!Array.isArray(rows) || !rows.length) { console.log(`[${label}] empty`); continue; }
      console.log(`[${label}] ${rows.length} rows; keys: ${Object.keys(rows[0]).join(', ')}`);
      rows.slice(0, 6).forEach(r => console.log(`   ${r.date}  rev=${r.revenueAvg ?? r.estimatedRevenueAvg}  eps=${r.epsAvg ?? r.estimatedEpsAvg}  nRev=${r.numAnalystsRevenue ?? r.numberAnalystEstimatedRevenue ?? '—'}  nEps=${r.numAnalystsEps ?? r.numberAnalystsEstimatedEps ?? r.numberAnalystEstimatedEps ?? '—'}`));
      console.log(`[${label}] parsed:`, JSON.stringify(mb.parseEstimates(rows)));
      break;
    } catch (e) { console.log(`[${label}] failed: ${e.message}`); }
  }
  // Finnhub side: which debt/equity field exists, and which unit did we conclude?
  const token = process.env.FINNHUB_API_KEY;
  if (!token) { console.log('FINNHUB_API_KEY missing: skipping the debt/equity check'); return; }
  try {
    const m = (await mb.finnhub('/stock/metric', { symbol: sym, metric: 'all' }, token))?.metric || {};
    const profile = await mb.finnhub('/stock/profile2', { symbol: sym }, token).catch(() => ({}));
    const pick = ['totalDebt/totalEquityAnnual', 'longTermDebt/equityAnnual', 'totalDebtAnnual', 'cashAndEquivalentsAnnual', 'bookValuePerShareAnnual', 'netInterestCoverageTTM', 'peTTM', 'forwardPE', 'marketCapitalization'];
    console.log('[finnhub] raw fields:', JSON.stringify(Object.fromEntries(pick.map(k => [k, m[k] ?? null]))), 'shares:', profile?.shareOutstanding ?? null);
    console.log('[finnhub] debt/equity decision:', JSON.stringify(mb.readDebtToEquity(m, profile)));
  } catch (e) { console.log(`[finnhub] failed: ${e.message}`); }
}

// Prints the inputs the screen saw and the reason it gave (use it for any ticker that shows NO DATA / FAIL unexpectedly).
async function diagnoseWhy(sym) {
  try {
    const inputs = await mb.fetchInputs(sym, process.env.FINNHUB_API_KEY, process.env.FMP_API_KEY || null);
    const m = inputs.metric;
    const keep = ['marketCapitalization', 'peTTM', 'forwardPE', 'psTTM', 'revenuePerShareTTM', 'revenueGrowth3Y', 'revenueGrowthTTMYoy', 'epsGrowth3Y', 'netProfitMarginTTM', 'roicTTM'];
    console.log('[why] inputs:', JSON.stringify(Object.fromEntries(keep.map(k => [k, m[k] ?? null]))), '| valuation source:', m._valuationSource || 'finnhub', '| metric keys:', Object.keys(m).length);
    console.log('[why] labels:', JSON.stringify({ finnhub: inputs.profile.finnhubIndustry || null, fmpIndustry: inputs.profile.fmpIndustry || null, fmpSector: inputs.profile.fmpSector || null }));
    const r = mb.screen({ symbol: sym, ...inputs, source: 'watchlist', held: false });
    console.log(`[why] ${sym}: status=${r.status} verdict=${r.verdict} code=${r.noDataCode || '-'} industry=${r.industry ? r.industry.label : '-'}`);
    console.log('[why] reason:', (r.reasons || [])[0] || '-');
  } catch (e) { console.log('[why] failed:', e.message); }
}

// Old-engine / event triggers that pull a portfolio re-check forward
const BEARISH = new Set(['TRIM_25', 'SELL', 'REDUCE', 'WATCH', 'IDIOSYNCRATIC_DECAY']);
function eventTrigger(stock, prev, earnings, filing, surprises) {
  const since = Date.parse(prev?.asOf ?? '');
  if (!Number.isFinite(since)) return true;                    // corrupted or missing timestamp: re-screen
  if (stock.event_8k_hint === 'critical' || stock.sharp_score_drop === true) return true;
  const qs = stock.quality_signal ?? stock.signal;
  if (BEARISH.has(qs) && prev?.qualitySignal !== qs) return true;   // new caution state since the last check
  const newer = t => { const v = Date.parse(t ?? ''); return Number.isFinite(v) && v > since; };
  const lastReport = (surprises?.quarters || []).map(q => q?.date).filter(d => Number.isFinite(Date.parse(d ?? ''))).sort().pop();   // a NEW reported quarter, not the nightly refresh
  const sig = mb.earningsSignature(surprises);
  if (sig && prev?.earningsSig !== undefined && sig !== prev.earningsSig) return true;   // actuals filled in late or revised
  return newer(earnings?.processedAt) || newer(filing?.processedAt) || newer(lastReport);
}

// A failed run must not erase a confirmed state, leave a buy signal standing, or keep a stale PASS forever (30-day expiry).
function markStale(prev, held, reason, source) {
  return mb.preserveOrExpire(prev, held, reason, { symbol: prev.symbol, name: prev.name, source, asOf: new Date().toISOString() });
}

async function main() {
  const runStart = Date.now();
  if (DIAG) { await diagnoseEstimates(DIAG); await diagnoseWhy(DIAG); process.exit(0); }

  const token = process.env.FINNHUB_API_KEY;
  if (!token) { console.error('FINNHUB_API_KEY missing'); process.exit(1); }
  const fmpKey = process.env.FMP_API_KEY || null, polyKey = process.env.POLYGON_API_KEY || null;
  const barKeys = { polyKey, fmpKey };

  const redis = createClient({ url: process.env.REDIS_URL });
  redis.on('error', e => console.error('Redis:', e.message));
  await redis.connect();

  const blob = parse(await redis.get(mb.KEY)) || mb.emptyBlob();
  const portfolio = parse(await redis.get('portfolio')) || { stocks: [] };
  const sectorCache = parse(await redis.get('sector_health')) || { data: {} };
  const sectorFund = parse(await redis.get('sector_fundamentals')) || { data: {} };
  const sectorData = {};
  const marketShock = (portfolio.stocks || []).map(x => x.shock).find(x => x?.active && x.type === 'MARKET') || null;
  sectorData._marketShock = sectorCache.data._marketShock = marketShock ? { ...marketShock, asOf: RUN_AT } : null;
  let spyBars = null, timingLeft = TIMING_MAX;
  const RUN_AT = new Date().toISOString();                       // one clock for the whole run
  const labels = parse(await redis.get('industry_labels')) || {};

  // Sector FUNDAMENTAL leg: median growth of representative constituents (weekly).
  // History gets one entry per refresh (>= 7 days apart by construction) and feeds the repeated-reading rule for BROKEN.
  async function ensureSectorFund(etf, members = mb.constituentsFor(etf), cacheKey = etf) {
    const fc = sectorFund.data[cacheKey];
    const group = [...members].sort().join();                  // which companies the reading was built from
    if (fc && fc.group === group && Date.parse(RUN_AT) - new Date(fc.asOf).getTime() < 7 * DAY) return fc.assessment;
    const metrics = [];
    for (const sym of members) {
      try { const j = await mb.finnhub('/stock/metric', { symbol: sym, metric: 'all' }, token); if (j?.metric) metrics.push(j.metric); } catch (e) { console.warn(`  sector ${etf}/${sym}: ${e.message}`); }
      await mb.sleep(1300);
    }
    const history = fc?.history || [...(sectorFund.data[etf]?.history || [])];   // a new own-excluded group keeps the group's past readings
    const assessment = mb.assessSectorFundamentals(metrics, history, { cyclical: mb.isCyclicalKey(etf), asOf: RUN_AT });
    if (assessment && assessment.label !== 'UNKNOWN') {
      history.push({ asOf: RUN_AT, medFwdEps: assessment.medFwdEps ?? null, medRevYoY: assessment.medRevYoY ?? null, rawBroken: !!assessment.rawBroken, sig: assessment.sig });
    }
    sectorFund.data[cacheKey] = { asOf: RUN_AT, group, assessment, history: history.slice(-30) };
    return assessment;
  }
  // Sector PRICE leg (daily) + fundamentals leg (weekly) -> one cached entry per ETF.
  // The price leg keeps its OWN timestamp: it is reused for at most 7 days, then dropped (null), never carried forward silently.
  async function ensureSector(etf) {
    if (!etf) return;
    const hit = sectorCache.data[etf];
    if (hit && !(PARAMS.switches.shockRules && marketShock) && Date.parse(RUN_AT) - new Date(hit.asOf).getTime() < DAY) { sectorData[etf] = hit; return; }
    const keep = hit?.price && hit.priceAsOf && Date.parse(RUN_AT) - new Date(hit.priceAsOf).getTime() < PRICE_MAX_AGE_MS;
    const entry = { asOf: RUN_AT, price: keep ? hit.price : null, priceAsOf: keep ? hit.priceAsOf : null, fund: null };
    // A market-wide shock: the sector price reading is carried (still dropped after 7 days), not refreshed on shock prices.
    const carried = PARAMS.switches.shockRules && !!marketShock;   // never re-read a sector price on shock prices
    if (carried && keep) entry.price = { ...hit.price, carried: true, carriedFrom: hit.priceAsOf };
    if (!carried && (polyKey || fmpKey)) {
      try {
        if (!spyBars) {
          const s = await mb.fetchBars('SPY', barKeys);
          if (s) { spyBars = s.bars; if (s.source === 'polygon') await mb.sleep(POLY_SLEEP_MS); }
        }
        const e = spyBars ? await mb.fetchBars(mb.priceEtfFor(etf), barKeys) : null;
        if (e) {
          if (e.source === 'polygon') await mb.sleep(POLY_SLEEP_MS);
          const p = mb.assessSectorPrice(e.bars, spyBars);
          if (p) { entry.price = p; entry.priceAsOf = RUN_AT; }
        }
      } catch (e) { console.warn(`  sector ${etf} price: ${e.message}`); }
    }
    try { entry.fund = await ensureSectorFund(etf); } catch (e) { console.warn(`  sector ${etf} fundamentals: ${e.message}`); }
    sectorCache.data[etf] = entry; sectorData[etf] = entry;
  }

  /** A company is never part of its own comparison group. The SEC map is shared with the dashboard through Redis. */
  async function sectorHealthFor(symbol, key) {
    if (!key || !sectorData[key]) return sectorData;
    const { member, others } = await mb.peersWithout(key, symbol, s => getCik(s, { redis }));
    if (member === false) return sectorData;
    let fund = null;
    try { fund = await ensureSectorFund(key, others, `${key}~${symbol}`); } catch (e) { console.warn(`  sector ${key} without ${symbol}: ${e.message}`); }
    return { ...sectorData, [key]: { ...sectorData[key], fund } };
  }

  // TRIAL: every filer with the same SEC industry code, without the company itself. Recorded only; no verdict reads it.
  const peerCache = new Map(), cohortRows = [], thesisRows = [], thesisFailures = [], shockRows = [], fxRows = [];
  const fxCache = new Map(), bases = parse(await redis.get('share_basis')) || {};

  // TRIAL: convert a foreign reporter's forward earnings into dollars. Shown only; no verdict reads it.
  async function usdRate(currency) {
    const meta = FX.series[currency], key = process.env.FRED_API_KEY;
    if (!meta) return { reason: `no exchange rate series for ${currency}` };
    if (!key) return { reason: 'FRED_API_KEY is not set' };
    if (!fxCache.has(currency)) fxCache.set(currency, (async () => {
      const res = await transport.request(`https://api.stlouisfed.org/fred/series/observations?series_id=${meta.id}&sort_order=desc&limit=15&file_type=json&api_key=${key}`, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) return { reason: `FRED answered ${res.status}` };
      const hit = ((await res.json()).observations || []).find(o => Number(o.value) > 0 && o.date <= RUN_AT.slice(0, 10));
      if (!hit) return { reason: 'no exchange rate returned' };
      if ((Date.parse(RUN_AT.slice(0, 10)) - Date.parse(hit.date)) / DAY > FX.maxAgeDays) return { reason: `latest exchange rate is from ${hit.date}` };
      return { rate: meta.usdPerUnit ? Number(hit.value) : 1 / Number(hit.value), date: hit.date };
    })().catch(() => ({ reason: 'exchange rate unavailable' })));      // never log the address: it holds the key
    return fxCache.get(currency);
  }

  /** Is the US line an ADR, and what does it trade at? From the FMP profile; kept 30 days (price is never kept). */
  async function listing(symbol) {
    if (!fmpKey) return { isAdr: null, price: null };
    try {
      const res = await transport.request(`https://financialmodelingprep.com/stable/profile?symbol=${encodeURIComponent(symbol)}&apikey=${fmpKey}`, { signal: AbortSignal.timeout(10000) });
      const row = res.ok ? (await res.json())?.[0] : null;
      const known = bases[symbol] && Date.parse(RUN_AT) - Date.parse(bases[symbol].asOf) < 30 * DAY ? bases[symbol].isAdr : null;
      const isAdr = typeof row?.isAdr === 'boolean' ? row.isAdr : known;
      if (typeof row?.isAdr === 'boolean') bases[symbol] = { asOf: RUN_AT, source: 'FMP', isAdr };
      return { isAdr, price: row?.currency === 'USD' && row.price > 0 ? row.price : null };
    } catch (_) { return { isAdr: null, price: null }; }
  }

  async function currencyCheck(symbol, inputs, stock) {
    const currency = String(inputs.profile?.currency || '').toUpperCase();
    if (!currency || currency === 'USD') return;
    const fx = await usdRate(currency), line = await listing(symbol);
    const price = stock?.current_price > 0 ? stock.current_price : line.price, eps = inputs.estimates?.firstEps;
    const basis = line.isAdr === false ? 'ordinary share' : line.isAdr === true ? 'ADR, ratio unknown' : 'unknown';
    const ready = line.isAdr === false && fx.rate && price > 0 && eps > 0;
    fxRows.push({ symbol, currency, basis, rate: fx.rate ?? null, date: fx.date ?? null, forwardPE: ready ? price / (eps * fx.rate) : null,
      reason: ready ? null : line.isAdr === true ? 'the ADR ratio has no verified source' : line.isAdr == null ? 'share type unknown' : fx.reason || 'price or forward earnings missing' });
  }
  const evidence = createStore();                // NOT `store`: that is mb-store, which saves the history

  // TRIAL: kill criteria from stored SEC facts, for holdings and passing names. Recorded only; no verdict reads it.
  const factsCache = new Map();
  const factsFor = symbol => {
    if (!factsCache.has(symbol)) factsCache.set(symbol, readFiledFacts(evidence, symbol));   // quarantined rows removed
    return factsCache.get(symbol);
  };

  /** Splits between the two filed share counts. null = could not be checked, which is not the same as none. */
  async function splitsFor(symbol, rows) {
    const range = require('../lib/sec-figures').figures(rows, RUN_AT.slice(0, 10)).shares;
    if (!range || !polyKey) return null;
    try {
      const res = await transport.request(`https://api.polygon.io/v3/reference/splits?ticker=${symbol}&execution_date.gt=${range.from}&execution_date.lte=${range.to}&apiKey=${polyKey}`, { signal: AbortSignal.timeout(8000) });
      const list = res.ok ? (await res.json())?.results : null;
      return Array.isArray(list) ? list : null;
    } catch (_) { return null; }                     // never log the address: it holds the key
  }

  async function thesisCheck(symbol, result, held) {
    if (!held && result.status !== 'PASS') return;
    try {
      const facts = await factsFor(symbol);
      const flags = await evidence.query('analytics_snapshots', { eq: { kind: 'filing_flags', symbol } });
      const status = await evidence.query('analytics_snapshots', { eq: { kind: 'sec_ingest_status', symbol } });
      const filing = { snapshots: flags.data || [], statuses: status.data || [], splits: await splitsFor(symbol, facts.data || []) };
      const out = evaluateThesis(facts.state === 'OK' ? facts.data : [], result, RUN_AT.slice(0, 10), filing);
      thesisRows.push({ symbol, ...out, factsState: facts.state });
      if (facts.state === 'FAILED') { thesisFailures.push(`${symbol}: stored SEC facts could not be read`); return; }
      // dated history (one row per run, so a second run the same day is kept) plus the latest state
      const past = await evidence.saveSnapshot({ kind: 'thesis', symbol, as_of: RUN_AT, payload: out });
      const now = await evidence.upsert('theses', [{ symbol, version: out.rulesVersion, payload: out }], 'symbol,version');
      if (past.state !== 'OK' || now.state !== 'OK') thesisFailures.push(`${symbol}: thesis result not saved (${past.reason || now.reason})`);
    } catch (e) { console.warn(`  thesis check ${symbol}: ${e.message}`); }
  }
  let cohortMs = 0;                                              // the trial may use at most this much of the job
  async function cohortReading(symbol) {
    if (cohortMs > COHORT_BUDGET_MS) return { state: 'SKIPPED', reason: 'time budget for the trial used up' };
    const began = Date.now();
    try {
      const cik = await getCik(symbol, { redis });
      if (!cik) return { state: 'UNKNOWN', reason: 'no SEC company number' };
      const sic = (await secGet(`https://data.sec.gov/submissions/CIK${cik}.json`, { timeout: 20000 })).data?.sic;
      const p = await peerComparison({ cik, sic, asOf: RUN_AT.slice(0, 10) }, { minPeers: MIN_VALID_PEERS, cache: peerCache });
      if (p.state !== 'OK') return { state: p.state, reason: p.reason, count: p.count ?? null, sic };
      return { state: 'OK', sic, quarter: p.quarter, count: p.growth.count, medianRevenueGrowth: p.growth.median,
        confidence: p.growth.count >= PARAMS.peers.minPeers ? 'NORMAL' : 'LOW' };
    } catch (e) {
      return { state: 'FAILED', reason: e.response?.status ? `SEC answered ${e.response.status}` : e.message };
    } finally { cohortMs += Date.now() - began; }
  }

  async function runOne(symbol, stock, source, prev, held, filing, earnings, surprises) {
    const { labelsReused, ...inputs } = await mb.fetchInputs(symbol, token, fmpKey, labels[symbol], RUN_AT);
    const { fmpIndustry, fmpSector, finnhubIndustry = null } = inputs.profile;
    if (!labelsReused && (fmpIndustry || fmpSector)) {
      labels[symbol] = { asOf: RUN_AT, source: 'FMP', finnhubIndustry, fmpIndustry, fmpSector };
      try { await redis.set('industry_labels', JSON.stringify(labels)); } catch (e) { console.warn(`  industry labels not saved: ${e.message}`); }
    }
    if (mb.isEtfProfile(inputs.profile)) return { result: mb.screen({ symbol, profile: inputs.profile, isETF: true, source, held }) };   // consistent NOT_APPLICABLE in every store
    const cohort = mb.isEtfProfile(inputs.profile) ? null : await cohortReading(symbol);
    if (!mb.isEtfProfile(inputs.profile)) { try { await currencyCheck(symbol, inputs, stock); } catch (e) { console.warn(`  currency check ${symbol}: ${e.message}`); } }
    const sectorKey = mb.sectorKeyFor(stock?.industry, stock?.sector, inputs.profile.finnhubIndustry, inputs.profile.fmpIndustry, inputs.profile.fmpSector);
    await ensureSector(sectorKey);
    const args = { asOf: RUN_AT, symbol, ...inputs, stock, filing, earnings, sectorHealth: await sectorHealthFor(symbol, sectorKey), surprises, prev, source, held };
    const shockOpen = held && (stock?.shock?.active || marketShock);   // the daily engine records shocks even with the switch off
    if (shockOpen || (PARAMS.switches.shockRules && (stock?.shock?.active || marketShock))) {          // bars for the median price
      try { const got = await mb.fetchBars(symbol, barKeys); if (got) { args.priceBars = got.bars; if (got.source === 'polygon') await mb.sleep(POLY_SLEEP_MS); } }
      catch (e) { console.warn(`  shock price history ${symbol}: ${e.message}`); }
    }
    let result = mb.screen(args);
    // TRIAL: with the switch off, record what the shock rules WOULD have changed on a real shock.
    if (shockOpen && !PARAMS.switches.shockRules) {
      const would = mb.screen({ ...args, switches: { ...PARAMS.switches, shockRules: true } });
      const view = r => ({ verdict: r.verdict, action: r.action, score: r.score ?? null });
      const row = { symbol, shock: (stock?.shock?.active ? stock.shock : marketShock).type, now: view(result), would: view(would), medianUsed: !!args.priceBars };
      shockRows.push(row);
      try { await evidence.saveSnapshot({ kind: 'shock_trial', symbol, as_of: `${RUN_AT.slice(0, 10)}T00:00:00Z`, payload: row }); }
      catch (e) { console.warn(`  shock trial ${symbol}: ${e.message}`); }
    }
    // "No sales" from the provider is checked against the stored SEC filings before it is believed.
    if (result.noDataCode === 'PRE_REVENUE' || result.stale) {
      try {
        const facts = await factsFor(symbol);
        if (facts.state === 'OK') { args.salesEvidence = salesEvidence(facts.data, RUN_AT.slice(0, 10)); result = mb.screen(args); }
      } catch (e) { console.warn(`  sales check ${symbol}: ${e.message}`); }
    }
    const listFund = args.sectorHealth?.[sectorKey]?.fund;
    if (cohort) cohortRows.push({ symbol, listed: listFund?.medRevYoY ?? null, listCount: listFund?.validRev ?? null, cohort });
    // A passing name with no stored price trend gets it from daily bars (same per-run cap as the timing overlay).
    if (result.status === 'PASS' && result.timing === 'UNVERIFIED' && timingLeft > 0) {
      try {
        const got = await mb.fetchBars(symbol, barKeys);
        timingLeft--;
        if (got) result = mb.screen({ ...args, priceBars: got.bars });
        if (got?.source === 'polygon') await mb.sleep(POLY_SLEEP_MS);
      } catch (e) { console.warn(`  price trend ${symbol}: ${e.message}`); }
    }
    // Advisory entry-timing overlay for names that pass; refreshed weekly (Polygon, then FMP)
    if (result.status === 'PASS' && timingLeft > 0) {
      try {
        const t = await mb.attachTiming(result, barKeys);
        if (t.fetched) { timingLeft--; if (t.source === 'polygon') await mb.sleep(POLY_SLEEP_MS); }
      } catch (e) { console.warn(`  timing ${symbol}: ${e.message}`); }
    }
    return { result };
  }
  const line = r => `${r.symbol.padEnd(6)} ${String(r.status).padEnd(7)} raw=${String(r.rawStatus || '-').padEnd(5)} ${String(r.verdict).padEnd(22)} ${String(r.action || '-').padEnd(20)} score=${r.score}${r.pending ? ` (pending ${r.pending.to} ${r.pending.runs}/2)` : ''}${r.stale ? ' [STALE]' : ''}`;

  console.log(`MULTIBAGGER SCREEN  force=${FORCE} only=${ONLY || '-'}  cadence=${mb.PARAMS.REFRESH_DAYS}d  tax=${(mb.PARAMS.EXIT_TAX * 100).toFixed(1)}%`);

  // ── Portfolio: weekly thesis check (+ event triggers) ──────────────────────
  const stocks = WATCHLIST_ONLY ? [] : (portfolio.stocks || []).filter(s => !isFundLikeRecord(s)).filter(s => !ONLY || s.symbol === ONLY);
  const newPortfolio = (ONLY || WATCHLIST_ONLY) ? { ...blob.portfolio } : {};   // a partial run must never drop stored portfolio results
  let checked = 0, skippedFresh = 0;
  for (const s of stocks) {
    const prev = blob.portfolio[s.symbol] || null;
    const held = (Number(s.quantity) || 0) > 0;
    const earnings = parse(await redis.get(`earnings_event_${s.symbol}`));
    const filing = null;   // the filing-narrative script was removed: nothing writes those keys
    const surprises = parse(await redis.get(`earnings_surprise_${s.symbol}`));
    const prevTime = Date.parse(prev?.asOf ?? '');
    const ageDays = Number.isFinite(prevTime) ? (Date.now() - prevTime) / DAY : Infinity;
    const due = FORCE || !!ONLY || !prev || prev.status === 'NO_DATA' || prev.stale || ageDays >= mb.PARAMS.REFRESH_DAYS || eventTrigger(s, prev, earnings, filing, surprises);
    if (!due) { newPortfolio[s.symbol] = prev; skippedFresh++; continue; }
    try {
      const out = await runOne(s.symbol, s, 'portfolio', prev, held, filing, earnings, surprises);
      if (out.result) { newPortfolio[s.symbol] = out.result; checked++; console.log('  ' + line(out.result)); }
    } catch (e) {
      console.warn(`  ${s.symbol}: failed (${e.message}) — keeping previous result, marked stale`);
      runFailures.push(`${s.symbol}: ${e.message}`);
      if (prev) newPortfolio[s.symbol] = markStale(prev, held, e.message, 'portfolio');
    }
    await mb.sleep(SLEEP_MS);
  }
  blob.portfolio = newPortfolio;
  console.log(`Portfolio: ${checked} checked, ${skippedFresh} not due yet (re-check every ${mb.PARAMS.REFRESH_DAYS} days)`);

  // ── Watchlist (pending first, then stale; capped per run) ─────────────────
  const wl = parse(await redis.get('watchlist')) || { entries: [] };
  const staleMs = mb.PARAMS.CACHE_DAYS * DAY;
  const queue = wl.entries.filter(e => !ONLY || e.symbol === ONLY)
    .filter(e => FORCE || !!ONLY || !Number.isFinite(Date.parse(e.screenedAt ?? '')) || Date.now() - Date.parse(e.screenedAt) > staleMs)
    .sort((a, b) => (Date.parse(a.screenedAt ?? '') || 0) - (Date.parse(b.screenedAt ?? '') || 0))
    .slice(0, WATCHLIST_MAX);
  console.log(`Watchlist: ${queue.length} to screen (cap ${WATCHLIST_MAX}/run)`);
  const updates = {};
  const heldNow = new Set((portfolio.stocks || []).filter(x => (Number(x.quantity) || 0) > 0).map(x => x.symbol));
  for (const e of queue) {
    const prev = blob.watchlist[e.symbol] || null;
    const owned = heldNow.has(e.symbol) ? blob.portfolio[e.symbol] : null;
    if (owned) {                                                  // already screened as a holding: not screened twice
      blob.watchlist[e.symbol] = owned;
      updates[e.symbol] = { status: mb.statusOf(owned), screenedAt: owned.asOf, name: owned.name, stale: !!owned.stale };
      continue;
    }
    try {
      const filing = null;   // the filing-narrative script was removed: nothing writes those keys
      const earnings = parse(await redis.get(`earnings_event_${e.symbol}`));
      const surprises = parse(await redis.get(`earnings_surprise_${e.symbol}`));
      const out = await runOne(e.symbol, null, 'watchlist', prev, false, filing, earnings, surprises);
      blob.watchlist[e.symbol] = out.result;
      updates[e.symbol] = { status: mb.statusOf(out.result), screenedAt: out.result.asOf, name: out.result.name, stale: false };
      console.log('  ' + line(out.result));
    } catch (err) {
      console.warn(`  ${e.symbol}: failed (${err.message})`);
      runFailures.push(`${e.symbol}: ${err.message}`);
      if (prev) { blob.watchlist[e.symbol] = markStale(prev, false, err.message, 'watchlist'); updates[e.symbol] = { stale: true }; }   // screenedAt unchanged, so it is retried next run
    }
    await mb.sleep(SLEEP_MS);
  }

  // Re-read the watchlist so UI additions made during the run are not clobbered
  const fresh = parse(await redis.get('watchlist')) || { entries: [] };
  fresh.entries = fresh.entries.map(e => (updates[e.symbol] ? { ...e, ...updates[e.symbol] } : e));
  blob.watchlist = Object.fromEntries(Object.entries(blob.watchlist).filter(([sym]) => fresh.entries.some(e => e.symbol === sym)));
  {
    const _all = [...Object.values(blob.portfolio), ...Object.values(blob.watchlist)].filter(Boolean);
    if (cohortRows.length && process.env.GITHUB_STEP_SUMMARY) {
      const pc = v => (v == null ? '-' : `${(100 * v).toFixed(1)}%`);
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['### Comparison groups: current list against automatic (trial, not used)', '',
          '| Stock | List median growth | Companies | Automatic median growth | Companies | Confidence |', '|---|---|---|---|---|---|',
          ...[...new Map(cohortRows.map(r => [r.symbol, r])).values()].map(r => `| ${r.symbol} | ${pc(r.listed)} | ${r.listCount ?? '-'} | ${r.cohort.state === 'OK' ? pc(r.cohort.medianRevenueGrowth) : r.cohort.state} | ${r.cohort.count ?? '-'} | ${r.cohort.confidence || r.cohort.reason || '-'} |`), '', ''].join('\n'));
      } catch (e) { console.warn(`  comparison summary not written: ${e.message}`); }
    }
    // Not only the names screened today: new SEC facts must be judged on the next run, not at the next 15-day re-check.
    for (const r of Object.values(newPortfolio)) if (r && r.held) await thesisCheck(r.symbol, r, true);
    for (const r of Object.values(blob.watchlist)) if (r && !heldNow.has(r.symbol) && r.status === 'PASS') await thesisCheck(r.symbol, r, false);
    for (const u of transport.usage()) console.log(`Provider calls: ${u.provider} ${u.calls}${u.notAnswered ? `, ${u.notAnswered} not answered` : ''}`);
    if (thesisRows.length && process.env.GITHUB_STEP_SUMMARY) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['### What would break the thesis (trial, changes no verdict)', '',
          '| Stock | State | Broken or watch | Could not check | Noted |', '|---|---|---|---|---|',
          ...[...new Map(thesisRows.map(r => [r.symbol, r])).values()].map(r => `| ${r.symbol} | ${r.state} | ${r.rules.filter(x => x.state === 'BROKEN' || x.state === 'WATCH').map(x => `${x.id}${x.detail ? ` (${x.detail})` : ''}`).join(', ') || '-'} | ${r.rules.filter(x => x.state === 'UNVERIFIED' || x.state === 'INSUFFICIENT_HISTORY').map(x => x.id).join(', ') || '-'} | ${r.rules.filter(x => (x.state === 'INTACT' || x.state === 'NOT_FOUND') && x.detail && (x.id === 'free_cash_turned_negative' || x.id === 'going_concern')).map(x => x.detail).join('; ') || '-'} |`), '', ''].join('\n'));
      } catch (e) { console.warn(`  thesis summary not written: ${e.message}`); }
    }
    if (shockRows.length && process.env.GITHUB_STEP_SUMMARY) {
      const cell = v => `${v.verdict}, ${v.action}, ${v.score ?? '-'}`;
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['### Shock rules: what they would have changed (switch is off)', '',
          '| Stock | Shock | Now | With shock rules | Median price used |', '|---|---|---|---|---|',
          ...shockRows.map(r => `| ${r.symbol} | ${r.shock} | ${cell(r.now)} | ${cell(r.would)} | ${r.medianUsed ? 'yes' : 'no'} |`), '', ''].join('\n'));
      } catch (e) { console.warn(`  shock summary not written: ${e.message}`); }
    }
    if (fxRows.length) {
      try { await redis.set('share_basis', JSON.stringify(bases)); } catch (e) { console.warn(`  share basis not saved: ${e.message}`); }
      if (process.env.GITHUB_STEP_SUMMARY) try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['### Foreign-currency names (trial, buying stays blocked)', '',
          '| Stock | Reports in | US line | Dollars per unit | Rate date | Converted forward P/E | Why not |', '|---|---|---|---|---|---|---|',
          ...[...new Map(fxRows.map(r => [r.symbol, r])).values()].map(r => `| ${r.symbol} | ${r.currency} | ${r.basis} | ${r.rate ? r.rate.toPrecision(4) : '-'} | ${r.date || '-'} | ${r.forwardPE ? r.forwardPE.toFixed(1) : '-'} | ${r.reason || '-'} |`), '', ''].join('\n'));
      } catch (e) { console.warn(`  currency summary not written: ${e.message}`); }
    }
    blob.runStats = { at: new Date().toISOString(), mode: FORCE ? 'force' : ONLY ? `only:${ONLY}` : WATCHLIST_ONLY ? 'watchlist-only' : 'scheduled',
      portfolioChecked: checked, portfolioNotDue: skippedFresh, watchlistScreened: queue.length, failed: runFailures.length,
      stale: _all.filter(r => r.stale).length, noData: _all.filter(r => r.status === 'NO_DATA').length };
  }
  blob.generatedAt = new Date().toISOString();
  await redis.set('watchlist', JSON.stringify(fresh));
  await redis.set(mb.KEY, JSON.stringify(blob));
  await redis.set('sector_health', JSON.stringify(sectorCache));
  await redis.set('sector_fundamentals', JSON.stringify(sectorFund));
  // Permanent history in Supabase (only results produced by THIS run; a failure here never fails the screen)
  const fresh_ = [
    ...Object.values(blob.portfolio).map(result => ({ result, source: 'portfolio' })),
    ...Object.values(blob.watchlist).filter(r => r && !heldNow.has(r.symbol)).map(result => ({ result, source: 'watchlist' })),
  ].filter(i => i.result && !i.result.stale && Date.parse(i.result.asOf) >= runStart - 1000);
  // Rows are parked in Redis first; anything Supabase refuses is retried on the next run.
  const pending = [...(parse(await redis.get('history_pending')) || []), ...fresh_].slice(-HISTORY_PENDING_MAX);
  await redis.set('history_pending', JSON.stringify(pending));
  const sv = await store.saveResults(pending);
  if (!sv.error) await redis.set('history_pending', '[]');
  await redis.quit();
  console.log(sv.error ? `Supabase history: NOT saved (${sv.error}). Redis is unaffected.` : `Supabase history: ${sv.saved} result(s) saved.`);

  {
    const _issues = [...runFailures, ...(sv.error ? [`History not saved to Supabase: ${sv.error}`] : [])];
    if (blob.runStats.stale) _issues.push(`${blob.runStats.stale} result(s) are stale (data unavailable, no new buying for them)`);
    _issues.push(...thesisFailures);
    for (const r of [...Object.values(blob.portfolio), ...Object.values(blob.watchlist)].filter(Boolean)) {
      if (r.stale) _issues.push(`${r.symbol}: stale, ${r.staleReason || 'reason not recorded'}`);
      else if (r.status === 'NO_DATA') _issues.push(`${r.symbol}: no data, ${r.noDataCode || (r.reasons || [])[0] || 'reason not recorded'}`);
    }
    ci.finish('Compounder thesis check', _issues, { 'Holdings checked': blob.runStats.portfolioChecked, 'Holdings not due': blob.runStats.portfolioNotDue, 'Watchlist screened': blob.runStats.watchlistScreened, 'Failed': blob.runStats.failed, 'Stale': blob.runStats.stale, 'No data': blob.runStats.noData });
  }
  // Stability report: how often does the stable status flip vs the raw signal?
  const all = [...Object.values(blob.portfolio), ...Object.values(blob.watchlist)];
  const flips = (h, k) => h.slice(1).filter((x, i) => x[k] !== h[i][k]).length;
  const sFlips = all.reduce((a, r) => a + flips(r.history || [], 'status'), 0), rFlips = all.reduce((a, r) => a + flips(r.history || [], 'raw'), 0);
  const p = Object.values(blob.portfolio);
  console.log(`Done. Portfolio: ${p.filter(r => r.status === 'PASS').length}/${p.length} pass. Stability: ${sFlips} status flips vs ${rFlips} raw-signal flips across stored history.`);
  process.exit(0);
}
main().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
