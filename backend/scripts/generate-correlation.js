#!/usr/bin/env node
'use strict';

/**
 * CORRELATION ENGINE — Rolling 250-Day Returns-Based Pearson Matrix
 *
 * Architecture:
 *   1. Read historical_prices.csv  → seed data (M/D/YYYY dates)
 *   2. Fetch daily_metrics from Supabase → live daily updates (YYYY-MM-DD dates)
 *   3. Merge in memory, normalise all dates to ISO, deduplicate
 *   4. Slice to last 250 trading days
 *   5. Compute RETURNS-based Pearson (not raw prices — avoids trending bias)
 *   6. Fetch last 21-day + 63-day average of regime_flags per symbol for stable winner logic
 *   7. Save matrix + insights to Redis
 *
 * FIXES applied vs previous version:
 *   FIX-A: lowConfidence flag now correctly set for pairs with 15-29 shared return observations.
 *   FIX-B: _dataPoints now stores r1.length (actual return observations used in Pearson).
 *   FIX-C: _dataPoints is now included in the Redis payload.
 *   FIX-D: Multi-day gap detection skips returns that span >3 calendar days (halts, new listings).
 *   FIX-E: Single Redis connection reused across the entire run.
 *   FIX-F: WEAK_SIGNAL verdict is documented alongside the conviction gates.
 *
 * NEW in this version:
 *   FIX-G (root cause of stale matrix): the Supabase read used .limit(10000), but Supabase/PostgREST
 *          caps every response at 1000 rows. Because the query was ordered oldest-first, the run only
 *          ever saw the OLDEST 1000 rows — newer days and newly added tickers were silently dropped.
 *          Now: filtered to current portfolio symbols + last ~400 days, and paginated with .range()
 *          until every row is read.
 *   FIX-H: CSV parsing was split(',') — rows whose price is >= 1,000 are quoted ("1,002.75") and were
 *          silently discarded (LLY, MELI, GEV, ...). Now uses a quote-aware parser.
 *   FIX-I: Stock splits (e.g. CRWD 772 -> 194 on 2026-07-02) produced a single ~-75% "return" that
 *          dominated the Pearson for that ticker. Daily moves larger than SPLIT_GUARD_ABS are now
 *          treated as split/data errors and that observation is skipped (logged).
 *
 * The maths and every threshold now live in lib/analytics/correlation.js and lib/analytics/config.json.
 * The saved object has the same keys as before. Logs show counts only (public repository).
 */

const fs   = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { createClient: createRedisClient }    = require('redis');
const { createClient: createSupabaseClient } = require('@supabase/supabase-js');

// NODE 20 FIX: @supabase/realtime-js v2 throws on startup without a WebSocket
// implementation on Node < 22. 'ws' is a direct dep of @supabase/realtime-js
// so it is always present. This script only uses HTTP REST (.from(), .rpc()) —
// never realtime subscriptions — so this has zero effect on runtime behaviour.
const _ws = require('ws');

const supabase = createSupabaseClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { realtime: { transport: _ws } }
);

const { PARAMS } = require('../lib/shared/params');
const { matrixOf, regimeStats, insightsOf } = require('../lib/analytics/correlation');
const ANALYTICS = require('../lib/analytics/config.json');
const { createStore } = require('../lib/evidence-store');
const SETTINGS = ANALYTICS.correlation;

// ── Normalise any date string to ISO YYYY-MM-DD ──────────────────────────────
// Handles: "2/18/2025", "02/18/2025", "2025-02-18"
function toISO(dateStr) {
  if (!dateStr) return null;
  const s = dateStr.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;        // already ISO
  const parts = s.split('/');
  if (parts.length === 3) {
    const [m, d, y] = parts;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return null;
}

// FIX-H: quote-aware CSV line parser (handles "1,002.75" style fields).
function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

// FIX-G: read EVERY daily_metrics row for the given symbols since sinceISO.
// PostgREST returns at most 1000 rows per request no matter what .limit() says,
// so we page with .range() until a short page comes back.
async function fetchAllDailyPrices(symbols, sinceISO) {
  const PAGE = 1000;
  const all  = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase
      .from('daily_metrics')
      .select('symbol, date, price')
      .gte('date', sinceISO)
      .order('date',   { ascending: true })
      .order('symbol', { ascending: true })   // deterministic order so pages never overlap/skip
      .range(from, from + PAGE - 1);
    if (symbols && symbols.length) q = q.in('symbol', symbols);

    const { data, error } = await q;
    if (error) {
      // A partial read would silently produce a matrix on missing days. Fail the run; the dashboard keeps the last good matrix.
      throw new Error(`Supabase page ${from}-${from + PAGE - 1} failed: ${error.message}`);
    }
    if (!data || !data.length) break;
    all.push(...data);
    if (data.length < PAGE) break;
  }
  return all;
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function runCorrelationEngine() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log(' CORRELATION ENGINE — Rolling 250-Day Returns Matrix');
  console.log('═══════════════════════════════════════════════════════════\n');

  const priceData = {};
  const allDates  = new Set();

  // ── FIX-E: Open one Redis connection, reuse throughout ───────────────────
  const redisClient = createRedisClient({ url: process.env.REDIS_URL });
  redisClient.on('error', err => console.error('Redis error:', err.message));
  await redisClient.connect();

  // STEP 0: Current portfolio (source of truth for which tickers to include).
  // Read first so the Supabase query can be filtered to just these symbols.
  let portfolioSymbols = null;
  try {
    const raw = await redisClient.get('portfolio');
    if (raw) {
      const portfolioData = JSON.parse(raw);
      portfolioSymbols = new Set(
        (portfolioData.stocks || []).map(s => s.symbol.toUpperCase())
      );
      console.log(`✓ Portfolio filter: ${portfolioSymbols.size} holdings`);
    }
  } catch (e) {
    console.warn(`⚠ Portfolio filter unavailable (${e.message}) — using all tickers from price data`);
  }

  // STEP 1: CSV seed data
  const csvPath = path.resolve(__dirname, '../data/historical_prices.csv');
  if (fs.existsSync(csvPath)) {
    const lines = fs.readFileSync(csvPath, 'utf8')
      .split('\n').filter(l => l.trim().length > 0);
    lines.shift(); // skip header
    let csvRows = 0, csvSkipped = 0;
    lines.forEach(line => {
      const cols = parseCsvLine(line.replace(/\r$/, ''));   // FIX-H
      if (cols.length < 4) return;
      const ticker  = cols[0].trim();
      const isoDate = toISO(cols[2].trim());
      const price   = parseFloat(cols[3].replace(/,/g, '').trim());
      if (!ticker || !isoDate || isNaN(price) || price <= 0) { csvSkipped++; return; }
      if (!priceData[ticker]) priceData[ticker] = {};
      priceData[ticker][isoDate] = price;
      allDates.add(isoDate);
      csvRows++;
    });
    console.log(`✓ CSV: ${csvRows} rows loaded${csvSkipped ? ` (${csvSkipped} unparseable rows skipped)` : ''}`);
  } else {
    console.warn('⚠ historical_prices.csv not found — Supabase only');
  }

  // STEP 2: Supabase live data (overwrites CSV on same date — more authoritative)
  // FIX-G: paginated + filtered. ~400 calendar days comfortably covers 250 trading days.
  const sinceDate = new Date();
  sinceDate.setDate(sinceDate.getDate() - SETTINGS.liveLookbackDays);
  const sinceISO = sinceDate.toISOString().split('T')[0];

  const liveData = await fetchAllDailyPrices(
    portfolioSymbols ? [...portfolioSymbols] : null,
    sinceISO
  );

  if (liveData.length) {
    let supaRows = 0;
    let newestLive = '';
    liveData.forEach(row => {
      const isoDate = toISO(row.date);
      const price   = parseFloat(row.price);
      if (!row.symbol || !isoDate || isNaN(price) || price <= 0) return;
      if (!priceData[row.symbol]) priceData[row.symbol] = {};
      priceData[row.symbol][isoDate] = price;
      allDates.add(isoDate);
      if (isoDate > newestLive) newestLive = isoDate;
      supaRows++;
    });
    console.log(`✓ Supabase: ${supaRows} rows merged (newest live date: ${newestLive || 'none'})`);
  } else {
    console.warn('⚠ Supabase returned no rows — matrix will rely on CSV only');
  }

  // STEP 3: Filter to CURRENT portfolio only
  // Deleted stocks disappear from the matrix on the next run.
  if (portfolioSymbols) {
    for (const ticker of Object.keys(priceData)) {
      if (!portfolioSymbols.has(ticker.toUpperCase())) {
        delete priceData[ticker];
      }
    }
  }

  // STEP 4: Rolling window
  const sortedDates = Array.from(allDates).sort().slice(-SETTINGS.windowSessions);
  const tickers     = Object.keys(priceData).sort();

  console.log(`✓ Window: ${sortedDates[0]} → ${sortedDates[sortedDates.length - 1]} (${sortedDates.length} days)`);
  console.log(`✓ Tickers: ${tickers.length}`);

  // Freshness report — makes a stale feed obvious in the Actions log.
  const todayISO = new Date().toISOString().split('T')[0];
  const stale = tickers.filter(t => (new Date(todayISO) - new Date(Object.keys(priceData[t]).sort().pop())) / 86_400_000 > ANALYTICS.staleCloseDays);
  if (stale.length) console.log(`  ⚠ ${stale.length} holding(s) have no price for over ${ANALYTICS.staleCloseDays} days`);

  // STEP 5: Returns-based correlation matrix. Session dates come from the stored benchmark prices when there are any.
  console.log('Calculating returns matrix...');
  const stored = await createStore().query('price_history', { eq: { symbol: ANALYTICS.benchmarks[0] }, orderBy: ['symbol', 'date', 'source'] });
  const calendar = [...new Set((stored.data || []).map(b => b.date))].sort();
  if (!calendar.length) console.log('  ↳ no stored session calendar yet: gaps are judged by calendar days');
  const { matrix, lowConfidence, dataPoints, splitSkips } = matrixOf(priceData, tickers, sortedDates, calendar);
  console.log('✓ Matrix complete');
  const skipped = Object.values(splitSkips).reduce((a, b) => a + b, 0);
  if (skipped) console.log(`  ↳ ${skipped} split-shaped daily moves ignored (counted across all pairs)`);

  // STEP 6: Multi-window regime stats — 21d AND 63d per symbol
  //
  // 21d = recent momentum (can be noisy — one earnings beat inflates it)
  // 63d = one quarter of structural behaviour (harder to fake)
  // A RECOMMEND verdict only fires when BOTH windows agree on the winner.

  const now = new Date();

  const cutoff21d = new Date(now);
  cutoff21d.setDate(cutoff21d.getDate() - SETTINGS.shortWindowDays);  // ~21 trading days in calendar

  const cutoff63d = new Date(now);
  cutoff63d.setDate(cutoff63d.getDate() - SETTINGS.longWindowDays);   // ~63 trading days in calendar

  const querySymbols = tickers.length > 0 ? tickers
    : portfolioSymbols ? [...portfolioSymbols] : [];

  if (!querySymbols.length) console.warn('⚠ No portfolio symbols available — fetching all regime_flags (unfiltered)');
  const regimeRows = [];
  for (let from = 0, PAGE = 1000; ; from += PAGE) {                    // the API returns at most 1000 rows a request
    let q = supabase
      .from('regime_flags')
      .select('symbol, date, beta_63d, excess_return_pct, quality_score, action, regime_status, w2_confirmed, w3_confirmed, w4_confirmed')
      .gte('date', cutoff63d.toISOString().split('T')[0])
      .order('date', { ascending: false })
      .order('symbol', { ascending: true })
      .range(from, from + PAGE - 1);
    // Only apply symbol filter when we have a non-empty list: an empty .in() returns 0 rows.
    if (querySymbols.length) q = q.in('symbol', querySymbols);
    const { data, error } = await q;
    if (error) { console.warn(`⚠ Regime flags warning: ${error.message}`); regimeRows.length = 0; break; }
    regimeRows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }

  const statsMap = regimeStats(regimeRows, cutoff21d.toISOString().split('T')[0]);
  console.log(`✓ Regime stats: 21d + 63d windows for ${Object.keys(statsMap).length} symbols`);

  // STEP 7: Pair comparisons (rules in lib/analytics/correlation.js)
  const THRESHOLD = PARAMS.correlation.flag;
  const insights  = insightsOf(tickers, matrix, statsMap);

  const recommends  = insights.filter(i => i.verdict === 'RECOMMEND').length;
  const weakSignals = insights.filter(i => i.verdict === 'WEAK_SIGNAL').length;
  const monitors    = insights.filter(i => i.verdict === 'MONITOR').length;
  console.log(`✓ ${insights.length} pairs flagged — RECOMMEND:${recommends} WEAK:${weakSignals} MONITOR:${monitors}`);

  // STEP 8: Save to Redis
  try {
    await redisClient.set('portfolio_correlation', JSON.stringify({
      lastUpdated: new Date().toISOString(),
      windowStart: sortedDates[0],
      windowEnd:   sortedDates[sortedDates.length - 1],
      windowDays:  sortedDates.length,
      tickers,
      matrix,
      lowConfidence,  // pairs with 15-29 shared return observations — for dashboard shading
      dataPoints,     // actual return count per upper-triangle pair — for data quality display
      insights,
      threshold: THRESHOLD,
    }));
    console.log(`\n✅ Saved to Redis — ${tickers.length} tickers · ${insights.length} insights`);
  } catch (err) {
    console.error('Redis save failed:', err.message);
    process.exit(1);
  } finally {
    await redisClient.quit();
  }

  process.exit(0);
}

runCorrelationEngine().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
