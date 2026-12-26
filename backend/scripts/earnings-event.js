#!/usr/bin/env node
'use strict';

/**
 * EARNINGS EVENT RECORDER (numbers only, no AI)
 *
 * Runs first in the EOD job.
 *  A. EVERY run: refresh each stock's reported-quarter surprise history (revenue and EPS, actual vs estimate)
 *     from the Finnhub earnings calendar -> Redis earnings_surprise_{SYMBOL}.
 *  B. On report day: store the estimates and actuals -> Redis earnings_event_{SYMBOL} (90 days) and Supabase.
 *     The press release is not read or interpreted: scores use filed or reported numbers only.
 */

const axios  = require('../lib/quota-http').wrap(require('axios'));   // counted against provider limits when switches.providerQuota is on
const path   = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { createClient: createRedisClient }    = require('redis');
const { createClient: createSupabaseClient } = require('@supabase/supabase-js');
const ec = require('../lib/earnings-context');
const { sessionDate } = require('../lib/market-calendar');
const { isFundLikeRecord } = require('../lib/shared/instrument');

// ─── CONSTANTS ────────────────────────────────────────────────────────────────

const TTL_SECONDS     = 90 * 24 * 60 * 60;  // 90 days in Redis
const SURPRISE_WINDOW_DAYS = 430;           // ~4-5 reported quarters
const SURPRISE_KEEP        = 6;
const DAY = 86400000;
let surpriseFailed = 0;
let logFailed = 0;

// ─── CLIENTS ──────────────────────────────────────────────────────────────────

// NODE 20 FIX: @supabase/realtime-js v2 throws on startup without a WebSocket
// implementation on Node < 22. 'ws' is a direct dep of @supabase/realtime-js
// so it is always present. This script only uses HTTP REST — never realtime
// subscriptions — so this has zero effect on runtime behaviour.
const _ws = require('ws');

const supabase = createSupabaseClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { realtime: { transport: _ws } }
);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isoDay = d => new Date(d).toISOString().split('T')[0];

// ─── PORTFOLIO ────────────────────────────────────────────────────────────────

// ETFs have no earnings reports, so they are left out.
async function getPortfolioSymbols() {
  const client = createRedisClient({ url: process.env.REDIS_URL });
  client.on('error', () => {});
  await client.connect();
  const raw = await client.get('portfolio');
  await client.quit();
  if (!raw) return [];
  const portfolio = JSON.parse(raw);
  return (portfolio.stocks || [])
    .filter(s => !isFundLikeRecord(s))   // fund-path securities (ETF/REIT/fund) have no earnings reports
    .map(s => s.symbol.toUpperCase());
}

// ─── STEP A: SURPRISE HISTORY (numbers only) ──────────────────────────────────

const numOrNull = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Reported quarters only: a date in the past with at least one actual AND its estimate. Oldest -> newest. */
function reportedQuarters(rows) {
  const today = isoDay(Date.now());
  return (rows || [])
    .filter(r => r && typeof r.date === 'string' && r.date <= today)
    .map(r => ({
      date: r.date, quarter: r.quarter ?? null, year: r.year ?? null,
      revenueActual: numOrNull(r.revenueActual), revenueEstimate: numOrNull(r.revenueEstimate),
      epsActual: numOrNull(r.epsActual), epsEstimate: numOrNull(r.epsEstimate),
    }))
    .filter(q => (q.revenueActual != null && q.revenueEstimate != null) || (q.epsActual != null && q.epsEstimate != null))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .slice(-SURPRISE_KEEP);
}

async function fetchCalendar(symbol, from, to) {
  const res = await axios.get('https://finnhub.io/api/v1/calendar/earnings', {
    params: { symbol, from, to, token: process.env.FINNHUB_API_KEY },
    timeout: 8000,
  });
  return res.data?.earningsCalendar || [];
}

async function refreshSurprises(symbols) {
  const client = createRedisClient({ url: process.env.REDIS_URL });
  client.on('error', () => {});
  await client.connect();
  const to = isoDay(Date.now()), from = isoDay(Date.now() - SURPRISE_WINDOW_DAYS * DAY);
  let updated = 0, unchanged = 0, failed = 0;
  console.log('Refreshing reported-quarter surprise history…');
  for (const symbol of symbols) {
    try {
      const quarters = reportedQuarters(await fetchCalendar(symbol, from, to));
      if (!quarters.length) {                       // never overwrite good history with an empty answer
        unchanged++; console.log(`  ${symbol}: no reported quarters returned — keeping what is stored`);
      } else {
        await client.set(`earnings_surprise_${symbol}`, JSON.stringify({ symbol, asOf: new Date().toISOString(), quarters }));
        updated++;
        const last = quarters[quarters.length - 1];
        const rs = ec.surprise(last.revenueActual, last.revenueEstimate), es = ec.surprise(last.epsActual, last.epsEstimate);
        console.log(`  ${symbol}: ${quarters.length} quarters · latest ${last.date} revenue ${rs == null ? 'n/a' : (rs * 100).toFixed(1) + '%'} · EPS ${es == null ? 'n/a' : (es * 100).toFixed(1) + '%'}`);
      }
    } catch (e) {
      failed++; console.warn(`  ${symbol}: surprise refresh failed — ${e.message} (previous history kept)`);
    }
    await sleep(1000);
  }
  await client.quit().catch(() => {});
  console.log(`Surprise history: ${updated} updated, ${unchanged} unchanged, ${failed} failed\n`);
  surpriseFailed = failed;
}

// ─── STEP B1: WHO REPORTS TODAY ───────────────────────────────────────────────

async function getEarningsToday(symbols) {
  const today = sessionDate();
  const reportingToday = [];
  for (const symbol of symbols) {
    try {
      const res = await axios.get('https://finnhub.io/api/v1/calendar/earnings', {
        params: { symbol, from: today, to: today, token: process.env.FINNHUB_API_KEY },
        timeout: 6000,
      });
      const earnings = res.data?.earningsCalendar || [];
      if (earnings.some(e => e.date === today)) {
        const entry = earnings.find(e => e.date === today);
        reportingToday.push({
          symbol,
          epsEstimate:     entry?.epsEstimate     ?? null,
          revenueEstimate: entry?.revenueEstimate ?? null,
          epsActual:       entry?.epsActual       ?? null,   // usually filled in later; used when present
          revenueActual:   entry?.revenueActual   ?? null,
          quarter:         entry?.quarter         ?? null,
          year:            entry?.year            ?? null,
        });
        console.log(`✓ ${symbol} reports today (Q${entry?.quarter} ${entry?.year})`);
      }
    } catch (e) {
      console.warn(`⚠ Finnhub earnings check failed for ${symbol}: ${e.message}`);
    }
    await sleep(1000);
  }
  return reportingToday;
}

// ─── STEP B4: WRITE TO REDIS ──────────────────────────────────────────────────

async function saveToRedis(symbol, payload) {
  const client = createRedisClient({ url: process.env.REDIS_URL });
  client.on('error', err => console.warn('Redis error:', err.message));
  await client.connect();
  try {
    await client.setEx(
      `earnings_event_${symbol}`,
      TTL_SECONDS,
      JSON.stringify(payload)
    );
    console.log(`  ✅ Saved earnings_event_${symbol} to Redis (TTL: 90 days)`);
  } finally {
    await client.quit();
  }
}

// ─── STEP B4b: LOG TO SUPABASE ────────────────────────────────────────────────

async function logToSupabase(symbol, date, payload) {
  try {
    const { error } = await supabase
      .from('earnings_events')
      .upsert({
        symbol,
        date,
        event_type:         'RESULTS_RELEASED',
        form:               '8-K-earnings',
        quarter:            payload.quarter                    ?? null,
        year:               payload.year                       ?? null,
        eps_beat:           payload.gemini.eps_beat,
        revenue_beat:       payload.gemini.revenue_beat,
        raw_payload:        payload,
      }, { onConflict: 'symbol,date' });

    if (error) { logFailed++; console.warn(`  Supabase log failed for ${symbol}: ${error.message}`); }
  } catch (e) {
    logFailed++; console.warn(`  Supabase log failed for ${symbol}: ${e.message}`);
  }
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

async function main() {
  const _isOpen = !(await require('../lib/market-calendar').isMarketClosedToday());
  if (!_isOpen) {
    console.log('🏖️  Market closed today — skipping earnings-event run.');
    process.exit(0);
  }

  console.log('═══════════════════════════════════════════════════════════');
  console.log(' EARNINGS EVENT RECORDER');
  console.log(`  Date: ${new Date().toISOString().split('T')[0]}`);
  console.log('═══════════════════════════════════════════════════════════\n');

  const symbols = await getPortfolioSymbols();
  if (!symbols.length) {
    console.log('No symbols in portfolio — nothing to do.');
    process.exit(0);
  }
  console.log(`Portfolio (stocks): ${symbols.join(', ')}\n`);

  // A. every run: numbers-only surprise history (never blocks the rest of the run)
  try { await refreshSurprises(symbols); } catch (e) { console.warn(`Surprise refresh crashed: ${e.message}`); }

  // B. report-day analysis
  const reporting = await getEarningsToday(symbols);
  if (!reporting.length) {
    console.log('\n✓ No portfolio stocks report earnings today.');
    process.exit(surpriseFailed || logFailed ? 2 : 0);
  }

  console.log(`\n${reporting.length} stock(s) report today:\n`);

  const today = sessionDate();

  for (const stock of reporting) {
    console.log(`\n─── ${stock.symbol} ──────────────────────────────────────────`);
    const revS = ec.surprise(stock.revenueActual, stock.revenueEstimate);
    const epsS = ec.surprise(stock.epsActual, stock.epsEstimate);

    const payload = {
      symbol:     stock.symbol,
      date:       today,
      quarter:    stock.quarter,
      year:       stock.year,
      estimates: {
        eps:     stock.epsEstimate,
        revenue: stock.revenueEstimate,
      },
      actuals: {
        eps:     stock.epsActual,
        revenue: stock.revenueActual,
      },
      surprise: { revenuePct: revS == null ? null : revS * 100, epsPct: epsS == null ? null : epsS * 100 },
      // Key name kept so the current dashboard and API keep working until Stages 8 and 9. Reported numbers only.
      gemini: { eps_beat: epsS == null ? null : epsS > 0, revenue_beat: revS == null ? null : revS > 0, source: 'numbers' },
      processedAt: new Date().toISOString(),
    };

    await saveToRedis(stock.symbol, payload);
    await logToSupabase(stock.symbol, today, payload);
  }

  console.log('\n✅ Earnings Event Recorder complete.');
  process.exit(surpriseFailed || logFailed ? 2 : 0);
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
