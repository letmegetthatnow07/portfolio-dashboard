#!/usr/bin/env node
'use strict';

/**
 * PORTFOLIO REGIME ANALYSIS ENGINE — EOD Master Run
 *
 * Architecture:
 *   - Supabase  → permanent time-series history (daily_metrics, regime_flags, fundamentals)
 *   - Redis     → frontend cache (optional, graceful fallback if unavailable)
 *   - CSV       → local backup log
 *
 * NEWS HANDLING (changed from previous version):
 *   News is NO LONGER fetched here. The three intraday runs (news-update.js)
 *   log their scores to Supabase's intraday_news_log table throughout the day.
 *   This master run reads those logs at EOD and computes a recency-weighted
 *   average across all available runs. This gives a better daily news signal
 *   than a single late-day fetch and eliminates duplicate API calls.
 *
 * Array convention: index 0 = OLDEST, index N-1 = MOST RECENT (today)
 */

const path = require('path');
const fs   = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const axios        = require('../lib/quota-http').wrap(require('axios'));   // counted against provider limits when switches.providerQuota is on
const logger       = require('../lib/logger');
const quantEngine  = require('../lib/quant-engine');
const earningsCtxLib = require('../lib/earnings-context');
const ci = require('../lib/ci-report');
const { PARAMS, applyWeights, coverageOf } = require('../lib/shared/params');
const { scoreBand } = require('../lib/shared/score-band');
const R = require('../lib/shared/returns');
const { classifyInstrument, legacyInstrumentType } = require('../lib/shared/instrument');
const { secGet, getCik } = require('../lib/shared/sec');
const { sessionStatus, sessionDate } = require('../lib/market-calendar');
const { createStore } = require('../lib/evidence-store');
const { cascadeStatus } = require('../lib/cascade-status');
const { inputGate } = require('../lib/layer1-gate');
const { detectShock } = require('../lib/shock');
const shockRules = require('../lib/shock-rules');
const history = require('../lib/history-writer');
const { trackExitRule } = require('../lib/exit-rule');
const { readSecFigures, shareFields, verifiedShares } = require('../lib/sec-figures');
const { splitHistory, shareStatus } = require('../lib/split-history');
const { runExperiments, COLUMNS } = require('../lib/experiments');
const { reinvestment } = require('../lib/reinvestment');
const { readFiledFacts } = require('../lib/filed-facts');
const { basisId, nextBasis, sameBasis } = require('../lib/score-basis');
const { classifyListingNotice, applyNotice } = require('../lib/listing-notice');
const { auditRecord, auditSummary } = require('../lib/data-audit');

const { createClient: createRedisClient }    = require('redis');
const { createClient: createSupabaseClient } = require('@supabase/supabase-js');

// ─── CONSTANTS ────────────────────────────────────────────────────────────────

const SLEEP_BETWEEN_STOCKS_MS = 15000;
const TODAY = sessionDate();   // New York session date
const runIssues = [];   // problems collected for the end-of-run report
const cashRows = [];    // score with and without SEC cash flow
const gateRows = [], auditRows = [], experimentRows = [], reinvestRows = [];
const rangeRows = [];   // side-by-side verdicts, printed in the run summary
let saveFailures = 0;   // Redis saves that failed: the run must NOT look successful if scores were calculated but not stored

// ─── MARKET SESSION ──────────────────────────────────────────────────────────
// One exchange-aware session service (lib/market-calendar.js) shared by every job. The run date is the NEW YORK session
// date, not UTC, so a late cron can never stamp one day's close as the next day. An unknown calendar is reported, not
// silently treated as "open" (see updateMarketData).

// ─── SCORING PARAMETERS ──────────────────────────────────────────────────────
// E6: All scoring thresholds in one place — tune here without hunting through calculateScore.
// Each value is documented with its calibration rationale.
// Layer 1 numbers live in src/shared/params.json (layer1), so the engine, the checks and the dashboard read the same values.
const SCORING_PARAMS = PARAMS.layer1;

const VALID_SIGNALS = [
  'STRONG_BUY', 'BUY', 'HOLD', 'WATCH',
  'TRIM_25', 'SELL', 'SPRING_CANDIDATE', 'SPRING_CONFIRMED', 'ADD',
  'HOLD_NOISE', 'NORMAL', 'INSUFFICIENT_DATA', 'IDIOSYNCRATIC_DECAY', 'REDUCE',
  'MARKET_NOISE',
];

// ─── UTILITY: URL SANITISER ─────────────────────────────────────────────────
// W2: Strips API keys from URLs that appear in error messages.
// Axios error messages sometimes include the full request URL with embedded keys.
// Without this, keys can appear in GitHub Actions logs or external log services.
function sanitizeMsg(msg) {
  if (!msg) return msg;
  return String(msg).replace(/([?&](apiKey|token|apikey|key|api_key)=)[^&\s]+/gi, '$1[REDACTED]');
}

// ─── INSTRUMENT TYPE DETECTION ────────────────────────────────────────────────
// Instrument type is auto-detected via Finnhub profile2 API, not a hardcoded list.
// This means any ticker you add — stock, ETF, REIT, ADR, preferred share —
// is classified correctly without any code change.
//
// Finnhub type field values we care about:
//   "Common Stock"  → stock (full pipeline)
//   "ETP"           → ETF/ETP (skip fundamentals/insider/SEC/filings)
//   "DR"            → Depositary Receipt / ADR (treat as stock)
//   "Preferred Stock" → treat as stock
//   "Closed-End Fund" → treat as ETF
//   "REIT"          → treat as ETF (no traditional FCF/ROIC)
//
// In-memory cache per run to avoid duplicate profile calls.
const _instrumentTypeCache = {};

async function fetchInstrumentType(symbol, finnhubKey) {
  if (_instrumentTypeCache[symbol]) return _instrumentTypeCache[symbol];
  try {
    const res = await axios.get(
      `https://finnhub.io/api/v1/stock/profile2?symbol=${symbol}&token=${finnhubKey}`,
      { timeout: 6000 }
    );
    const type = res.data?.type || null;      // unknown stays unknown: classifyInstrument decides, never a default
    const result = {
      lookupOk: true,
      raw:   type,
      name:  res.data?.name   || null,
      industry: res.data?.finnhubIndustry || null,
      sharesOutstandingM: Number(res.data?.shareOutstanding) || null,   // millions; stored only if it matches the filed count
      expenseRatio: res.data?.expenseRatio != null
        ? parseFloat((res.data.expenseRatio * 100).toFixed(4))
        : null,
    };
    _instrumentTypeCache[symbol] = result;
    return result;
  } catch (e) {
    logger.warn(`Instrument type fetch failed for ${symbol}: ${sanitizeMsg(e.message)} — type stays UNKNOWN unless a stored verified type exists`);
    const fallback = { lookupOk: false, raw: null, name: null, industry: null, expenseRatio: null };
    _instrumentTypeCache[symbol] = fallback;
    return fallback;
  }
}

// ─── FMP ETF CROSS-CHECK ─────────────────────────────────────────────────────
// Finnhub sometimes returns "Common Stock" for ETFs (Invesco, VanEck, iShares
// structured as Regulated Investment Companies). When this happens, we cross-
// check with FMP's profile endpoint which has a reliable isEtf boolean.
// This is fully dynamic — works for any ETF you add, no hardcoded list needed.
// Result is cached per run to avoid duplicate API calls.
const _fmpEtfCache = {};

async function checkFmpIsEtf(symbol) {
  if (_fmpEtfCache[symbol] !== undefined) return _fmpEtfCache[symbol];
  try {
    const res = await axios.get(
      `https://financialmodelingprep.com/stable/profile?symbol=${symbol}&apikey=${process.env.FMP_API_KEY}`,
      { timeout: 6000 }
    );
    const profile = res.data?.[0];
    const out = { lookupOk: !!profile, isEtf: profile?.isEtf === true, isFund: profile?.isFund === true };
    _fmpEtfCache[symbol] = out;
    return out;
  } catch (e) {
    const out = { lookupOk: false, isEtf: null, isFund: null };
    _fmpEtfCache[symbol] = out;
    return out;
  }
}

// ─── CLIENTS ──────────────────────────────────────────────────────────────────

const _ws = require('ws');
const supabase = createSupabaseClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { realtime: { transport: _ws } }
);

let redisClient = null;

let redisGaveUp = false;   // after 3 failed attempts stop retrying for the rest of the run (otherwise every caller waits another ~15s)
async function getRedisClient() {
  if (redisClient) return redisClient;
  if (redisGaveUp) return null;
  if (!process.env.REDIS_URL) {
    logger.error('REDIS_URL is not set: the portfolio store (Redis) cannot be reached');
    runIssues.push('REDIS_URL is not set');
    return null;
  }
  // Bounded: node-redis retries a dead server forever by default, which hangs the job instead of failing it.
  for (let attempt = 1; attempt <= 3; attempt++) {
    let client = null;
    try {
      client = createRedisClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 10000, reconnectStrategy: r => (r >= 3 ? new Error('Redis reconnect limit reached') : 500 * (r + 1)) } });
      client.on('error', err => logger.warn('Redis error:', err.message));
      await client.connect();
      redisClient = client;
      return redisClient;
    } catch (e) {
      logger.error(`Redis connection failed (attempt ${attempt}/3): ${e.message}`);
      if (client) await Promise.resolve().then(() => client.disconnect()).catch(() => {});   // never let cleanup throw
      if (attempt < 3) await new Promise(r => setTimeout(r, 2000 * attempt));
    }
  }
  redisGaveUp = true;
  runIssues.push('Redis unreachable after 3 attempts. Redis holds the portfolio, so nothing can be read or saved.');
  return null;
}

// ─── STORAGE ──────────────────────────────────────────────────────────────────

class PortfolioStorage {
  async readData() {
    const client = await getRedisClient();
    if (!client) throw new Error('Redis unavailable: the portfolio cannot be loaded (Redis is required, not optional)');
    try {
      const data = await client.get('portfolio');
      return data ? JSON.parse(data) : { stocks: [] };
    } catch (e) {
      logger.error('Redis read failed: refusing to continue with an empty portfolio');
      throw e;
    }
  }

  async writeData(data) {
    const client = await getRedisClient();
    if (!client) { saveFailures++; return false; }
    try {
      data.lastUpdated = new Date().toISOString();
      await client.set('portfolio', JSON.stringify(data));
      return true;
    } catch (e) {
      logger.error(`Redis write failed: ${e.message}`);
      saveFailures++;
      return false;
    }
  }

  async updateStock(symbol, updates) {
    try {
      const data  = await this.readData();
      let stock   = data.stocks.find(s => s.symbol === symbol);
      if (!stock) {
        stock = { id: Date.now().toString(), symbol, name: symbol, quantity: 0, average_price: 0, createdAt: new Date().toISOString() };
        data.stocks.push(stock);
      }
      const idx = data.stocks.findIndex(s => s.symbol === symbol);
      data.stocks[idx] = { ...stock, ...updates, updatedAt: new Date().toISOString() };
      await this.writeData(data);
      return true;
    } catch (e) {
      logger.error(`Redis updateStock failed for ${symbol}: ${e.message}`);
      saveFailures++;
      return false;
    }
  }

  async getPortfolio() { return await this.readData(); }
}

// ─── PRICE ANALYZER ───────────────────────────────────────────────────────────

class PriceAnalyzer {

  async fetchPrice(symbol) {
    try {
      const res = await axios.get(
        `https://finnhub.io/api/v1/quote?symbol=${symbol}&token=${process.env.FINNHUB_API_KEY}`,
        { timeout: 8000 }
      );
      if (res.data?.c > 0) return { price: res.data.c, changePercent: res.data.dp ?? null };
    } catch (e) { logger.warn(`Finnhub price failed for ${symbol}, trying FMP...`); }
    try {
      const res = await axios.get(
        `https://financialmodelingprep.com/stable/quote?symbol=${symbol}&apikey=${process.env.FMP_API_KEY}`,
        { timeout: 8000 }
      );
      if (res.data?.length > 0) return { price: res.data[0].price, changePercent: res.data[0].changePercentage ?? res.data[0].changesPercentage ?? 0 };
    } catch (e) { logger.error(`All price fetches failed for ${symbol}`); }
    return null;
  }

  async fetchFundamentals(symbol) {
    try {
      const res = await axios.get(
        `https://finnhub.io/api/v1/stock/metric?symbol=${symbol}&metric=all&token=${process.env.FINNHUB_API_KEY}`,
        { timeout: 8000 }
      );
      if (res.data?.metric) {
        const m = res.data.metric;

        const revenueGrowth3Y = (m['revenueGrowth3Y'] || 0) / 100;
        const revenueGrowthYoY = (m.revenueGrowthTTMYoy || 0) / 100;
        const grossMargin   = (m.grossMarginTTM || m.grossMarginAnnual || 0) / 100;
        const _fcfRev = m.revenueTTM || m.revenueAnnual || 0;
        // Real free-cash-flow margin only. Operating margin is NOT free cash flow, so it is never used as a stand-in.
        // Providers report capex with either sign, so it is always subtracted as a size. Negative results stay negative.
        const _n = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        const _ocf = _n(m.operatingCashFlowTTM), _capex = _n(m.capitalExpendituresTTM);
        const _fcfFromFlows = _ocf != null && _capex != null ? _ocf - Math.abs(_capex) : null;
        const _fcfPct = _n(m.freeCashFlowMarginTTM) != null ? m.freeCashFlowMarginTTM / 100
          : (_fcfFromFlows != null && _fcfRev > 0 ? _fcfFromFlows / _fcfRev : null);
        const fcfMarginKnown = _fcfPct != null;
        const fcfMarginRaw  = fcfMarginKnown ? _fcfPct : 0;
        const opMarginRaw   = (m.operatingMarginTTM || 0) / 100;
        const fcfConversion = fcfMarginKnown && opMarginRaw > 0 ? Math.min(1.5, fcfMarginRaw / opMarginRaw) : 0.5;

        const marketCap = m.marketCapitalization || 0;

        // Free cash flow amount: reported figure (the provider sends 0 when it has none), else the two flows, else margin x revenue.
        // A negative amount is real and gives a negative yield; unknown stays null.
        const fcfTTM = _n(m.freeCashFlowTTM) ? m.freeCashFlowTTM
                     : _fcfFromFlows ?? (_fcfPct != null && _fcfRev > 0 ? _fcfPct * _fcfRev : null);
        const fcfYield = marketCap > 0 && fcfTTM != null ? fcfTTM / marketCap : null;

        // EV/FCF: EV = market cap + net debt. Net debt = total debt - cash.
        // Finnhub provides totalDebtAnnual and cashAndEquivalentsAnnual in millions
        const totalDebtM  = m.totalDebtAnnual || 0;
        const cashM       = m.cashAndEquivalentsAnnual || 0;
        const netDebtM    = totalDebtM - cashM;
        const evM         = marketCap + netDebtM;
        // EV/FCF: <15 = cheap, 15-25 = fair, >40 = expensive for a compounder
        const evFcf       = (fcfTTM > 0 && evM > 0) ? (evM / fcfTTM) : null;

        const grossMargin5Y = m.grossMargin5Y != null ? m.grossMargin5Y / 100 : null;


        // ── Valuation ratios — all from existing Finnhub metric response ──────
        // No additional API calls needed. These fields are in the same /stock/metric response.
        const peTTM        = m.peTTM        > 0 ? parseFloat(m.peTTM.toFixed(1))        : null;
        const forwardPE    = m.forwardPE    > 0 ? parseFloat(m.forwardPE.toFixed(1))    : null;
        const psTTM        = m.psTTM        > 0 ? parseFloat(m.psTTM.toFixed(2))        : null;
        const pbAnnual     = m.pbAnnual     > 0 ? parseFloat(m.pbAnnual.toFixed(2))     : null;
        const evEbitdaTTM  = m.currentEv    > 0 && m.ebitdaTTM > 0
          ? parseFloat((m.currentEv / m.ebitdaTTM).toFixed(1)) : null;
        const netMarginTTM = m.netMarginTTM != null
          ? parseFloat(m.netMarginTTM.toFixed(2)) : null;
        const epsGrowth3Y  = m['epsGrowth3Y'] != null
          ? parseFloat(m['epsGrowth3Y'].toFixed(2)) : null;

        // PEG ratio: PE / EPS growth rate (use trailing PE and 3Y EPS CAGR)
        // <1 = undervalued relative to growth, >2 = expensive relative to growth
        // Use forward PE if trailing unavailable; use revenue growth as proxy if EPS growth missing
        const _peForPeg  = forwardPE ?? peTTM ?? null;
        const _growthPeg = epsGrowth3Y ?? ((m['revenueGrowth3Y'] || 0));
        const pegRatio   = (_peForPeg != null && _growthPeg > 0)
          ? parseFloat((_peForPeg / _growthPeg).toFixed(2))
          : null;

        const _num = v => typeof v === 'number' && Number.isFinite(v);
        return {
          // Which provider fields really arrived (the values below turn an absent field into 0). Used by the range check.
          has: {
            roic:        _num(m.roicTTM) || _num(m.roiAnnual),
            grossMargin: _num(m.grossMarginTTM) || _num(m.grossMarginAnnual),
            rev3y:       _num(m.revenueGrowth3Y),
            revYoY:      _num(m.revenueGrowthTTMYoy),
            opMargin:    _num(m.operatingMarginTTM) && m.operatingMarginTTM > 0,
            opMarginValue: _num(m.operatingMarginTTM) ? m.operatingMarginTTM / 100 : null,
          },
          roic:          (m.roicTTM || m.roiAnnual || 0) / 100,
          fcfMargin:     fcfMarginRaw,
          fcfMarginKnown,
          // Same precedence as the multibagger screen (total first). A missing value is null, never 0 (0 would read as "no debt").
          debtToEquity:  typeof m['totalDebt/totalEquityAnnual'] === 'number' ? m['totalDebt/totalEquityAnnual']
                       : typeof m['longTermDebt/equityAnnual'] === 'number' ? m['longTermDebt/equityAnnual'] : null,
          revenueGrowth3Y,
          revenueGrowthYoY,
          grossMargin,
          fcfConversion,
          fcfConversionKnown: fcfMarginKnown && opMarginRaw > 0,
          fcfYield,
          evFcf,
          marketCapM:    marketCap,
          _grossMargin5Y: grossMargin5Y,
          dilutionFlag:  null,   // both filled from filed share counts in the main loop
          sharesYoYPct:  null,
          // New valuation ratios
          peTTM,
          forwardPE,
          psTTM,
          pbAnnual,
          evEbitdaTTM,
          netMarginTTM,
          epsGrowth3Y,
          pegRatio,
          _raw: {
            roicPct:            (m.roicTTM || m.roiAnnual || 0),
            grossMarginPct:     (m.grossMarginTTM || m.grossMarginAnnual || 0),
            operatingMarginPct: (m.operatingMarginTTM || 0),
            revenueGrowthPct:   revenueGrowth3Y !== 0
              ? m['revenueGrowth3Y'] || 0
              : (m.revenueGrowthTTMYoy || 0),
            revenueGrowth3YPct: m['revenueGrowth3Y'] || 0,
            fcfMarginPct:       fcfMarginKnown ? fcfMarginRaw * 100 : null,
            fcfYieldPct:        fcfYield != null ? (fcfYield * 100) : null,
            evFcf:              evFcf,
            sharesOutstandingM: null,
            cashM:      m.cashAndEquivalentsAnnual || 0,
            totalDebtM: m.totalDebtAnnual || 0,
            netMarginPct:   netMarginTTM,
            peTTM,
            forwardPE,
            psTTM,
            pegRatio,
          }
        };
      }
    } catch (e) { /* fall through */ }
    return null;
  }

  async fetchTechnicals(symbol, years = 1) {
    try {
      const end   = new Date();
      const start = new Date();
      start.setFullYear(start.getFullYear() - years);
      const res = await axios.get(
        `https://api.polygon.io/v2/aggs/ticker/${symbol}/range/1/day` +
        `/${start.toISOString().split('T')[0]}/${end.toISOString().split('T')[0]}` +
        `?adjusted=true&sort=asc&limit=${years * 300}&apiKey=${process.env.POLYGON_API_KEY}`,
        { timeout: 8000 }
      );
      if (!res.data?.results?.length) return null;
      return this.indicatorsFrom([...res.data.results].sort((a, b) => a.t - b.t));
    } catch (e) {
      logger.warn(`fetchTechnicals failed for ${symbol}: ${e.message}`);
      return null;
    }
  }

  /** Averages, RSI and history from ascending daily bars. */
  indicatorsFrom(historyAscRaw) {
    const N = SCORING_PARAMS.INDICATOR_SESSIONS;
    // an average is only reported when it has its full window
    const average = n => (historyAscRaw.length >= n ? historyAscRaw.slice(-n).reduce((acc, d) => acc + d.c, 0) / n : null);
    const sma200 = average(N.smaLong), sma50 = average(N.smaShort);
    const rsiSeries = this._computeRollingRSI(historyAscRaw, N.rsi);
    const historyAsc = historyAscRaw.map((d, i) => ({ c: d.c, v: d.v, t: d.t, rsi: rsiSeries[i] ?? null }));
    const historyDesc   = [...historyAsc].reverse();
    const todayRsi      = historyAsc[historyAsc.length - 1].rsi;
    const currentVolume = historyDesc[0].v;
    return { rsi: todayRsi, sma200, sma50, currentVolume, historyAsc, historyDesc };
  }

  _computeRollingRSI(priceData, period = 14) {
    const rsi = new Array(priceData.length).fill(null);
    if (priceData.length < period + 1) return rsi;
    let avgGain = 0, avgLoss = 0;
    for (let i = 1; i <= period; i++) {
      const diff = priceData[i].c - priceData[i - 1].c;
      if (diff > 0) avgGain += diff;
      else          avgLoss += Math.abs(diff);
    }
    avgGain /= period;
    avgLoss /= period;
    const calcRsi = (g, l) => l === 0 ? 100 : 100 - (100 / (1 + g / l));
    rsi[period] = calcRsi(avgGain, avgLoss);
    for (let i = period + 1; i < priceData.length; i++) {
      const diff = priceData[i].c - priceData[i - 1].c;
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? Math.abs(diff) : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      rsi[i] = calcRsi(avgGain, avgLoss);
    }
    return rsi;
  }

  async fetchRatings(symbol) {
    try {
      const res = await axios.get(
        `https://finnhub.io/api/v1/stock/recommendation?symbol=${symbol}&token=${process.env.FINNHUB_API_KEY}`,
        { timeout: 8000 }
      );
      if (!res.data?.length) return null;
      const current = res.data[0];
      const prior   = res.data[1] ?? null;
      return { ...current, _prior: prior };
    } catch (e) { /* fall through */ }
    return null;
  }

  async fetchInsider(symbol) {
    const NON_ECONOMIC = new Set(['A', 'F', 'M', 'G', 'X', 'D']);

    try {
      const payload = {
        query: `issuer.tradingSymbol:${symbol}`,
        from: '0', size: '100',
        sort: [{ transactionDate: 'desc' }]
      };
      const res = await axios.post(
        `https://api.sec-api.io/insider-trading?token=${process.env.SEC_API_KEY}`,
        payload, { timeout: 8000 }
      );
      const trades = res.data.transactions || (Array.isArray(res.data) ? res.data : []);

      if (trades.length > 0) {
        let totalBought = 0, totalSold = 0, totalRawBought = 0;
        const sixMonthsAgo = new Date();
        sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - SCORING_PARAMS.INSIDER.lookbackMonths);
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - SCORING_PARAMS.INSIDER.clusterDays);
        const recentBuyers = new Set();
        let unpriced = false;          // a buy or sale with no price makes the dollar totals unknown, never $1

        const titleWeight = (title) => {
          const W = SCORING_PARAMS.INSIDER.titleWeights;
          if (!title) return W.other;
          const t = title.toUpperCase();
          if (t.includes('CEO') || t.includes('CHIEF EXEC') ||
              t.includes('CFO') || t.includes('CHIEF FIN'))  return W.chiefExecutiveOrFinance;
          if (t.includes('COO') || t.includes('PRESIDENT') ||
              t.includes('CHIEF OPE'))                       return W.operatingOrPresident;
          return W.other;
        };

        const seen = new Map();
        const dedupedTrades = [];
        for (const trade of trades) {
          const cik  = trade.reportingCik || trade.reporterCik || '';
          const date = trade.transactionDate || trade.filingDate || '';
          const code = (trade.transactionCode || trade.code || '').trim();
          const key  = `${cik}|${date}|${code}|${trade.shares || trade.securitiesTransacted || ''}|${trade.pricePerShare || trade.price || ''}`;
          if (!seen.has(key)) {
            seen.set(key, true);
            dedupedTrades.push(trade);
          }
        }

        dedupedTrades.forEach(trade => {
          const formType = (trade.formType || '').trim();
          if (formType === '5' || formType === '5/A') return;

          const tradeDate = new Date(trade.transactionDate || trade.filingDate);
          if (tradeDate < sixMonthsAgo) return;

          const shares = parseFloat(trade.shares || trade.securitiesTransacted || 0);
          const price  = parseFloat(trade.pricePerShare || trade.price || 0);
          const code   = (trade.transactionCode || trade.code || '').trim();
          const title  = trade.reportingOwnerRelationship?.officerTitle || trade.officerTitle || '';
          const tw     = titleWeight(title);

          if (shares <= 0) return;
          if (NON_ECONOMIC.has(code)) return;

          if (code === 'P') {
            if (!(price > 0)) { unpriced = true; return; }
            const rawVal = shares * price;
            totalBought    += rawVal * tw;
            totalRawBought += rawVal;
            if (tradeDate >= thirtyDaysAgo) {
              // B3 FIX: Math.random() created a new unique ID every run, inflating cluster30d.
              // Use stable fields: reportingCik → reportingName → officerTitle → filingDate
              const buyerId = trade.reportingCik || trade.reportingName || trade.reporterName || title || trade.filingDate;
              recentBuyers.add(buyerId);
            }
            return;
          }

          if (code === 'S') {
            const is10b51 = trade.is10b51 ?? trade.automaticTransaction ?? false;
            const weight   = is10b51 ? SCORING_PARAMS.INSIDER.plannedSaleWeight : 1.0;
            if (!(price > 0)) { unpriced = true; return; }
            totalSold += shares * price * weight;
            return;
          }
        });

        if (unpriced) return null;
        return {
          bought:     totalBought,
          sold:       totalSold,
          cluster30d: recentBuyers.size,
          rawBought:  totalRawBought,
          _source:    'sec-api',
        };
      }
    } catch (e) { logger.warn(`  Insider feed unavailable for ${symbol}: ${e.message}`); }
    // No fallback: the other feed gives only a ratio, and turning it into dollars invented trades. Unknown stays unknown.
    return null;
  }

  calculateScore(priceData, fundamentals, technicals, ratings, analyzedNews, insiderData, capexException = false, newsScoreOverride = null, isETF = false, expenseRatio = null, recent8K = null, P = SCORING_PARAMS) {   // P: a rule set, used by the shadow experiments
    let fundScore = 5, techScore = 5, ratingScore = 5, newsScore = 5, insiderScore = 5;
    if (insiderData?._source === 'finnhub') insiderData = null;   // an older cached ratio-to-dollars record is not data
    const _missing = [];   // components whose value is an assumed neutral because the input was unavailable (shown, never hidden)
    let adjFcfMargin = null, businessScore = null;   // business score: quality with no share-price input
    let drivers = null;                              // what the cash-flow inputs did, for the before-and-after table

    if (fundamentals) {
      let roicS = Math.max(0, Math.min(10, ((fundamentals.roic - P.ROIC_FLOOR) / P.ROIC_RANGE) * 10));

      if (fundamentals._earningsQualityFlag === 'risk' && !capexException) {
        roicS = Math.min(roicS, 5.0);
        logger.warn(`  🔒 ROIC capped at neutral (earnings quality risk — OCF < 0, GAAP income > 0)`);
      }

      const _gm5y = fundamentals._grossMargin5Y ?? null;
      const _gmNow = fundamentals.grossMargin ?? 0;
      const _atCyclicalPeak = _gm5y != null && _gm5y > 0.02 && _gmNow > _gm5y * P.CYCLICAL_PEAK_MULTIPLE;
      if (_atCyclicalPeak) {
        logger.warn(`  ⚠️ CYCLICAL PEAK SIGNAL: current gross margin ${(_gmNow*100).toFixed(1)}% is >150% of 5Y avg ${(_gm5y*100).toFixed(1)}%`);
      }

      adjFcfMargin = fundamentals.fcfMargin;
      const rawFcfMargin = fundamentals.fcfMargin;

      if (fundamentals.sbcMillions != null && fundamentals.sbcMillions > 0
          && fundamentals.marketCapM > 0
          && (fundamentals.fcfYield != null || (fundamentals.fcfMarginKnown !== false && fundamentals.fcfMargin <= 0))) {
        const fcfMillions = fundamentals.fcfYield != null ? fundamentals.fcfYield * fundamentals.marketCapM : 0;
        if (fcfMillions > 0) {
          const sbcAsFcfFraction = fundamentals.sbcMillions / fcfMillions;
          fundamentals._sbcAsFcfRatio = sbcAsFcfFraction;
          adjFcfMargin = Math.max(0, fundamentals.fcfMargin * (1 - sbcAsFcfFraction));
          if (Math.abs(adjFcfMargin - rawFcfMargin) > 0.005) {
            logger.info(`  💰 SBC adj: FCF ${(rawFcfMargin*100).toFixed(1)}% → ${(adjFcfMargin*100).toFixed(1)}% (SBC ${(sbcAsFcfFraction*100).toFixed(0)}% of true FCF)`);
          }
        } else {
          fundamentals._sbcAsFcfRatio = 10.0;
          adjFcfMargin = 0;
          logger.warn(`  ⚠️ SBC penalty: negative FCF + $${fundamentals.sbcMillions.toFixed(0)}M SBC → max moat penalty applied`);
        }
      }

      let fcfS = Math.max(0, Math.min(10, (adjFcfMargin / P.FCF_MARGIN_DIVISOR) * 10));
      if (fundamentals.fcfMarginKnown === false) fcfS = 5;   // cash-flow data missing: neutral, never a guess

      // ── Debt/Equity ───────────────────────────────────────────────────────
      // Negative equity is its own state: liabilities exceed assets. Holding cash does not turn it into "no debt".
      let deS;
      if (fundamentals.debtToEquity == null) {
        deS = 5;                       // missing, not zero debt: neutral for this component only, and listed in score_breakdown.missing
        _missing.push('debt_equity');
      } else if (fundamentals.debtToEquity < 0) {
        deS = P.NEGATIVE_EQUITY_SCORE;
        logger.warn(`  ⚠️ NEGATIVE EQUITY: D/E=${fundamentals.debtToEquity.toFixed(2)}`);
      } else {
        deS = Math.max(0, Math.min(10, 10 - ((fundamentals.debtToEquity / P.DEBT_EQUITY_ZERO_SCORE_AT) * 10)));
      }

      // ── Dual-window revenue growth ────────────────────────────────────────
      const yoy  = fundamentals.revenueGrowthYoY  ?? 0;
      const cagr = fundamentals.revenueGrowth3Y   ?? 0;
      const yoyS  = Math.max(0, Math.min(10, P.REV_GROWTH_NEUTRAL_SCORE + (yoy  / P.REV_GROWTH_DIVISOR)));
      const cagrS = Math.max(0, Math.min(10, P.REV_GROWTH_NEUTRAL_SCORE + (cagr / P.REV_GROWTH_DIVISOR)));
      const has3 = fundamentals.has?.rev3y ?? cagr !== 0, has1 = fundamentals.has?.revYoY ?? yoy !== 0;   // a real 0% is a value
      let revGS;
      if (has3 && has1) {
        revGS = (yoyS * P.REV_BLEND.yoy) + (cagrS * P.REV_BLEND.cagr);
      } else if (has3) {
        revGS = cagrS;
      } else {
        revGS = yoyS;
      }
      // F-004 FIX: threshold lowered from 0.10 to 0.05. A 9.9% CAGR accelerating to 20% YoY
      // is a genuine compounder signal, not a recovery bounce. Only cap truly low-CAGR (<5%) stocks.
      const LB = P.LOW_BASE;
      if (has3 && has1 && yoy > cagr * LB.multiple && cagr < LB.cagrBelow) {
        revGS = Math.min(revGS, LB.cap);
      }

      if (capexException) fcfS = Math.min(10, fcfS + P.CAPEX_FCF_BONUS);

      // ── Hypergrowth detection ─────────────────────────────────────────────
      const _isHypergrowth = (
        cagr > P.HYPERGROWTH_CAGR_MIN &&
        (fundamentals.grossMargin ?? 0) > P.HYPERGROWTH_GM_MIN &&
        !_atCyclicalPeak
      );

      const FW = P.FUND_WEIGHTS[_isHypergrowth ? 'hypergrowth' : 'standard'];
      fundScore = (roicS * FW.roic) + (fcfS * FW.fcf) + (deS * FW.debt) + (revGS * FW.growth);
      fundamentals._hypergrowthMode = _isHypergrowth;

      if (_atCyclicalPeak) {
        fundScore = Math.min(fundScore, P.CYCLICAL_PEAK_SCORE_CAP);
        fundamentals._cyclicalPeakFlag = true;
      } else {
        fundamentals._cyclicalPeakFlag = false;
      }

      // ── Enhanced Moat Score (display-only, never feeds composite) ─────────
      const gmPct = fundamentals.grossMargin ?? 0;
      // Moat GM range fixed: was 20-26% (every tech stock trivially maxed).
      // Now 30-80% range: LLY at 83% GM = 10, EME at 20% GM = 0. Meaningful.
      const MO = P.MOAT;
      const gmS   = Math.max(0, Math.min(10, (gmPct - MO.grossMarginFloor) / MO.grossMarginStep));
      const fcfConvS = Math.max(0, Math.min(10, (fundamentals.fcfConversion ?? 0.5) * MO.conversionScale));
      const roicVsHurdleS = Math.max(0, Math.min(10, ((fundamentals.roic - MO.roicHurdle) / MO.roicRange) * 10));

      // SBC dilution penalty: uses _sbcAsFcfRatio = SBC/FCF computed in the SBC block above.
      // This is the direct ratio of SBC to true FCF (fcfYield × marketCap) — no extra arithmetic.
      // Example: CRWD SBC≈$1.1B, true FCF≈$150M → ratio≈7.3 → sbcPenalty = 2.5 (heavy).
      // This correctly hammers companies where SBC is destroying most of the FCF shareholders see.
      let sbcPenalty = 0;
      const _sbcRatio = fundamentals._sbcAsFcfRatio ?? null;
      if (_sbcRatio != null) {
        if (_sbcRatio > P.SBC_HEAVY_THRESHOLD) sbcPenalty = MO.sbcHeavyPenalty;
        else if (_sbcRatio > P.SBC_WATCH_THRESHOLD) sbcPenalty = MO.sbcWatchPenalty;
      }

      const fcfYieldMoatAdj = fundamentals.fcfYield != null
        ? (fundamentals.fcfYield < P.MOAT_FCF_YIELD.low ? -MO.yieldAdjustment : fundamentals.fcfYield > P.MOAT_FCF_YIELD.high ? MO.yieldAdjustment : 0)
        : 0;

      const rawMoat = (roicVsHurdleS * MO.weights.hurdle) + (gmS * MO.weights.grossMargin) + (cagrS * MO.weights.growth) + (fcfConvS * MO.weights.conversion);
      fundamentals._moatScore = Math.max(0, Math.min(10,
        parseFloat((rawMoat - sbcPenalty + fcfYieldMoatAdj).toFixed(1))
      ));

      fundamentals._sbcPenalty = sbcPenalty;
      const moatWithoutPrice = Math.max(0, Math.min(10, rawMoat - sbcPenalty));
      businessScore = +Math.max(0, Math.min(10, fundScore * (1 - P.MOAT_BLEND) + moatWithoutPrice * P.MOAT_BLEND)).toFixed(2);

      // Blend moat into fundScore (20% weight) — moat was display-only, now drives score.
      // For a compounder, moat durability IS the primary long-term thesis signal.
      const _preMoatFundScore = fundScore;
      fundScore = Math.max(0, Math.min(10,
        parseFloat((_preMoatFundScore * (1 - P.MOAT_BLEND) + fundamentals._moatScore * P.MOAT_BLEND).toFixed(2))
      ));

      // Valuation adjuster (FCF yield modifier) — F-004-ZA.
      // fundScore has no valuation component without this: quality at 150x FCF = same as 15x FCF.
      // Small modifier (+0.7 to -1.8). Quality stays primary but price matters too.
      if (fundamentals.fcfYield != null) {
        // a rule set may take stock pay out of the yield used for price: one after-pay treatment, no separate penalty
        const fy = P.SBC_IN_VALUATION && fundamentals.fcfYield != null && fundamentals.sbcMillions > 0 && fundamentals.marketCapM > 0
          ? fundamentals.fcfYield - fundamentals.sbcMillions / fundamentals.marketCapM : fundamentals.fcfYield;
        const valuationAdj = (P.FCF_YIELD_ADJ.find(([min]) => fy > min) || [0, P.FCF_YIELD_ADJ_FLOOR])[1];
        drivers = { fcfYield: fy, valuationAdj };
        const _preValFundScore = fundScore;
        fundScore = Math.max(0, Math.min(10, fundScore + valuationAdj));
        if (Math.abs(valuationAdj) >= 0.4) {
          logger.info('  💎 Valuation: FCF yield ' + (fy*100).toFixed(1) + '% adj '
            + (valuationAdj >= 0 ? '+' : '') + valuationAdj
            + ' → fundScore ' + _preValFundScore.toFixed(1) + ' → ' + fundScore.toFixed(1));
        }
      }
    }

    if (technicals && priceData?.price) {
      const price = priceData.price;

      const T = P.TREND;
      const trend = (sma, fullMove) => (sma > 0 ? Math.max(0, Math.min(10, 5 + ((((price - sma) / sma) / fullMove) * 5))) : 5);
      const trendS = (trend(technicals.sma200, T.fullMove200) * T.weight200) + (trend(technicals.sma50, T.fullMove50) * T.weight50);

      // Buy-the-dip reading: deep oversold scores as high as a healthy uptrend, overbought is penalised.
      const rsi = technicals.rsi, R = P.RSI_SCORES;
      let rsiS = 5;                    // no RSI: neutral, and the component is listed as missing
      if (Number.isFinite(rsi)) rsiS = (R.below.find(([x]) => rsi < x) || R.upTo.find(([x]) => rsi <= x) || [null, R.above])[1];

      techScore = (trendS * T.shareOfTechnical) + (rsiS * (1 - T.shareOfTechnical));
    }

    if (ratings) {
      const total = (ratings.strongBuy || 0) + (ratings.buy || 0) + (ratings.hold || 0) + (ratings.sell || 0) + (ratings.strongSell || 0);
      if (total > 0) {
        const bullish = (ratings.strongBuy || 0) + (ratings.buy || 0);
        const bearish = (ratings.sell || 0) + (ratings.strongSell || 0);
        ratingScore = Math.max(0, Math.min(10, ((bullish / total) * 10) - ((bearish / total) * 10 * P.RATINGS.bearishWeight)));

        if (ratings._prior) {
          const priorTotal = (ratings._prior.strongBuy || 0) + (ratings._prior.buy || 0)
                           + (ratings._prior.hold || 0) + (ratings._prior.sell || 0)
                           + (ratings._prior.strongSell || 0);
          if (priorTotal > 0) {
            const priorBullishPct = ((ratings._prior.strongBuy || 0) + (ratings._prior.buy || 0)) / priorTotal;
            const currBullishPct  = bullish / total;
            const delta           = currBullishPct - priorBullishPct;
            const revisionAdj = Math.max(-P.RATINGS.revisionCap, Math.min(P.RATINGS.revisionCap, delta * P.RATINGS.revisionScale));
            ratingScore = Math.max(0, Math.min(10, ratingScore + revisionAdj));
          }
        }
      }
    }

    // B12 FIX: guard against null, undefined, and NaN (null = no news logged = neutral 5.0)
    if (newsScoreOverride !== null && newsScoreOverride !== undefined && !Number.isNaN(newsScoreOverride)) {
      newsScore = newsScoreOverride;
      logger.info(`  📰 Using intraday news score: ${newsScore.toFixed(2)}`);
    } else if (analyzedNews?.length > 0) {
      const avgSentiment  = analyzedNews.reduce((s, i) => s + i.sentiment.score, 0) / analyzedNews.length;
      const avgImportance = analyzedNews.reduce((s, i) => s + i.importance,      0) / analyzedNews.length;
      const NF = P.NEWS_FORMULA;
      newsScore = 5 + (avgSentiment * NF.sentimentScale);
      newsScore += avgSentiment > 0 ? (avgImportance / NF.importanceDivisor) : -(avgImportance / NF.importanceDivisor);
      newsScore = Math.max(0, Math.min(10, newsScore));
    }

    if (insiderData) {
      // INSIDER_MIN_BUY_USD from SCORING_PARAMS
      const { bought, sold, cluster30d = 0 } = insiderData;
      const rawBought = insiderData.rawBought ?? bought;

      // The buy floor filters token purchases.
      const effectiveBought = rawBought >= P.INSIDER_MIN_BUY_USD ? bought : 0;
      const IN = P.INSIDER;
      const clusterBonus = (IN.clusterBonus.find(([buyers]) => cluster30d >= buyers) || [0, 0])[1];
      const overSell = IN.buyOverSell.find(([multiple]) => effectiveBought > sold * multiple);

      if      (effectiveBought > 0 && sold === 0)  insiderScore = Math.min(10, IN.buyOnlyScore + clusterBonus);
      else if (overSell)                           insiderScore = Math.min(10, overSell[1] + clusterBonus);
      else if (sold > 0 && effectiveBought === 0)  insiderScore = sold > IN.heavySellUsd ? IN.heavySellScore : IN.sellScore;
      else if (sold > bought * IN.netSellMultiple) insiderScore = IN.netSellMultipleScore;
      else if (sold > bought)                      insiderScore = IN.netSellScore;
      else                                         insiderScore = IN.neutralScore;
    }

    // ── 8-K / 6-K material event adjustment ────────────────────────────────────
    // Applies scoreAdj from the most recent material filing to newsScore.
    // Recency decay: full weight on day 0, 15% at day 60. Critical events
    // (bankruptcy, delisting) override the final score to 0 and set a flag.
    // This was previously decoration-only — now directly affects the composite.
    let _8kCriticalOverride = false;
    if (recent8K?.scoreAdj != null && recent8K.scoreAdj !== 0) {
      const daysOld   = recent8K.daysOld ?? 0;
      const decayMul  = Math.max(P.EVENT_8K_MIN_DECAY, 1 - daysOld / P.EVENT_8K_LOOKBACK_DAYS);
      const adj       = recent8K.scoreAdj * decayMul;
      if (recent8K.hint === 'critical') {
        _8kCriticalOverride = true;
        logger.warn(`  🚨 CRITICAL 8-K: ${recent8K.label} — score overridden to 0`);
      } else {
        newsScore = Math.max(0, Math.min(10, newsScore + adj));
        logger.info(`  📋 8-K adj: ${adj >= 0 ? '+' : ''}${adj.toFixed(2)} (${recent8K.item} "${recent8K.label}", ${daysOld.toFixed(0)}d old, decay=${decayMul.toFixed(2)})`);
      }
    }

    // Which components rest on real data (used for coverage and the missing list)
    const _hasNewsInput = newsScoreOverride !== null && newsScoreOverride !== undefined && !Number.isNaN(newsScoreOverride);
    const _present = {
      fund:    !isETF && !!fundamentals,
      tech:    !!(priceData?.price && technicals && technicals.sma200 > 0 && technicals.sma50 > 0 && Number.isFinite(technicals.rsi)),
      rating:  !!ratings && ((ratings.strongBuy || 0) + (ratings.buy || 0) + (ratings.hold || 0) + (ratings.sell || 0) + (ratings.strongSell || 0)) > 0,
      news:    _hasNewsInput || (analyzedNews?.length > 0),
      insider: !!insiderData,
    };

    // Weights come from src/shared/params.json (scoringProfiles); the profile and weights used are stored with the score so the
    // intraday news job re-weights with exactly what built this number.
    let profile;
    if (isETF) profile = (ratings === null || ratings === undefined) ? 'etf_no_ratings' : 'etf_with_ratings';
    else       profile = insiderData === null ? 'stock_no_insider' : 'stock_with_insider';
    const _weights = PARAMS.scoringProfiles[profile];
    for (const k of Object.keys(_weights)) if (!_present[k] && !_missing.includes(k)) _missing.push(k);
    const _coverage = coverageOf(_weights, _present);

    let finalScore;
    if (isETF) {
      finalScore = applyWeights(profile, { fund: fundScore, tech: techScore, news: newsScore, rating: ratingScore, insider: insiderScore });
      const er = typeof expenseRatio === 'number' ? expenseRatio : null;
      if (er != null) {
        const erPenalty = (P.ETF_EXPENSE_PENALTY.find(([below]) => er < below) || [0, P.ETF_EXPENSE_PENALTY_MAX])[1];
        finalScore = Math.max(0, finalScore - erPenalty);
      }
    } else {
      finalScore = applyWeights(profile, { fund: fundScore, tech: techScore, news: newsScore, rating: ratingScore, insider: insiderScore });
    }
    const _finalTotal = _8kCriticalOverride ? 0 : Math.max(0, Math.min(10, finalScore));

    return {
      total:               _finalTotal,
      fund:                fundScore,
      tech:                techScore,
      rating:              ratingScore,
      news:                newsScore,
      insider:             insiderScore,
      _adjFcfMargin:       adjFcfMargin,
      business:            businessScore,
      _8kCriticalOverride,
      drivers:             { fcfYield: drivers?.fcfYield ?? null, valuationAdj: drivers?.valuationAdj ?? 0, sbcPenalty: fundamentals?._sbcPenalty ?? 0 },
      profile,
      weights:             { ..._weights },
      coverage:            _coverage,
      missing:             _missing,
    };
  }

  getSignal(score, marketRegime = 'NORMAL') {
    return scoreBand(score, marketRegime);   // the one banding function (lib/shared/score-band.js), regime-aware
  }
}

// ─── SEC EDGAR — STOCK-BASED COMPENSATION ────────────────────────────────────

const _cikCache = {};

async function getEdgarCIK(symbol) {
  // Shared SEC client: one ticker->CIK download per process (24h Redis copy), real contact in the User-Agent, throttled.
  if (_cikCache[symbol]) return _cikCache[symbol];
  try {
    const rc = await getRedisClient().catch(() => null);
    const cik = await getCik(symbol, { redis: rc });
    if (cik) _cikCache[symbol] = cik;
    return cik;
  } catch (e) {
    logger.warn(sanitizeMsg(`EDGAR CIK lookup failed for ${symbol}: ${e.message}`));
    return null;
  }
}

async function fetchSECStockBasedComp(symbol) {
  try {
    const cik = await getEdgarCIK(symbol);
    if (!cik) return null;

    const res = await secGet(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/us-gaap/ShareBasedCompensation.json`, { timeout: 10000 });

    const units = res.data?.units?.USD;
    if (!units?.length) return null;

    const annual = units
      .filter(f => f.form === '10-K' && f.end && f.val > 0)
      .sort((a, b) => new Date(b.end) - new Date(a.end));

    if (!annual.length) return null;

    const latestSBC = annual[0].val / 1_000_000;
    return parseFloat(latestSBC.toFixed(2));
  } catch (e) {
    if (e.response?.status !== 404) {
      logger.warn(`SEC EDGAR SBC fetch failed for ${symbol}: ${e.message}`);
    }
    return null;
  }
}

// ─── IFRS / US-GAAP DETECTION ────────────────────────────────────────────────

const _accountingStdCache = {};

async function detectAccountingStandard(symbol) {
  if (_accountingStdCache[symbol]) return _accountingStdCache[symbol];
  try {
    const cik = await getEdgarCIK(symbol);
    if (!cik) return 'UNKNOWN';
    const res = await secGet(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { timeout: 10000 });
    const facts = res.data?.facts ?? {};
    const std = facts['ifrs-full'] ? 'IFRS'
              : facts['us-gaap']   ? 'US-GAAP'
              : 'UNKNOWN';
    _accountingStdCache[symbol] = std;
    return std;
  } catch (e) {
    _accountingStdCache[symbol] = 'UNKNOWN';
    return 'UNKNOWN';
  }
}

// ─── SEC EDGAR 8-K / 6-K MATERIAL EVENT WATCHER ─────────────────────────────
//
// Improvements vs original:
//   - Expanded MATERIAL_ITEMS to 14 items (was 7) including bankruptcy/delisting
//   - Each item carries a scoreAdj for use in calculateScore()
//   - Matches 8-K/A amendments (not just 8-K)
//   - For ADRs (type='DR'), also queries 6-K (foreign equivalent of 8-K)
//   - Lookback extended to 60 days (was 30) with recency decay in calculateScore
//   - Returns daysOld so calculateScore can apply decay without re-computing

const MATERIAL_ITEMS_8K = {
  '1.03': { label: 'BANKRUPTCY / RECEIVERSHIP',   hint: 'critical',  icon: '🚨', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['1.03'] },
  '3.01': { label: 'DELISTING NOTICE',            hint: 'critical',  icon: '🚫', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['3.01'] },
  '4.02': { label: 'Non-Reliance on Financials',  hint: 'negative',  icon: '🚨', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['4.02'] },
  '2.05': { label: 'Material Impairment',         hint: 'negative',  icon: '📉', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['2.05'] },
  '1.02': { label: 'Agreement Terminated',        hint: 'negative',  icon: '❌', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['1.02'] },
  '4.01': { label: 'Auditor Change',              hint: 'negative',  icon: '⚠️', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['4.01'] },
  '2.03': { label: 'New Debt Obligation',         hint: 'negative',  icon: '💸', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['2.03'] },
  '5.01': { label: 'Change in Control',           hint: 'negative',  icon: '👔', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['5.01'] },
  '2.02': { label: 'Earnings Release',            hint: 'neutral',   icon: '📊', scoreAdj:  0   },
  '5.02': { label: 'Director/Officer Change',     hint: 'neutral',   icon: '👔', scoreAdj:  0   },
  '7.01': { label: 'Reg FD Disclosure',           hint: 'neutral',   icon: '📢', scoreAdj:  0   },
  '8.01': { label: 'Other Material Event',        hint: 'neutral',   icon: '📌', scoreAdj:  0   },
  '1.01': { label: 'Material Agreement',          hint: 'neutral',   icon: '📋', scoreAdj:  0   },
  '2.01': { label: 'Acquisition Completed',       hint: 'positive',  icon: '🤝', scoreAdj: SCORING_PARAMS.EVENT_8K_SCORE['2.01'] },
};

async function fetchRecent8K(symbol, instrumentIsADR = false) {
  try {
    const cik = await getEdgarCIK(symbol);
    if (!cik) return null;

    const res = await secGet(`https://data.sec.gov/submissions/CIK${cik}.json`, { timeout: 10000 });

    const filings = res.data?.filings?.recent;
    if (!filings?.form?.length) return null;

    const sixtyDaysAgo = new Date();
    sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);

    const targetForms = instrumentIsADR
      ? new Set(['6-K', '6-K/A'])
      : new Set(['8-K', '8-K/A']);

    for (let i = 0; i < filings.form.length; i++) {
      const formType = filings.form[i];
      if (!targetForms.has(formType)) continue;

      const filingDate = new Date(filings.filingDate[i]);
      // E-002 FIX: continue not break — EDGAR order not guaranteed to be strictly newest-first.
      // A single out-of-order filing would cause break to exit early, missing critical events.
      if (filingDate < sixtyDaysAgo) continue;

      const isAmendment = formType.endsWith('/A');
      const daysOld = (Date.now() - filingDate.getTime()) / 86_400_000;

      // 6-K handling — no standardised item codes, classify by description keywords
      // F02 FIX: both ternary branches were 'neutral' — now checks for negative events.
      if (formType === '6-K' || formType === '6-K/A') {
        const desc = (filings.primaryDocument?.[i] || filings.items?.[i] || '').toLowerCase();
        const NEGATIVE_6K = ['default', 'restat', 'adverse', 'impairment', 'delist', 'bankrupt', 'material weak', 'going concern'];
        const isNeg6K  = NEGATIVE_6K.some(k => desc.includes(k));
        const hint6K   = isNeg6K ? 'negative' : 'neutral';
        const scoreAdj6K = isNeg6K ? SCORING_PARAMS.EVENT_8K_SCORE['6-K-adverse'] : 0;
        return {
          item: '6-K',
          label:    isNeg6K ? 'Foreign Adverse Event' : 'Foreign Interim Report',
          hint:     hint6K,
          icon:     isNeg6K ? '⚠️' : '🌍',
          scoreAdj: scoreAdj6K,
          filedDate: filings.filingDate[i], daysOld, isAmendment,
        };
      }

      const items = (filings.items?.[i] || '').split(',').map(s => s.trim());
      for (const item of items) {
        const meta = MATERIAL_ITEMS_8K[item];
        if (meta) {
            // 3.01 alone does not say whether this is trouble or a change of exchange: read the filing
            let notice = null;
            if (item === '3.01') {
              try {
                const doc = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${filings.accessionNumber[i].replace(/-/g, '')}/${filings.primaryDocument[i]}`;
                notice = classifyListingNotice((await secGet(doc, { timeout: 10000, responseType: 'text' })).data);
              } catch (e) { notice = 'unclear'; logger.warn(`  Could not read the 3.01 filing for ${symbol}: ${e.message}`); }
            }
            return {
              notice,
              item, isAmendment, daysOld,
            label:     meta.label,
            hint:      meta.hint,
            icon:      meta.icon,
            scoreAdj:  meta.scoreAdj,
            filedDate: filings.filingDate[i],
          };
        }
      }
    }

    return null;
  } catch (e) {
    if (e.response?.status !== 404) {
      logger.warn(`8-K/6-K watcher failed for ${symbol}: ${e.message}`);
    }
    return null;
  }
}

// ─── SUPABASE WRITERS ─────────────────────────────────────────────────────────

// ── FIX #7: Retry wrapper for all Supabase RPC calls ─────────────────────────
// Silent data loss on transient DB failure is unacceptable when real money is
// involved. Retries with exponential backoff (2s, 4s, 6s). Logs each attempt.
async function rpcWithRetry(fn, label, maxAttempts = 3, delayMs = 2000) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await fn();
      if (result.error) throw new Error(result.error.message);
      return result;
    } catch (err) {
      if (attempt === maxAttempts) {
        logger.error(`[RPC FAILED after ${maxAttempts} attempts] ${label}: ${err.message}`);
        runIssues.push(`${label}: ${err.message}`);
        throw err;
      }
      logger.warn(`[RPC retry ${attempt}/${maxAttempts}] ${label}: ${err.message}`);
      await new Promise(r => setTimeout(r, delayMs * attempt));
    }
  }
}

async function writeSupabaseDailyMetrics(symbol, scoreObj, priceData, technicals, spyPrice, regimeStatus) {
  const safeSignal = VALID_SIGNALS.includes(regimeStatus) ? regimeStatus : 'HOLD';
  try {
    await rpcWithRetry(
      () => supabase.rpc('upsert_daily_metrics', {
        p_date:          TODAY,
        p_symbol:        symbol,
        p_price:         priceData?.price          ?? 0,
        p_spy_price:     spyPrice                  ?? 0,
        p_volume:        Math.round(technicals?.currentVolume ?? 0),
        p_total_score:   scoreObj.total,
        p_fund_score:    scoreObj.fund,
        p_tech_score:    scoreObj.tech,
        p_analyst_score: scoreObj.rating,
        p_news_score:    scoreObj.news,
        p_insider_score: scoreObj.insider,
        p_signal:        safeSignal
      }),
      `daily_metrics:${symbol}`
    );
  } catch (e) { /* already logged by rpcWithRetry */ }
}

async function writeSupabaseQuarterlyFundamentals(symbol, fundamentals, secCapex, fiscalPeriod = null, sharesOutstandingM = null, rawFcfMargin = null) {
  if (!fundamentals) return;
  try {
    await rpcWithRetry(
      () => supabase.rpc('upsert_fundamentals_snapshot', {
        p_date:                TODAY,
        p_symbol:              symbol,
        p_fiscal_period:       fiscalPeriod ?? null,
        p_roic_pct:            fundamentals.roic              != null ? parseFloat((fundamentals.roic * 100).toFixed(4))            : null,
        // B5 FIX: store raw GAAP FCF margin (p_fcf_margin_pct) AND SBC-adjusted (p_fcf_margin_adj_pct).
        // Raw = what Finnhub reports (GAAP). Adjusted = after SBC deduction (what the score used).
        // Historical trend analysis can now distinguish GAAP degradation from SBC-driven adjustment.
        p_fcf_margin_pct:      rawFcfMargin                   != null ? parseFloat((rawFcfMargin * 100).toFixed(4))                  : null,
        p_fcf_margin_adj_pct:  fundamentals.fcfMargin         != null ? parseFloat((fundamentals.fcfMargin * 100).toFixed(4))        : null,
        p_gross_margin_pct:    fundamentals.grossMargin       != null ? parseFloat((fundamentals.grossMargin * 100).toFixed(4))      : null,
        p_operating_margin_pct: fundamentals._raw?.operatingMarginPct != null ? parseFloat(fundamentals._raw.operatingMarginPct.toFixed(4)) : null,
        p_de_ratio:            fundamentals.debtToEquity      != null ? parseFloat(fundamentals.debtToEquity.toFixed(4))             : null,
        p_revenue_growth_yoy:  fundamentals.revenueGrowthYoY != null ? parseFloat((fundamentals.revenueGrowthYoY * 100).toFixed(4)) : null,
        p_revenue_growth_3y:   fundamentals.revenueGrowth3Y  != null ? parseFloat((fundamentals.revenueGrowth3Y * 100).toFixed(4))  : null,
        p_sbc_millions:        fundamentals.sbcMillions       ?? null,
        p_shares_outstanding_m: sharesOutstandingM            ?? null,
        p_capex_millions:      secCapex?.capex                != null ? parseFloat(Math.abs(secCapex.capex).toFixed(2))             : null,
        p_ocf_millions:        secCapex?.ocf                  != null ? parseFloat(secCapex.ocf.toFixed(2))                         : null,
        p_net_income_millions: secCapex?.netIncome            != null ? parseFloat(secCapex.netIncome.toFixed(2))                   : null,
      }),
      `fundamentals_snapshot:${symbol}`
    );
  } catch (e) { /* already logged by rpcWithRetry */ }
}

async function writeSupabaseRegimeFlags({ symbol, w1, w2, w3, w4, beta, excessReturn, regimeStatus, action, springDays, capexException, qualityScore, rsi }) {
  // A regime row without a real beta and excess return would carry a made-up 1.0 / 0 into the correlation insights
  // (which average excess_return_pct). Not enough aligned history: no row, and the run says so.
  if (!Number.isFinite(beta) || !Number.isFinite(excessReturn) || !regimeStatus) {
    logger.warn(`  regime_flags not written for ${symbol}: beta/excess return unavailable (insufficient aligned history)`);
    return;
  }
  try {
    await rpcWithRetry(
      () => supabase.rpc('upsert_regime_flags', {
        p_date:              TODAY,
        p_symbol:            symbol,
        p_w1_signal:         w1             ?? false,
        p_w2_confirmed:      w2             ?? false,
        p_w3_confirmed:      w3             ?? false,
        p_w4_confirmed:      w4             ?? false,
        p_beta_63d:          beta,
        p_excess_return_pct: excessReturn,
        p_regime_status:     regimeStatus,
        p_action:            action         ?? 'HOLD',
        p_spring_days:       springDays     ?? 0,
        p_capex_exception:   capexException ?? false,
        p_quality_score:     qualityScore   ?? null,
        p_rsi_14:            rsi            ?? null
      }),
      `regime_flags:${symbol}`
    );
  } catch (e) { /* already logged by rpcWithRetry */ }
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────

const sleep = ms => new Promise(r => setTimeout(r, ms));

const CSV_HEADER = 'Date,Symbol,Final_Score,Regime,Action,Price,SpyPrice,Fundamentals,Technicals,Analysts,News,Insiders,Beta,ExcessReturn,W1,W2,W3,W4,SpringDays,CapexException,SharpDrop,ScoreDelta,RunId';

/** Create the file, or correct a stale header line. Data rows are never touched. */
function ensureCsv(csvPath) {
  if (!fs.existsSync(csvPath)) { fs.writeFileSync(csvPath, `${CSV_HEADER}\n`); return; }
  const text = fs.readFileSync(csvPath, 'utf8'), end = text.indexOf('\n');
  if (end >= 0 && text.slice(0, end) !== CSV_HEADER && text.startsWith('Date,')) fs.writeFileSync(csvPath, CSV_HEADER + text.slice(end));
}

function appendCsvRow(csvPath, symbol, scoreObj, priceData, spyPrice, regimeStatus, action, beta, excessReturn, w1, w2, w3, w4, springDays, capexException, sharpDrop = false, scoreDelta = 0) {
  const line = [
    TODAY, symbol,
    scoreObj.total.toFixed(2), regimeStatus, action,
    priceData?.price ?? 0, spyPrice ?? 0,
    scoreObj.fund.toFixed(2), scoreObj.tech.toFixed(2),
    scoreObj.rating.toFixed(2), scoreObj.news.toFixed(2), scoreObj.insider.toFixed(2),
    Number.isFinite(beta) ? beta.toFixed(4) : '', Number.isFinite(excessReturn) ? excessReturn.toFixed(4) : '',
    w1 ? 1 : 0, w2 ? 1 : 0, w3 ? 1 : 0, w4 ? 1 : 0,
    springDays ?? 0, capexException ? 1 : 0,
    sharpDrop ? 1 : 0, (scoreDelta ?? 0).toFixed(2),
    process.env.GITHUB_RUN_ID || ''
  ].join(',') + '\n';
  fs.appendFileSync(csvPath, line);
}

// BUG-002 FIX: return null (not 0) when history is insufficient — consistent with computeNdReturn.
// A silent 0 pushes spyReturn21d to 0 → marketRegime forced to NORMAL when SPY data is missing.
function compute21dReturn(historyAsc) {
  return R.nBarReturnPct(historyAsc, 21);   // shared: null (never 0) when history is too short
}

/**
 * computeNdReturn — general n-day return on a full price history.
 * B1 FIX: compute21dReturn(historyAsc.slice(-8)) produced NaN because
 * slice(-8).length=8, then [8-21]=-13 → undefined → NaN → spring signals
 * never fired. This function takes the full history and indexes correctly.
 */
function computeNdReturn(historyAsc, n) {
  return R.nBarReturnPct(historyAsc, n);
}

function computeMaxDrawdown(historyAsc) {
  if (!historyAsc || historyAsc.length < 10) return null;
  const window = historyAsc.slice(-252);
  let peak = -Infinity;
  let maxDD = 0;
  for (const bar of window) {
    if (bar.c > peak) peak = bar.c;
    const dd = (bar.c - peak) / peak;
    if (dd < maxDD) maxDD = dd;
  }
  return parseFloat((maxDD * 100).toFixed(2));
}

async function getPreviousSpringDays(symbol) {
  const { data } = await supabase
    .from('regime_flags')
    .select('spring_days, action')
    .eq('symbol', symbol)
    .lt('date', TODAY)    // the previous session row (never today's, so a same-day re-run cannot count a spring day twice)
    .order('date', { ascending: false })
    .limit(1);
  if (!data?.length) return 0;
  const prev = data[0];
  if (!prev?.action) return 0;
  return ['SPRING_CANDIDATE', 'SPRING_CONFIRMED'].includes(prev.action) ? (prev.spring_days ?? 0) : 0;
}

// F06: getIntradayNewsScore() removed — dead code. Replaced by the batch query
// (intradayNewsMap) built before the stock loop. See 'batch intraday news' block.

// ─── INSIDER CACHE HELPER ──────────────────────────────────────────────────────

async function fetchInsiderCached(symbol, storage) {
  const cacheKey = `insider_cache_${symbol}`;
  try {
    const rc = await getRedisClient();
    if (rc) {
      const redisRaw = await rc.get(cacheKey).catch(() => null);
      if (redisRaw) return JSON.parse(redisRaw);
    }
  } catch (e) { /* cache miss */ }

  const _localAnalyzer = new PriceAnalyzer();
  const fresh = await _localAnalyzer.fetchInsider(symbol);

  if (fresh !== null) {
    try {
      const rc = await getRedisClient();
      if (rc) await rc.set(cacheKey, JSON.stringify(fresh), { EX: 604800 });
    } catch (e) { /* write failure non-critical */ }
  }

  return fresh;
}

// ─── MAIN PIPELINE ────────────────────────────────────────────────────────────

/** Old and new verdict side by side, on the run's Summary page in GitHub Actions. */
function writeRangeSummary(rows) {
  if (!rows.length) return;
  const text = r => r.verdict ?? (r.state === 'RANGE_SPANS_BANDS' ? `Unclear (${r.atLeast} to ${r.atMost})` : r.state);
  const table = ['### Old and new verdicts (new one is a trial: no live signal uses it)', '',
    '| Stock | Score today | Band today | New range | New verdict | Weighted inputs % | Missing | From SEC |', '|---|---|---|---|---|---|---|---|',
    ...rows.map(r => `| ${r.symbol} | ${r.current.score.toFixed(2)} | ${r.current.band} | ${r.range ? `${r.range[0].toFixed(2)} to ${r.range[1].toFixed(2)}` : '-'} | ${text(r)} | ${r.coverage == null ? '-' : Math.round(r.coverage * 100)} | ${r.missing.join(', ') || '-'} | ${r.sources || '-'} |`)].join('\n');
  logger.info(`\n${table}`);
  try { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`); }
  catch (e) { logger.warn(`Could not write the run summary: ${e.message}`); }
}

/** VIX and 10-year yield. An empty list makes the detector report that trigger as untested, never as calm. */
async function fetchFred(seriesId) {
  if (!process.env.FRED_API_KEY) return [];
  try {
    const from = new Date(Date.now() - PARAMS.shock.historyYears * 365 * 86400000).toISOString().slice(0, 10);
    const res = await axios.get(`https://api.stlouisfed.org/fred/series/observations?series_id=${seriesId}&observation_start=${from}&file_type=json&api_key=${process.env.FRED_API_KEY}`, { timeout: 8000 });
    return (res.data?.observations || []).map(o => ({ date: o.date, value: Number(o.value) })).filter(o => o.value > 0);
  } catch (e) { logger.warn(`  FRED ${seriesId} unavailable: ${sanitizeMsg(e.message)}`); return []; }
}

/** One paced price-provider request in the shape split-history.js expects. The address holds the key: never logged. */
async function splitRequest(url) {
  await sleep(PARAMS.providers.polygon.minGapMs);
  try { const res = await axios.get(url, { timeout: 8000 }); return { ok: true, status: 200, json: async () => res.data }; }
  catch (e) { return { ok: false, status: e.response?.status, headers: e.response?.headers, json: async () => null }; }
}

/** Each change on its own with the same weights, then the growth-spending view. Neither moves a live score. */
function writeShadowSummary(experiments, views) {
  const blocks = [];
  if (experiments.length) blocks.push(['### One change at a time (same weights; no live score uses this)', '',
    `| Stock | ${COLUMNS.join(' | ')} |`, `|---|${COLUMNS.map(() => '---').join('|')}|`,
    ...experiments.map(r => `| ${r.symbol} | ${r.values.map(v => (v == null ? 'not available' : v.toFixed(2))).join(' | ')} |`)].join('\n'));
  if (views.length) {
    const pct = v => (v == null ? '-' : `${(100 * v).toFixed(0)}%`);
    blocks.push(['### Growth spending: what the filings show (diagnosis only, scores nothing)', '',
      '| Stock | Reading | Paid by | Sales growth a year | Capex / sales, then -> now | Return on added capital | Cash per profit | Why |', '|---|---|---|---|---|---|---|---|',
      ...views.map(v => `| ${v.symbol} | ${v.state} | ${v.funding ?? '-'} | ${pct(v.metrics.revenueGrowth)} | ${pct(v.metrics.capexIntensityBefore)} -> ${pct(v.metrics.capexIntensity)} | ${pct(v.metrics.incrementalReturn)} | ${v.metrics.cashPerProfit ?? '-'} | ${v.reason} |`)].join('\n'));
  }
  if (!blocks.length) return;
  const text = blocks.join('\n\n');
  logger.info(`\n${text}`);
  try { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`); }
  catch (e) { logger.warn(`Could not write the run summary: ${e.message}`); }
}

/** Changes only when the method does: the parameter version plus any switch that is on. */
const modelVersion = () => ['daily-engine', PARAMS.paramsVersion, ...Object.keys(PARAMS.switches).filter(k => PARAMS.switches[k] === true).sort()].join('|');

/** Which stocks lack the data for a verdict, and why. */
function writeGateSummary(rows) {
  if (!rows.length) return;
  const table = [`### Not enough data for a verdict (strict rule is ${PARAMS.switches.strictInputs ? 'ON: these were held' : 'OFF: these were still rated'})`, '',
    '| Stock | Score | Could be | Weighted inputs % | Required inputs % | Why | Also missing |', '|---|---|---|---|---|---|---|',
    ...rows.map(r => `| ${r.symbol} | ${r.total.toFixed(2)} | ${r.lo} to ${r.hi} | ${Math.round(100 * r.coverage)} | ${r.requiredCoverage == null ? 'n/a' : Math.round(100 * r.requiredCoverage)} | ${r.reasons.join('; ')} | ${r.otherGaps?.join(', ') || '-'} |`)].join('\n');
  logger.info(`\n${table}`);
  try { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n\n`); }
  catch (e) { logger.warn(`Could not write the run summary: ${e.message}`); }
}

/** Before-and-after for the SEC cash-flow fix. */
function writeCashSummary(rows) {
  if (!rows.length) return;
  const on = PARAMS.switches.secCashFlow;
  const table = [`### Cash-flow fix: before and after (live today: ${on ? 'WITH' : 'WITHOUT'} SEC cash flow)`, '',
    '| Stock | Without | Band | With SEC cash flow | Band | Detail |', '|---|---|---|---|---|---|',
    ...rows.map(r => `| ${r.symbol} | ${r.provider.toFixed(2)} | ${scoreBand(r.provider, r.marketRegime)} | ${r.sec.toFixed(2)} | ${scoreBand(r.sec, r.marketRegime)} | ${r.note} |`)].join('\n');
  const why = cashDrivers(rows);
  logger.info(`\n${table}\n\n${why}`);
  try { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n\n${why}\n\n`); }
  catch (e) { logger.warn(`Could not write the run summary: ${e.message}`); }
}

/** Why each score moves: the three things filed cash flow feeds. */
function cashDrivers(rows) {
  const pct = v => (v == null ? 'unknown' : `${(100 * v).toFixed(1)}%`);
  const two = (r, f) => `${f(r.before)} -> ${f(r.after)}`;
  return ['#### What moved each score (before -> after)', '',
    '| Stock | Fundamentals part | Cash-flow yield | Price adjustment | Stock-pay penalty | Capex exception |', '|---|---|---|---|---|---|',
    ...rows.map(r => `| ${r.symbol} | ${two(r, s => s.fund.toFixed(2))} | ${two(r, s => pct(s.drivers?.fcfYield))} | ${two(r, s => (s.drivers?.valuationAdj ?? 0).toFixed(1))} | ${two(r, s => (s.drivers?.sbcPenalty ?? 0).toFixed(1))} | ${r.capexException ? 'yes' : 'no'} |`)].join('\n');
}

async function updateMarketData() {
  if (PARAMS.switches.systemHalt) {
    logger.warn('systemHalt is ON in params.json: nothing is scored or written.');
    process.exit(0);
  }
  const storage  = new PortfolioStorage();
  const analyzer = new PriceAnalyzer();

  const dataDir = path.resolve(__dirname, '../data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const csvPath = path.join(dataDir, 'score_history.csv');
  ensureCsv(csvPath);

  try {
    logger.info('╔════════════════════════════════════════════════════════════╗');
    logger.info('║     PORTFOLIO REGIME ANALYSIS ENGINE — EOD Master Run      ║');
    logger.info(`║     Date: ${TODAY}                                   ║`);
    logger.info('╚════════════════════════════════════════════════════════════╝');

    // Shared, BOUNDED client (a dead Redis must fail the job, not hang it). null = Redis down: the session lookup skips its
    // cache, and the portfolio read below then fails the run loudly.
    const _holidayRedis = await getRedisClient();
    const session = await sessionStatus({ redisClient: _holidayRedis, log: m => logger.info(m) });
    if (session.state === 'CLOSED') {
      logger.info(`\n🏖️  Market closed (${session.date}: ${session.reason}). Skipping EOD updates. News-only runs are unaffected.`);
      process.exit(0);
    }
    if (session.state === 'SESSION_NOT_COMPLETE') {
      logger.warn(`\n⏳ ${session.date}: ${session.reason}. Not writing a partial-day close. Re-run after the close (or use FORCE_RUN).`);
      process.exit(0);
    }
    if (session.state === 'CALENDAR_UNKNOWN') {
      runIssues.push(`Market calendar unavailable (${session.reason}): ran as if open. Check that today was a trading day.`);
    }
    if (session.reason === 'FORCE_RUN') logger.info('\n⚡ FORCE_RUN=true: manual run, market-session gate bypassed.');

    const portfolio = await storage.getPortfolio();
    const stocks    = portfolio.stocks || [];
    if (stocks.length === 0) {
      logger.error('Redis answered but the portfolio is empty (key "portfolio" missing or no stocks). If the database was recreated or flushed, restore the holdings. Failing on purpose: this is not a successful run.');
      process.exit(1);
    }

    logger.info('\n→ Fetching SPY benchmark...');
    const spyTechnicals = await analyzer.fetchTechnicals('SPY', PARAMS.shock.historyYears);
    if (!spyTechnicals) { logger.error('SPY fetch failed. Aborting.'); process.exit(1); }

    // BUG-002 FIX: compute21dReturn now returns null for insufficient history.
    // Guard here — SPY null is fatal since marketRegime depends entirely on spyReturn21d.
    const spyReturn21d = compute21dReturn(spyTechnicals.historyAsc);
    if (spyReturn21d === null) {
      logger.error('SPY 21d return is null — insufficient price history (<22 bars). Aborting run.');
      const client = await getRedisClient();
      if (client) await client.quit().catch(() => {});
      process.exit(1);
    }
    const spyPrice     = spyTechnicals.historyDesc[0].c;
    const run = await createStore(supabase).startRun('daily-update');
    const vixSeries = await fetchFred(PARAMS.shock.fredSeries.vix);
    const tenYearSeries = await fetchFred(PARAMS.shock.fredSeries.tenYear);
    const spySeries = shockRules.toSeries(spyTechnicals.historyAsc);

    const spy21dSlice = spyTechnicals.historyAsc.slice(-21);
    let _spyPeak = spy21dSlice[0]?.c || 1;
    let spyMaxDD21d = 0;
    for (const bar of spy21dSlice) {
      if (bar.c > _spyPeak) _spyPeak = bar.c;
      const dd = ((bar.c - _spyPeak) / _spyPeak) * 100;
      if (dd < spyMaxDD21d) spyMaxDD21d = dd;
    }
    const spyWorstSignal = Math.min(spyReturn21d, spyMaxDD21d);
    const marketRegime = spyWorstSignal > PARAMS.marketRegime.stressedBelow ? 'NORMAL'
                       : spyWorstSignal > PARAMS.marketRegime.bearBelow ? 'STRESSED'
                       : 'BEAR';
    logger.info(`  SPY 21d return: ${spyReturn21d.toFixed(2)}% | 21d MaxDD: ${spyMaxDD21d.toFixed(2)}% | Market Regime: ${marketRegime}`);

    try {
      const _mrc = await getRedisClient();
      if (_mrc) await _mrc.set('market_regime', JSON.stringify({
        regime:      marketRegime,
        spy21d:      parseFloat(spyReturn21d.toFixed(2)),
        spyMaxDD21d: parseFloat(spyMaxDD21d.toFixed(2)),
        date:        TODAY,
      }), { EX: 100800 });
    } catch (e) { /* non-critical */ }

    const totalPortfolioValue = stocks.reduce(
      (sum, s) => sum + ((s.current_price || 0) * (s.quantity || 0)), 0
    );

    // ── Batch intraday news ───────────────────────────────────────────────────
    const intradayNewsMap = {};
    try {
      const { data: allNewsRows, error: newsErr } = await supabase
        .from('intraday_news_log')
        .select('symbol, run_slot, news_score, recency_weight, article_count')
        .eq('date', TODAY)
        .in('symbol', stocks.map(s => s.symbol));

      if (newsErr) {
        logger.warn(`Batch intraday news read failed: ${newsErr.message} — using neutral 5.0 for all`);
      } else {
        for (const sym of stocks.map(s => s.symbol)) {
          const runs = (allNewsRows || []).filter(r => r.symbol === sym);
          if (!runs.length) { intradayNewsMap[sym] = null; continue; }
          let wSum = 0, tW = 0;
          runs.forEach(r => {
            const w = r.recency_weight == null ? NaN : Number(r.recency_weight);
            const ew = Number.isFinite(w) ? w : (r.article_count || 1);
            wSum += parseFloat(r.news_score) * ew;
            tW   += ew;
          });
          intradayNewsMap[sym] = tW > 0
            ? parseFloat(Math.max(0, Math.min(10, wSum / tW)).toFixed(2))
            : null;
        }
        logger.info(`  📰 Intraday news loaded for ${Object.keys(intradayNewsMap).length} symbols (1 query)`);
      }
    } catch (e) {
      logger.warn(`Batch intraday news query threw: ${e.message} — using neutral 5.0 for all`);
    }

    for (const stock of stocks) {
      try {
        logger.info(`\n${'─'.repeat(60)}`);
        logger.info(`Analyzing: ${stock.symbol}`);

        const intradayNewsScore = intradayNewsMap[stock.symbol] ?? null;
        if (intradayNewsScore !== null) {
          logger.info(`  📰 Intraday news score: ${intradayNewsScore.toFixed(2)}`);
        } else {
          logger.info(`  ⚪ No intraday news logged today — using neutral 5.0`);
        }

        const instrumentProfile   = await fetchInstrumentType(stock.symbol, process.env.FINNHUB_API_KEY);
        const profileExpenseRatio = instrumentProfile.expenseRatio;

        // One taxonomy for the whole system (lib/shared/instrument.js). FMP is only a second opinion on a Finnhub
        // "Common Stock" (some funds are filed that way); a failed lookup leaves the type UNKNOWN, never "stock".
        const fmpCheck = (instrumentProfile.raw === 'Common Stock' || instrumentProfile.raw == null) ? await checkFmpIsEtf(stock.symbol)
                       : { lookupOk: null, isEtf: null, isFund: null };
        const classification = classifyInstrument({
          finnhubType: instrumentProfile.raw, fmpIsEtf: fmpCheck.isEtf, fmpIsFund: fmpCheck.isFund,
          lookupOk: instrumentProfile.lookupOk, manualType: stock.type,
        });
        if (classification.flags.length) logger.warn(`  ⚠️ Instrument ${stock.symbol}: ${classification.type} (${classification.verified}) flags: ${classification.flags.join(', ')}`);

        if (classification.scoringPath === 'BLOCKED') {
          // Type not verified: scoring it as a company or a fund would be a guess. Keep the last record, refresh price only.
          runIssues.push(`${stock.symbol}: instrument type could not be verified, not scored`);
          const _pb = await analyzer.fetchPrice(stock.symbol);
          await storage.updateStock(stock.symbol, {
            current_price: _pb?.price ?? stock.current_price ?? null, change_percent: _pb?.changePercent ?? stock.change_percent ?? null,
            instrument_class: classification.type, scoring_path: classification.scoringPath, instrument_verified: classification.verified,
            instrument_flags: classification.flags, instrument_type: 'Unknown',
          });
          await sleep(SLEEP_BETWEEN_STOCKS_MS);
          continue;
        }

        const instrumentIsETF = classification.scoringPath === 'FUND_TECH_NEWS';   // fund path: ETFs, REITs, other funds
        const instrumentIsADR = classification.type === 'ADR';
        const instrumentTypeName = instrumentIsETF ? classification.type : (instrumentProfile.raw || classification.type);

        let accountingStandard = 'US-GAAP';
        if (instrumentIsADR) {
          accountingStandard = await detectAccountingStandard(stock.symbol);
          if (accountingStandard === 'IFRS') {
            logger.warn(`  🌍 ADR (${instrumentProfile.raw}) — IFRS filer: XBRL cash flow data may be unavailable`);
          }
        }

        if (instrumentIsETF) {
          logger.info(`  ℹ️  ETF (${instrumentProfile.raw}) — skipping fundamental/insider/filing calls`);
        } else if (instrumentIsADR) {
          logger.info(`  ℹ️  ADR (${instrumentProfile.raw}) — ${accountingStandard} — 6-K monitoring active`);
        } else {
          logger.info(`  ℹ️  ${instrumentTypeName}`);
        }

        if (!instrumentIsETF && (stock.sector === 'Unknown' || !stock.sector || stock.name === stock.symbol)) {
          try {
            const fhName     = instrumentProfile.name     ?? null;
            const fhIndustry = instrumentProfile.industry ?? null;
            const needsFix   = (stock.name === stock.symbol && fhName) || ((stock.sector === 'Unknown' || !stock.sector) && fhIndustry);
            if (needsFix) {
              const portfolio = await storage.getPortfolio();
              const idx = portfolio.stocks.findIndex(s => s.symbol === stock.symbol);
              if (idx >= 0) {
                if (fhName && portfolio.stocks[idx].name === stock.symbol) {
                  portfolio.stocks[idx].name = fhName;
                  stock.name = fhName;
                  logger.info(`  📛 Name auto-fixed: ${stock.symbol} → "${fhName}"`);
                }
                if (fhIndustry && (portfolio.stocks[idx].sector === 'Unknown' || !portfolio.stocks[idx].sector)) {
                  portfolio.stocks[idx].sector = fhIndustry;
                  stock.sector = fhIndustry;
                  logger.info(`  🏭 Sector auto-fixed: ${stock.symbol} → "${fhIndustry}"`);
                }
                await storage.writeData(portfolio);
              }
            }
          } catch (e) { /* non-critical */ }
        }

        let [priceData, fundamentals, technicals, ratings, insiderData, sbcMillions, recent8K] = await Promise.all([
          analyzer.fetchPrice(stock.symbol),
          instrumentIsETF ? Promise.resolve(null) : analyzer.fetchFundamentals(stock.symbol),
          analyzer.fetchTechnicals(stock.symbol),
          instrumentIsETF ? Promise.resolve(null) : analyzer.fetchRatings(stock.symbol),
          instrumentIsETF ? Promise.resolve(null) : fetchInsiderCached(stock.symbol, storage),
          instrumentIsETF ? Promise.resolve(null) : fetchSECStockBasedComp(stock.symbol),
          instrumentIsETF ? Promise.resolve(null) : fetchRecent8K(stock.symbol, instrumentIsADR),
        ]);

        if (!instrumentIsETF && !fundamentals) {
          // Rate limit or outage. Scoring on defaults would write a fake 5.0 into the history the W1-W4 decay cascade reads,
          // so keep the last good record and only refresh the price.
          runIssues.push(`${stock.symbol}: fundamentals unavailable, score and history NOT updated (last good record kept)`);
          logger.error(`  ⛔ ${stock.symbol}: fundamentals fetch failed, keeping the last good score and not writing history`);
          await storage.updateStock(stock.symbol, { current_price: priceData?.price ?? stock.current_price, change_percent: priceData?.changePercent ?? stock.change_percent });
          await sleep(SLEEP_BETWEEN_STOCKS_MS);
          continue;
        }

        // Same rule for price history (technicals): a failed Polygon fetch used to become a neutral trend score of 5 and a 0 price,
        // and that row then fed the W1-W4 cascade and the correlation matrix. If the quote failed but the close is known, use the close.
        if (!priceData?.price && technicals?.historyDesc?.length >= 2) {
          const c0 = technicals.historyDesc[0].c, c1 = technicals.historyDesc[1].c;
          if (c0 > 0 && c1 > 0) priceData = { price: c0, changePercent: ((c0 - c1) / c1) * 100, _source: 'polygon_close' };
        }
        if (!technicals || !(priceData?.price > 0)) {
          runIssues.push(`${stock.symbol}: ${!technicals ? 'price history (technicals)' : 'price'} unavailable, score and history NOT updated (last good record kept)`);
          logger.error(`  ⛔ ${stock.symbol}: ${!technicals ? 'technicals' : 'price'} fetch failed, keeping the last good score and not writing history`);
          await storage.updateStock(stock.symbol, { current_price: priceData?.price ?? stock.current_price ?? null, change_percent: priceData?.changePercent ?? stock.change_percent ?? null });
          await sleep(SLEEP_BETWEEN_STOCKS_MS);
          continue;
        }
        if (fundamentals && sbcMillions != null && sbcMillions > 0
            && fundamentals.marketCapM > 0) {
          fundamentals.sbcMillions    = sbcMillions;
          fundamentals.sbcToMarketCap = parseFloat((sbcMillions / fundamentals.marketCapM).toFixed(4));
        }

        // Capex exception, earnings-quality and debt-maturity flags, from the filed quarters only. No row: missing, nothing fires.
        const secFigures = instrumentIsETF ? null : await readSecFigures(createStore(supabase), stock.symbol, `${TODAY}T23:59:59Z`);
        const capexException = secFigures?.capexException ?? false, earningsQualityFlag = secFigures?.earningsQualityFlag ?? null;
        const debtMaturityFlag = secFigures?.debtMaturityFlag ?? null;
        const inMillions = v => (secFigures?.unit === 'USD' && v != null ? v / 1e6 : null);
        const secCapex = secFigures?.state === 'OK'
          ? { ocf: inMillions(secFigures.ocf), capex: inMillions(secFigures.capex), netIncome: inMillions(secFigures.netIncome), quarterEnd: secFigures.quarterEnd }
          : null;
        if (fundamentals) fundamentals._earningsQualityFlag = earningsQualityFlag;
        let shareState = null;
        // Share change and dilution flag come from filed counts, net of splits. Unverified splits leave both unknown.
        if (fundamentals && secFigures) {
          const splitInfo = secFigures.shares ? await splitHistory({ store: createStore(supabase), symbol: stock.symbol, from: secFigures.shares.from, to: secFigures.shares.to, key: process.env.POLYGON_API_KEY, request: splitRequest }) : null;
          Object.assign(fundamentals, shareFields(secFigures, splitInfo?.splits));
          shareState = shareStatus(secFigures, splitInfo, fundamentals.sharesYoYPct);
          if (shareState.startsWith('POLYGON') || shareState.startsWith('SEC')) logger.warn(`  Share change unknown: ${shareState}`);
          if (fundamentals._raw) fundamentals._raw.sharesOutstandingM = verifiedShares(instrumentProfile.sharesOutstandingM, secFigures.shareCount);
        }

        // TDZ FIX: maxDrawdown declared before calculateScore to avoid temporal dead zone crash.
        const maxDrawdown = technicals ? computeMaxDrawdown(technicals.historyAsc) : null;

        // ── Cash flow from SEC filings ──────────────────────────────────────────
        // switches.secCashFlow decides which version is LIVE; both are printed so the change can be judged first.
        const secCash = !instrumentIsETF && fundamentals ? secFigures.ttm : { state: 'MISSING', reason: 'not an operating company' };
        const providerFundamentals = fundamentals ? { ...fundamentals } : fundamentals;
        if (PARAMS.switches.secCashFlow && secCash.state === 'OK') fundamentals = require('../lib/range-score').withSecCash(fundamentals, secCash);
        const otherFundamentals = !fundamentals ? null
          : PARAMS.switches.secCashFlow ? { ...providerFundamentals, _earningsQualityFlag: earningsQualityFlag }
          : { ...require('../lib/range-score').withSecCash(fundamentals, secCash) };

        // eightKRules: real delisting trouble stays critical, a voluntary exchange move is ignored, the rest is reviewed.
        let thesisReview = ['3.01', '4.02'].includes(recent8K?.item) ? recent8K.item : null;
        if (PARAMS.switches.eightKRules && recent8K?.item === '3.01') {
          const decided = applyNotice(recent8K, recent8K.notice);
          recent8K = decided.event;
          if (!decided.review) thesisReview = null;
        }

        // ── Market or single-stock shock ────────────────────────────────────────
        let reportDates = [];
        try {
          const raw = await (await getRedisClient())?.get(`earnings_surprise_${stock.symbol}`);
          reportDates = (JSON.parse(raw || '{}').quarters || []).map(q => q.date).filter(Boolean);
        } catch (_) { /* the catalyst label is optional */ }
        const shock = detectShock({
          asOf: TODAY, spy: spySeries, vix: vixSeries, dgs10: tenYearSeries, stock: shockRules.toSeries(technicals.historyAsc), reportDates,
          filingDates: Number.isFinite(recent8K?.daysOld) ? [new Date(Date.parse(TODAY) - Math.floor(recent8K.daysOld) * 86400000).toISOString().slice(0, 10)] : [],
        });
        if (shock.active) {
          logger.warn(`  🌊 ${shock.type} shock from ${shock.startDate} (${shock.catalyst})${PARAMS.switches.shockRules ? '' : ': recorded only, shockRules is off'}`);
          run.require(await history.saveShock(supabase, stock.symbol, shock, PARAMS.paramsVersion), `shock ${stock.symbol}`);
        }
        const inShock = PARAMS.switches.shockRules && shock.active;
        let scorePrice = priceData, scoreTechnicals = technicals, scoreNews = intradayNewsScore, rawYield = null;
        if (inShock) {
          rawYield = fundamentals?.fcfYield ?? null;
          fundamentals = shockRules.atMedianPrice(fundamentals, priceData.price, technicals.historyAsc);
          const clipped = shockRules.clipBars(technicals.historyAsc, shock.startDate);
          if (clipped) {
            scoreTechnicals = analyzer.indicatorsFrom(clipped);
            scorePrice = { ...priceData, price: clipped[clipped.length - 1].c };
          }
          const { data: newsRows } = await supabase.from('daily_metrics').select('news_score, date').eq('symbol', stock.symbol)
            .lt('date', shock.startDate).order('date', { ascending: false }).limit(1);
          scoreNews = shockRules.carriedNews(newsRows, shock.startDate, technicals.historyAsc.filter(b => new Date(b.t).toISOString().slice(0, 10) >= shock.startDate).length);
        }
        const shockState = { ...shock, applied: inShock, rawFcfYield: rawYield };

        // Filed insider trades (SEC Form 4). Used for scoring only with switches.filedInsiders on.
        let form4 = { state: 'MISSING', reason: 'not an operating company' };
        if (!instrumentIsETF) {
          try { form4 = await require('../lib/sec/form4').fetchInsiderForm4(stock.symbol, TODAY); }
          catch (e) { form4 = { state: 'FAILED', reason: sanitizeMsg(e.message) }; }
        }
        if (PARAMS.switches.filedInsiders && form4.state === 'OK') insiderData = form4;
        const cleanBase = fundamentals && { ...fundamentals };   // before any scoring call writes into it
        const cleanOther = otherFundamentals && { ...otherFundamentals };
        const scoreBasis = nextBasis(stock.score_basis, basisId(PARAMS.switches.secCashFlow, secCash, PARAMS.switches.filedInsiders, form4), TODAY);

        const scoreObj = analyzer.calculateScore(
          scorePrice, fundamentals, scoreTechnicals,
          ratings, null, insiderData, capexException,
          scoreNews,
          instrumentIsETF,
          instrumentIsETF ? (profileExpenseRatio ?? null) : null,
          recent8K
        );

        // ── EARNINGS-CONTEXT WIRING ─────────────────────────────────────────────
        // Revenue surprise (primary), EPS (secondary), guidance (tertiary). Max +/-0.6 on the 0-10 scale,
        // decays over 60 days. Never applied to ETFs or when a critical 8-K already forced the score to 0.
        let earningsCtx = { compositePoints: 0, blockAdds: false, blockReason: null, grade: null, executionScore: null, missStreak: 0, beatStreak: 0, source: 'NONE', flags: [] };
        if (!instrumentIsETF) {
          try {
            const _rc = await getRedisClient();
            const _parse = raw => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };
            const _surprises = _rc ? _parse(await _rc.get(`earnings_surprise_${stock.symbol}`).catch(() => null)) : null;
            const _event     = _rc ? _parse(await _rc.get(`earnings_event_${stock.symbol}`).catch(() => null))    : null;
            // "Priced for perfection" must mean the same thing here and in the multibagger screen. The screen's own expected growth
            // (forward consensus based) is used when a fresh, non-stale result exists; otherwise trailing 3Y revenue growth stands in.
            let _g0 = fundamentals?.revenueGrowth3Y, _g0Source = 'revenue_3y';
            try {
              const _mb = _rc ? _parse(await _rc.get('multibagger_screen').catch(() => null)) : null;
              const _r = _mb?.portfolio?.[stock.symbol];
              if (_r && !_r.stale && typeof _r.growth?.g0 === 'number' && Date.now() - Date.parse(_r.asOf) < 30 * 86400000) { _g0 = _r.growth.g0; _g0Source = 'multibagger_g0'; }
            } catch (_) { /* optional */ }
            earningsCtx = earningsCtxLib.assessEarningsContext({
              surprises: _surprises, event: _event,
              highExpectations: earningsCtxLib.isHighExpectation({
                forwardPE:   fundamentals?.forwardPE,
                hypergrowth: fundamentals?._hypergrowthMode === true,
                g0:          _g0,
              }),
            });
            earningsCtx.g0Source = _g0Source;
            if (!scoreObj._8kCriticalOverride && earningsCtx.compositePoints) {
              const _before = scoreObj.total;
              scoreObj.total = Math.max(0, Math.min(10, scoreObj.total + earningsCtx.compositePoints));
              scoreObj.earnings_adj = earningsCtx.compositePoints;
              logger.info(`  📊 Earnings context (${earningsCtx.source}, grade ${earningsCtx.grade ?? 'n/a'}): ${earningsCtx.compositePoints >= 0 ? '+' : ''}${earningsCtx.compositePoints.toFixed(2)} → total ${_before.toFixed(2)} → ${scoreObj.total.toFixed(2)}`);
            }
            if (earningsCtx.blockAdds) logger.warn(`  ⛔ Adds blocked: ${earningsCtx.blockReason}`);
          } catch (e) {
            logger.warn(`Earnings context failed for ${stock.symbol}: ${e.message} — no adjustment applied`);
          }
        }

        // ── One change at a time, identical weights (shadow only) ──
        if (!instrumentIsETF && cleanBase) {
          let view = null;
          try {
            const facts = await readFiledFacts(createStore(supabase), stock.symbol, `${TODAY}T23:59:59Z`);
            view = reinvestment(facts.data, TODAY, { industry: instrumentProfile.industry, shareChange: fundamentals?.sharesYoYPct ?? null });
            reinvestRows.push({ symbol: stock.symbol, ...view });
            await createStore(supabase).saveSnapshot({ kind: 'reinvestment', symbol: stock.symbol, as_of: `${TODAY}T00:00:00Z`, payload: view });
          } catch (e) { logger.warn(`  Reinvestment view failed for ${stock.symbol}: ${e.message}`); }
          try {
            const [base, filed] = PARAMS.switches.secCashFlow ? [cleanOther, cleanBase] : [cleanBase, cleanOther];
            const score = (f, insiders, rules) => analyzer.calculateScore(priceData, f, technicals, ratings, null, insiders, capexException, intradayNewsScore, false, null, recent8K, rules);
            experimentRows.push({ symbol: stock.symbol, values: runExperiments({ score, base, filed: secCash.state === 'OK' ? filed : null, form4, view, earningsAdj: earningsCtx.compositePoints }) });
          } catch (e) { logger.warn(`  Experiments failed for ${stock.symbol}: ${e.message}`); }
        }

        if (!instrumentIsETF && otherFundamentals) {
          try {
            const other = analyzer.calculateScore(priceData, otherFundamentals, technicals, ratings, null, insiderData, capexException, intradayNewsScore, false, null, recent8K);
            const otherTotal = other._8kCriticalOverride ? other.total : Math.max(0, Math.min(10, other.total + (earningsCtx.compositePoints || 0)));
            const [provider, sec] = PARAMS.switches.secCashFlow ? [otherTotal, scoreObj.total] : [scoreObj.total, otherTotal];
            const [before, after] = PARAMS.switches.secCashFlow ? [other, scoreObj] : [scoreObj, other];
            cashRows.push({ symbol: stock.symbol, provider, sec, marketRegime, before, after, capexException,
              note: secCash.state === 'OK' ? `FCF margin ${(100 * secCash.fcf / secCash.revenue).toFixed(1)}% to ${secCash.periodEnd}` : `no change: ${secCash.reason}` });
          } catch (e) { logger.warn(`  Cash-flow comparison failed for ${stock.symbol}: ${e.message}`); }
        }

        // ── Side-by-side range check (must run before fcfMargin is overwritten below) ──
        let rangeResult = null;
        if (!instrumentIsETF) {
          try {
            // Loaded here, inside try: this trial feature must never be able to stop the daily run.
            const { rangeCheck } = require('../lib/range-score');   // side-by-side only: never changes a score or signal
            // Trial inputs straight from SEC filings. They feed the trial column only.
            const form4Score = form4.state === 'OK'      // scored by the live insider rules, on verified trades
              ? analyzer.calculateScore(priceData, { ...fundamentals }, technicals, ratings, null, form4, capexException).insider : null;
            const bn = v => `${v < 0 ? '-' : ''}USD ${(Math.abs(v) / 1e9).toFixed(1)}bn`;
            const cap = fundamentals.marketCapM > 0 ? fundamentals.marketCapM * 1e6 : null;
            const sources = [
              secCash.state === 'OK'
                ? `cash to ${secCash.periodEnd} (12 months): operating ${bn(secCash.ocf)} less capex ${bn(secCash.capex)} on revenue ${bn(secCash.revenue)}, FCF margin ${(100 * secCash.fcf / secCash.revenue).toFixed(1)}%${secCash.capexFallback ? ` (capex from fallback field ${secCash.capexField}: check)` : ''}`
                : `cash: ${secCash.reason}`,
              form4.state === 'OK'
                ? `insiders: ${form4.filings} filings, ${form4.buys} buy rows, ${form4.sales} sale rows; sold ${bn(form4.soldUSD)}${cap ? ` (${(100 * form4.soldUSD / cap).toFixed(3)}% of market value)` : ''}, of which marked pre-planned ${bn(form4.plannedUSD)}`
                : `insiders: ${form4.reason}`,
            ].join('; ');
            rangeResult = rangeCheck({
              secCash, form4, form4Score,
              priceData, fundamentals, technicals, ratings, insiderData,
              hasNews: intradayNewsScore !== null,
              capex: { capexException, earningsQualityFlag }, sbcMillions,
              scoreObj, earningsAdj: scoreObj.earnings_adj, marketRegime, scoringParams: SCORING_PARAMS,
            });
            rangeResult.sources = sources;
            rangeRows.push({ symbol: stock.symbol, ...rangeResult });
            const saved = await createStore(supabase).saveSnapshot({ kind: 'range_shadow', symbol: stock.symbol, as_of: `${TODAY}T00:00:00Z`, payload: rangeResult });
            if (saved.state !== 'OK') logger.warn(`  Range check not stored: ${saved.reason}`);
          } catch (e) {
            logger.warn(`  Range check failed for ${stock.symbol}: ${e.message} (scores unaffected)`);
          }
        }

        // ── Is there enough data for a verdict? (before fcfMargin is overwritten below) ──
        const gate = inputGate({ isETF: instrumentIsETF, fundamentals, scoreObj, marketRegime });
        const scoreGate = { definitive: gate.definitive, held: PARAMS.switches.strictInputs && !gate.definitive, reasons: gate.reasons, coverage: gate.coverage };
        if (!gate.definitive) gateRows.push({ symbol: stock.symbol, total: scoreObj.total, ...gate });
        // data-quality audit: names stay in the database, only counts reach the public run page
        const audit = auditRecord({ isETF: instrumentIsETF, fundamentals, technicals, ratings, insiderData, secFigures, gate, shareState });
        auditRows.push(audit);
        await createStore(supabase).saveSnapshot({ kind: 'data_quality', symbol: stock.symbol, as_of: `${TODAY}T00:00:00Z`, payload: audit });
        if (scoreGate.held) {
          // Keep the last good score and write no history: an incomplete day must not feed the warning windows.
          logger.warn(`  ⛔ ${stock.symbol}: no verdict (${gate.reasons.join('; ')})`);
          await storage.updateStock(stock.symbol, {
            current_price: priceData.price, change_percent: priceData.changePercent,
            signal: 'INSUFFICIENT_DATA', composite_signal: 'INSUFFICIENT_DATA', add_signal: false, spring_confirmed: false,
            score_gate: scoreGate, thesis_review: thesisReview,
          });
          await sleep(SLEEP_BETWEEN_STOCKS_MS);
          continue;
        }

        // B5 FIX: Capture raw GAAP FCF margin BEFORE mutating fundamentals.fcfMargin.
        // Previously the raw value was permanently overwritten, meaning Supabase
        // stored only the SBC-adjusted figure with no way to recover the GAAP original.
        // Now both are available: raw for the DB column, adjusted for the scoring column.
        const _rawFcfMarginForDB = fundamentals?.fcfMarginKnown === false ? null : (fundamentals?.fcfMargin ?? null);
        if (fundamentals && scoreObj._adjFcfMargin !== null) {
          fundamentals.fcfMargin = scoreObj._adjFcfMargin;
        }

        const realizedVol   = technicals ? quantEngine.computeVolatility(technicals.historyAsc) : null;
        const momentumLabel = technicals ? quantEngine.evaluateMomentum(technicals.historyAsc) : 'NEUTRAL';

        const moatScore = fundamentals?._moatScore ?? null;
        const fcfYield  = fundamentals?.fcfYield   ?? null;
        const revenueGrowthPct = fundamentals?._raw?.revenueGrowthPct ?? null;
        const grossMarginPct   = fundamentals?._raw?.grossMarginPct   ?? null;

        if (instrumentIsETF) {
          logger.info(`  📊 [ETF] Tech(${scoreObj.tech.toFixed(1)}) Analyst(${scoreObj.rating.toFixed(1)}) News(${scoreObj.news.toFixed(1)}) → Total(${scoreObj.total.toFixed(1)}) | MaxDD: ${maxDrawdown ?? '—'}%`);
        } else {
          logger.info(`  📊 Fund(${scoreObj.fund.toFixed(1)}) Tech(${scoreObj.tech.toFixed(1)}) Analyst(${scoreObj.rating.toFixed(1)}) News(${scoreObj.news.toFixed(1)}) Insider(${scoreObj.insider.toFixed(1)}) → Total(${scoreObj.total.toFixed(1)})`);
          if (moatScore != null) logger.info(`  🏰 Moat: ${moatScore.toFixed(1)}/10 | RevGrowth3Y: ${(fundamentals?._raw?.revenueGrowth3YPct ?? 0).toFixed(1)}% | YoY: ${(revenueGrowthPct ?? 0).toFixed(1)}% | GrossMargin: ${(grossMarginPct ?? 0).toFixed(1)}% | MaxDD: ${maxDrawdown ?? '—'}%`);
        }
        if (sbcMillions != null) logger.info(`  💸 SBC: $${sbcMillions.toFixed(1)}M | as % mktcap: ${((fundamentals?.sbcToMarketCap ?? 0)*100).toFixed(2)}%`);
        if (recent8K) logger.info(`  📋 ${recent8K.item === '6-K' ? '6-K' : '8-K'}${recent8K.isAmendment ? '/A' : ''}: ${recent8K.icon} ${recent8K.label} (${recent8K.filedDate}, ${(recent8K.daysOld ?? 0).toFixed(0)}d old) — ${recent8K.hint}${recent8K.scoreAdj ? ` [adj ${recent8K.scoreAdj >= 0 ? '+' : ''}${recent8K.scoreAdj}]` : ''}`);

        // Unknown stays null: a default beta of 1.0 or excess of 0 would be a made-up observation feeding regime and ADD logic.
        let beta = null, excessReturn = null, noiseDecay = 'INSUFFICIENT_DATA';
        let regimeStatus = 'HOLD', action = 'HOLD';
        let springSignal = false, springDays = 0, addSignal = false;
        let w1 = false, w2 = false, w3 = false, w4 = false;
        let sharpDrop = false, scoreDelta = 0;
        let cascadeState = null;

        if (technicals && spyTechnicals) {
          const betaInfo = quantEngine.calculateBetaDetailed(technicals.historyAsc, spyTechnicals.historyAsc);   // date-aligned
          beta = betaInfo.beta;
          if (betaInfo.state !== 'OK') logger.warn(`  ⚠️ Beta unavailable (${betaInfo.state}, ${betaInfo.n} aligned returns): regime stays INSUFFICIENT_DATA`);
          const stockReturn21d = compute21dReturn(technicals.historyAsc);   // null if history is short
          excessReturn = quantEngine.calculateExcessReturn(stockReturn21d, beta, spyReturn21d);
          noiseDecay = quantEngine.classifyRegime(excessReturn);

          const { data: supData, error: supError } = await supabase
            .from('daily_metrics')
            .select('fund_score, date')
            .eq('symbol', stock.symbol)
            .order('date', { ascending: false })
            .limit(PARAMS.cascade.w4Days);

          if (supError) logger.warn(`Supabase history fetch failed: ${supError.message}`);
          // W5 FIX: explicit date sort — safer than relying on DB ordering + .reverse().
          const history252d = sameBasis((supData || []).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0), scoreBasis);

          // Same warning windows for every company, from params.json. (An AI moat rating used to change them.)
          const { w1Days: _w1Days, w2Days: _w2Days, w3Days: _w3Days, w4Days: _w4Days } = PARAMS.cascade;
          cascadeState = cascadeStatus(history252d);

          regimeStatus = typeof quantEngine.evaluateFractalDecay === 'function'
            ? quantEngine.evaluateFractalDecay(history252d, noiseDecay, { w1: _w1Days, w2: _w2Days })
            : noiseDecay;

          const _hasW = typeof quantEngine._w1Trigger === 'function';
          w1 = (_hasW && history252d.length >= _w1Days) ? quantEngine._w1Trigger(history252d.slice(-_w1Days)) : false;
          w2 = (_hasW && history252d.length >= _w2Days) ? quantEngine._w2Trigger(history252d.slice(-_w2Days)) : false;
          w3 = _hasW ? quantEngine._w3Trigger(history252d.slice(-_w3Days)) : false;
          w4 = _hasW ? quantEngine._w4Trigger(history252d.slice(-_w4Days)) : false;

          const prevFundScore = history252d.length >= 1
            ? history252d[history252d.length - 1].fund_score
            : null;
          scoreDelta = prevFundScore != null ? scoreObj.fund - prevFundScore : 0;
          sharpDrop  = scoreDelta <= -SCORING_PARAMS.SHARP_DROP_POINTS;
          if (sharpDrop) {
            logger.warn(`  ⚡ SHARP SCORE DROP: ${stock.symbol} fund ${prevFundScore?.toFixed(1)} → ${scoreObj.fund.toFixed(1)} (Δ${scoreDelta.toFixed(1)})`);
          }

          const history20d     = technicals.historyAsc.slice(-20);
          const prevSpringDays = await getPreviousSpringDays(stock.symbol);
          const excessReturn7d = computeNdReturn(technicals.historyAsc, 7);

          // Null means < 8 bars of history: the spring signal is unreliable, so it cannot fire.
          // A beaten-down quality stock has a NEGATIVE short-term excess return (that is the point of a spring), so a dip down to
          // params.spring.minExcess7d is allowed. The quality bar is ONE number (params.spring.minQuality, enforced in
          // quant-engine.evaluateSpring). The old 6.0/7.0 pre-gate here was dead code (the engine always required > 7.5).
          const _springQualThreshold = PARAMS.spring.minQuality;
          const _springExcessAdj = excessReturn7d;
          // S-001 FIX: removed Math.max(0.001) — the B01-ZB fix allows negative excess returns
          // for spring detection, but the clamp silently converted them to near-zero positive,
          // preventing springs on beaten-down quality stocks (exactly the use case we want).
          springSignal = _springExcessAdj !== null && scoreObj.fund > _springQualThreshold
            ? quantEngine.evaluateSpring(history20d, scoreObj.fund, _springExcessAdj)
            : false;

          if (springSignal) {
            springDays = prevSpringDays + 1;
            action     = springDays >= PARAMS.spring.days ? 'SPRING_CONFIRMED' : 'SPRING_CANDIDATE';
          } else {
            springDays = 0;
            action     = regimeStatus;
          }

          const currentWeight = totalPortfolioValue > 0
            ? ((priceData?.price ?? 0) * (stock.quantity ?? 0)) / totalPortfolioValue
            : 0;

          addSignal = quantEngine.evaluateAdd(history252d.slice(-PARAMS.add.qualityObservations), excessReturn, technicals.rsi, currentWeight);
          // F10 FIX: Spring signals serve a different purpose than ADD (bounce-recovery vs accumulation).
          // ADD should not silently overwrite SPRING_CANDIDATE or SPRING_CONFIRMED — spring days
          // counter would be lost and the spring-confirmation sequence would break.
          if (addSignal && history252d.length >= _w2Days && !earningsCtx.blockAdds && !['TRIM_25', 'SELL', 'WATCH', 'REDUCE', 'IDIOSYNCRATIC_DECAY', 'SPRING_CANDIDATE', 'SPRING_CONFIRMED'].includes(action)) action = 'ADD';
        }

        if (inShock && !scoreObj._8kCriticalOverride && shockRules.holdAction(action) !== action) {
          logger.warn(`  🌊 ${action} held until the shock window closes`);
          shockState.held = action;
          action = shockRules.holdAction(action);
          addSignal = false; springSignal = false; springDays = 0;
        }

        if (scoreObj._8kCriticalOverride) {
          action = 'SELL';
          logger.warn(`  🚨 CRITICAL 8-K OVERRIDE: action forced to SELL (${recent8K?.label})`);
        }

        // ── Tax basis gate (T-001-ZA): protect high-gain positions from premature sells ──
        // Indian investors pay 20% LTCG / 30% STCG on US equity gains.
        // A TRIM_25 on a position with 200% unrealised gain could cost more in tax
        // than the downside risk being hedged. Downgrade aggressive signals when gain is large.
        // This requires quantity, average_price, and current_price on the stock object.
        const _gainPct = stock.average_price > 0 && priceData?.price > 0
          ? ((priceData.price - stock.average_price) / stock.average_price) * 100
          : null;
        if (_gainPct !== null && !scoreObj._8kCriticalOverride) {
          if (action === 'SELL' && _gainPct > SCORING_PARAMS.TAX_GATE_GAIN_PCT.sell && !w4) {
            action = 'TRIM_25';
            logger.info(`  🇮🇳 Tax gate: SELL→TRIM_25 (${_gainPct.toFixed(0)}% gain, no W4 confirmation)`);
          } else if (action === 'TRIM_25' && _gainPct > SCORING_PARAMS.TAX_GATE_GAIN_PCT.trim && !w4) {
            action = 'WATCH';
            logger.info(`  🇮🇳 Tax gate: TRIM_25→WATCH (${_gainPct.toFixed(0)}% gain, no W4 — tax cost likely > protection value)`);
          }
        }

        logger.info(`  🧠 Regime: ${noiseDecay} | Action: ${action} | Beta: ${beta == null ? 'n/a' : beta.toFixed(2)} | Excess21d: ${excessReturn == null ? 'n/a' : excessReturn.toFixed(2) + '%'}`);
        logger.info(`  📈 Cascade: W1=${w1} W2=${w2} W3=${w3} W4=${w4} | Spring: ${springDays}d`);

        await writeSupabaseDailyMetrics(stock.symbol, scoreObj, priceData ?? (stock.current_price > 0 ? { price: stock.current_price } : null), technicals, spyPrice, action);
        run.require(await history.savePriceHistory(supabase, stock.symbol, technicals.historyAsc), `prices ${stock.symbol}`);
        if (stock.signal !== action) {   // one prediction each time the verdict changes
          run.require(await history.savePrediction(supabase, {
            symbol: stock.symbol, as_of: `${TODAY}T00:00:00Z`, model_version: modelVersion(), params_version: PARAMS.paramsVersion,
            payload: { commit: process.env.GITHUB_SHA || null, from: stock.signal ?? null, to: action, price: priceData.price, score: scoreObj.total, coverage: scoreObj.coverage, missing: scoreObj.missing,
              parts: { fund: scoreObj.fund, tech: scoreObj.tech, rating: scoreObj.rating, news: scoreObj.news, insider: scoreObj.insider }, shock: shock.active ? shock.type : null },
          }), `prediction ${stock.symbol}`);
        }
        await writeSupabaseRegimeFlags({ symbol: stock.symbol, w1, w2, w3, w4, beta, excessReturn, regimeStatus: noiseDecay, action, springDays, capexException, qualityScore: scoreObj.fund, rsi: technicals?.rsi ?? null });

        if (!instrumentIsETF) {
          const _qEnd      = secCapex?.quarterEnd ?? null;
          const _fiscalPeriod = _qEnd
            ? (() => {
                const _d = new Date(_qEnd);
                const _q = Math.ceil((_d.getMonth() + 1) / 3);
                return `Q${_q}-${_d.getFullYear()}`;
              })()
            : null;
          await writeSupabaseQuarterlyFundamentals(
            stock.symbol, fundamentals, secCapex, _fiscalPeriod,
            fundamentals?._raw?.sharesOutstandingM ?? null,
            _rawFcfMarginForDB
          );
        }

        let exitReview = null;
        if (!instrumentIsETF && scoreObj.business != null) {
          exitReview = await trackExitRule(createStore(supabase), stock.symbol, `${TODAY}T23:59:59Z`, scoreObj.business);
          if (PARAMS.switches.exitRuleV2 && exitReview.deteriorated) logger.warn(`  📉 Business score has fallen across filings: review ${stock.symbol}`);
        }

        const redisUpdates = {
          latest_score:    Math.round(scoreObj.total * 10) / 10,
          signal: action,
          quality_signal: action,    // authoritative daily quality/regime action; news-update.js only writes composite_signal
          // BUG-001 FIX: marketRegime is a plain string, not an object.
          // marketRegime?.regime was always undefined → ?? 'NORMAL' always fired.
          // classic_signal never adjusted for BEAR/STRESSED conditions.
          classic_signal:  analyzer.getSignal(scoreObj.total, marketRegime ?? 'NORMAL'),
          instrument_type:       legacyInstrumentType(classification),   // 'ETF' for every fund-path security, so older readers keep working
          instrument_class:      classification.type,
          scoring_path:          classification.scoringPath,
          instrument_verified:   classification.verified,
          instrument_flags:      classification.flags,
          expense_ratio:         profileExpenseRatio ?? null,
          accounting_standard:   accountingStandard,
          is_foreign_filer:      instrumentIsADR,
          current_price:   priceData?.price        ?? stock.current_price,
          change_percent:  priceData?.changePercent ?? stock.change_percent,
          score_breakdown: scoreObj,   // includes profile, weights, coverage and missing: the intraday news job re-weights from these
          score_coverage:  scoreObj.coverage ?? null,
          score_missing:   scoreObj.missing ?? [],
          regime:          noiseDecay,
          excess_return:   excessReturn,
          beta,
          spring_days:     springDays,
          w1_signal:       w1,
          w2_confirmed:    w2,
          score_gate:      scoreGate,
          shock:           shockState,
          score_basis:     scoreBasis,
          exit_review:     PARAMS.switches.exitRuleV2 ? exitReview : null,
          thesis_review:   thesisReview,
          cascade_status:  cascadeState,   // which warning windows have enough history (UNAVAILABLE is not a clear)
          moat_score:          moatScore,
          fcf_yield:           fcfYield != null ? parseFloat(fcfYield.toFixed(4)) : null,
          ev_fcf:              fundamentals?.evFcf != null ? parseFloat(fundamentals.evFcf.toFixed(1)) : null,
          pe_ttm:              fundamentals?.peTTM       ?? null,
          forward_pe:          fundamentals?.forwardPE   ?? null,
          ps_ttm:              fundamentals?.psTTM       ?? null,
          pb_annual:           fundamentals?.pbAnnual    ?? null,
          ev_ebitda:           fundamentals?.evEbitdaTTM ?? null,
          net_margin_pct:      fundamentals?.netMarginTTM ?? null,
          eps_growth_3y:       fundamentals?.epsGrowth3Y ?? null,
          peg_ratio:           fundamentals?.pegRatio    ?? null,
          max_drawdown:        maxDrawdown,
          revenue_growth_pct:  revenueGrowthPct != null ? parseFloat(revenueGrowthPct.toFixed(1)) : null,
          revenue_growth_3y:   fundamentals?._raw?.revenueGrowth3YPct != null ? parseFloat(fundamentals._raw.revenueGrowth3YPct.toFixed(1)) : null,
          gross_margin_pct:    grossMarginPct   != null ? parseFloat(grossMarginPct.toFixed(1))   : null,
          sbc_millions:        sbcMillions != null ? parseFloat(sbcMillions.toFixed(1)) : null,
          sbc_to_market_cap:   fundamentals?.sbcToMarketCap != null ? parseFloat((fundamentals.sbcToMarketCap * 100).toFixed(2)) : null,
          filing_sentiment:    null,   // removed input: null clears the value left in Redis
          filing_form:         null,
          event_8k:            recent8K ? recent8K.label      : null,
          event_8k_hint:       recent8K ? recent8K.hint       : null,
          event_8k_icon:       recent8K ? recent8K.icon       : null,
          event_8k_date:       recent8K ? recent8K.filedDate  : null,
          event_8k_item:       recent8K ? recent8K.item       : null,
          event_8k_notice:     recent8K?.notice ?? null,   // 3.01 only: trouble, voluntary or unclear
          event_8k_score_adj:  recent8K ? recent8K.scoreAdj   : null,
          event_8k_days_old:   recent8K ? Math.round(recent8K.daysOld ?? 0) : null,
          event_8k_amendment:  recent8K ? (recent8K.isAmendment ?? false) : null,
          score_fund:          scoreObj.fund    != null ? parseFloat(scoreObj.fund.toFixed(1))    : null,
          score_tech:          scoreObj.tech    != null ? parseFloat(scoreObj.tech.toFixed(1))    : null,
          score_rating:        scoreObj.rating  != null ? parseFloat(scoreObj.rating.toFixed(1))  : null,
          score_news:          scoreObj.news    != null ? parseFloat(scoreObj.news.toFixed(1))    : null,
          score_insider:       scoreObj.insider != null ? parseFloat(scoreObj.insider.toFixed(1)) : null,
          fcf_yield_score:     fcfYield != null ? parseFloat((fcfYield * 100).toFixed(2)) : null,
          w3_confirmed:    w3,
          w4_confirmed:    w4,
          capex_exception:         capexException,
          earnings_quality_flag:   earningsQualityFlag                   ?? null,
          debt_maturity_flag:      debtMaturityFlag                       ?? null,
          dilution_flag:           fundamentals?.dilutionFlag             ?? null,
          shares_yoy_pct:          fundamentals?.sharesYoYPct             ?? null,
          cyclical_peak_flag:      fundamentals?._cyclicalPeakFlag        ?? false,
          hypergrowth_mode:        fundamentals?._hypergrowthMode         ?? false,
          sharp_score_drop:        sharpDrop    ?? false,
          score_delta_1d:          scoreDelta != null ? parseFloat(scoreDelta.toFixed(2)) : null,
          sma50:                   technicals?.sma50   ?? null,
          earnings_adj:            earningsCtx.compositePoints || 0,
          earnings_grade:          earningsCtx.grade           ?? null,
          earnings_block_adds:     earningsCtx.blockAdds === true,
          earnings_block_reason:   earningsCtx.blockReason     ?? null,
          earnings_execution:      earningsCtx.executionScore  ?? null,
          earnings_miss_streak:    earningsCtx.missStreak      ?? 0,
          earnings_beat_streak:    earningsCtx.beatStreak      ?? 0,
          sma200:                  technicals?.sma200  ?? null,
          realized_vol:            realizedVol         ?? null,
          momentum_label:          momentumLabel       ?? 'NEUTRAL',
          ...(priceData?.price && stock.quantity && { total_value: priceData.price * stock.quantity })
        };
        await storage.updateStock(stock.symbol, redisUpdates);

        appendCsvRow(csvPath, stock.symbol, scoreObj, priceData, spyPrice, noiseDecay, action, beta, excessReturn, w1, w2, w3, w4, springDays, capexException, sharpDrop, scoreDelta);

        logger.info(`  ✅ ${stock.symbol} complete → ${action}`);

      } catch (e) {
        const _eMsg = e instanceof Error ? e.message || e.constructor.name : String(e);
        const _eStack = e instanceof Error && e.stack
          ? ' | ' + e.stack.split(/\r?\n/).slice(1, 3).map(s => s.trim()).join(' > ')
          : '';
        logger.error(`Error processing ${stock.symbol}: ${_eMsg}${_eStack}`);
        runIssues.push(`${stock.symbol}: ${_eMsg}`);
      }

      await sleep(SLEEP_BETWEEN_STOCKS_MS);
    }

    logger.info('\n╔════════════════════════════════════════════════════════════╗');
    logger.info('║           EOD REGIME AUDIT COMPLETED                       ║');
    logger.info('╚════════════════════════════════════════════════════════════╝');

    const finished = await run.finish();

    if (finished.status !== 'COMPLETE') runIssues.push(`run record incomplete: ${finished.problems.join('; ')}`);

    writeGateSummary(gateRows);
      writeShadowSummary(experimentRows, reinvestRows);
      const held = await createStore(supabase).query('data_quarantine', {});
      const audit = auditSummary(auditRows, held.state === 'FAILED' ? null : (held.data || []).filter(r => !r.released_at).length);
      logger.info(`\n${audit}`);
      try { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${audit}\n\n`); }
      catch (e) { logger.warn(`Could not write the run summary: ${e.message}`); }

    writeRangeSummary(rangeRows);
    writeCashSummary(cashRows);
    if (saveFailures > 0) runIssues.push(`${saveFailures} Redis save(s) failed: scores were calculated but NOT stored`);
    ci.finish('EOD quality engine', runIssues, { 'Stocks in portfolio': stocks.length, 'Stocks with problems': runIssues.length });
    const client = await getRedisClient();
    if (client) await client.quit();
    process.exit(saveFailures > 0 ? 1 : 0);

  } catch (error) {
    logger.error('FATAL ERROR:', error);
    const client = await getRedisClient();
    if (client) await client.quit().catch(() => {});
    process.exit(1);
  }
}

updateMarketData();
