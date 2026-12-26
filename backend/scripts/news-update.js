#!/usr/bin/env node
'use strict';

/**
 * INTRADAY NEWS UPDATE
 *
 * Runs 3x per day: 9AM, 1PM, 4:15PM ET
 *
 * What it does:
 *   1. Fetches latest news for each stock
 *   2. Scores articles with recency weighting (fresher = more weight)
 *   3. Logs the run's news_score + recency_weight to Supabase intraday_news_log
 *   4. Updates Redis with the new composite score (using frozen master scores)
 *      and the latest headlines for the frontend
 *
 * What it does NOT do:
 *   - Fetch prices, technicals, fundamentals, insider, or analyst data
 *   - Write to daily_metrics or regime_flags
 *   - Recalculate anything except the news component
 *
 * The master run (daily-update.js) reads intraday_news_log at EOD
 * and uses the weighted average of all available runs as its news score.
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const axios        = require('../lib/quota-http').wrap(require('axios'));   // counted against provider limits when switches.providerQuota is on
const logger       = require('../lib/logger');
const ci           = require('../lib/ci-report');
const newsAnalyzer = require('../lib/advancedNewsAnalyzer');
const { scoreBand } = require('../lib/shared/score-band');
const { newsWeightFor } = require('../lib/shared/scoring-snapshot');
const { sessionDate } = require('../lib/market-calendar');

const { createClient: createRedisClient }    = require('redis');
const { createClient: createSupabaseClient } = require('@supabase/supabase-js');

// NODE 20 FIX: @supabase/realtime-js v2 requires a WebSocket implementation on
// Node < 22 (which lacks native WebSocket). The 'ws' package is a direct
// dependency of @supabase/realtime-js so it is always present — no package.json
// change needed. This was a silent breakage introduced by a supabase-js update;
// the script itself did not change but the library now throws on startup without
// this option. Passing { realtime: { transport: _ws } } satisfies the check.
// These backend scripts never use realtime subscriptions — only HTTP REST calls
// (.from().select(), .rpc()) — so this has zero effect on runtime behaviour.
const _ws = require('ws');

const supabase = createSupabaseClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { realtime: { transport: _ws } }
);

const TODAY = sessionDate();   // New York session date, same as every other job
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Determine which run slot this is based on current UTC hour ───────────────
// Cron times:  13 UTC = 9AM ET (slot 1)
//              17 UTC = 1PM ET (slot 2)
//              20 UTC = 4:15PM ET (slot 3)
function getRunSlot() {
  // The workflow states which schedule started the run, so a late GitHub cron cannot file news under the wrong slot.
  const given = Number(process.env.NEWS_SLOT);
  if ([1, 2, 3].includes(given)) return given;
  const hourUTC = new Date().getUTCHours();
  if (hourUTC < 15)  return 1; // 9AM ET run
  if (hourUTC < 19)  return 2; // 1PM ET run
  return 3;                     // 4:15PM ET run (and any later manual runs)
}

// ── Redis client ─────────────────────────────────────────────────────────────
let redisClient = null;
async function getRedisClient() {
  if (redisClient) return redisClient;
  try {
    const client = createRedisClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 10000, reconnectStrategy: r => (r >= 3 ? new Error('Redis reconnect limit reached') : 500 * (r + 1)) } });
    client.on('error', err => logger.warn('Redis error:', err.message));
    await client.connect();
    redisClient = client;
    return client;
  } catch (e) {
    logger.error(`Redis unavailable (${e.message}): news is still logged to Supabase, but the dashboard cannot be updated`);
    return null;
  }
}

// ── Fetch news ───────────────────────────────────────────────────────────────
// PRIMARY: Finnhub company-news (free, 60 calls/min). Tagged to the TICKER by the provider, so it is far more relevant than a keyword
// search and is not delayed. SUPPLEMENT: NewsData.io only when Finnhub returns fewer than 3 articles. NewsData's free plan is delayed about
// 12 hours and searches by keyword ("MU stock"), so it is a backstop, not the main source.
async function fetchFinnhubNews(symbol) {
  const day = d => d.toISOString().split('T')[0];
  const res = await axios.get('https://finnhub.io/api/v1/company-news', {
    params: { symbol, from: day(new Date(Date.now() - 3 * 86400000)), to: day(new Date()), token: process.env.FINNHUB_API_KEY }, timeout: 8000,
  });
  return (Array.isArray(res.data) ? res.data : [])
    .filter(a => a.headline && a.datetime)
    .sort((a, b) => b.datetime - a.datetime)
    .slice(0, 8)
    .map(a => ({ headline: a.headline, description: a.summary || '', url: a.url || '', source: a.source || 'Finnhub', published_at: new Date(a.datetime * 1000).toISOString() }));
}

async function fetchNewsDataNews(symbol) {
  const res = await axios.get(
    `https://newsdata.io/api/1/latest?apikey=${process.env.NEWSDATA_API_KEY}&q=${symbol} stock&language=en`,
    { timeout: 8000 }
  );
  return (res.data?.results || []).slice(0, 5).map(a => ({
    headline:     a.title       || '',
    description:  a.description || a.content || '',
    url:          a.link        || '',
    source:       a.source_id   || 'NewsData',
    published_at: a.pubDate     || new Date().toISOString(),
  }));
}

/** Returns an array of articles (newest first, de-duplicated, max 8). `.failed` is true when every source errored (as opposed to "no news"). */
async function fetchNews(symbol) {
  let articles = [], finnhubFailed = false, newsdataFailed = false;
  try { articles = await fetchFinnhubNews(symbol); }
  catch (e) { finnhubFailed = true; logger.warn(`Finnhub news failed for ${symbol}: ${e.message}`); }
  if (articles.length < 3 && process.env.NEWSDATA_API_KEY) {
    try { articles = articles.concat(await fetchNewsDataNews(symbol)); }
    catch (e) { newsdataFailed = true; logger.warn(`NewsData news failed for ${symbol}: ${e.message}`); }
  } else if (!process.env.NEWSDATA_API_KEY) newsdataFailed = true;
  const seen = new Set(), out = [];
  for (const a of articles.filter(x => x.headline).sort((x, y) => new Date(y.published_at) - new Date(x.published_at))) {
    const key = a.headline.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key); out.push(a);
  }
  const top = out.slice(0, 8);
  top.failed = finnhubFailed && newsdataFailed;
  return top;
}

// ── Recency weight for a single article based on published_at ─────────────────
// Returns 0.15–1.00. Breaking news (< 1h old) = 1.00. Stale (> 24h) = 0.15.
function getArticleRecencyWeight(publishedAt) {
  try {
    const ageHours = (Date.now() - new Date(publishedAt).getTime()) / (1000 * 60 * 60);
    if (ageHours < 1)   return 1.00;
    if (ageHours < 3)   return 0.85;
    if (ageHours < 6)   return 0.70;
    if (ageHours < 12)  return 0.50;
    if (ageHours < 24)  return 0.30;
    return 0.15;
  } catch {
    return 0.50; // default if date parse fails
  }
}

// ── Score a batch of articles with recency weighting ─────────────────────────
// Returns { newsScore, totalRecencyWeight, scoredArticles }
//
// Uses sentiment.effective (already modulated by ageFactor × relevance)
// rather than sentiment.score (raw) — this is the key improvement from v2
// of the analyzer. A 20-hour-old macro article now barely moves the score.
function scoreNewsWithRecency(rawNews, analyzedNews) {
  if (!analyzedNews?.length) {
    return { newsScore: 5, totalRecencyWeight: 0, scoredArticles: [] };
  }

  let weightedSentimentSum = 0;
  let weightedImportanceSum = 0;
  let totalWeight = 0;
  const scoredArticles = [];

  analyzedNews.forEach((item, idx) => {
    const raw = rawNews[idx];
    if (!raw) return;

    const recencyWeight = getArticleRecencyWeight(raw.published_at);

    // Use effective sentiment (ageFactor × relevance already applied in analyzer)
    // Fall back to raw score if effective is missing (backward compat)
    const sentiment  = item.sentiment?.effective ?? item.sentiment?.score ?? 0;
    const importance = item.importance ?? 5;

    weightedSentimentSum  += sentiment  * recencyWeight;
    weightedImportanceSum += importance * recencyWeight;
    totalWeight           += recencyWeight;

    scoredArticles.push({
      headline:      raw.headline.substring(0, 120),
      published_at:  raw.published_at,
      recencyWeight: parseFloat(recencyWeight.toFixed(3)),
      sentiment:     parseFloat(sentiment.toFixed(3)),
      relevance:     parseFloat((item.relevance ?? 1).toFixed(3)),
    });
  });

  if (totalWeight === 0) {
    return { newsScore: 5, totalRecencyWeight: 0, scoredArticles };
  }

  const avgSentiment  = weightedSentimentSum  / totalWeight;
  const avgImportance = weightedImportanceSum / totalWeight;

  let newsScore = 5 + (avgSentiment * 4);
  newsScore += avgSentiment > 0 ? (avgImportance / 10) : -(avgImportance / 10);
  newsScore = Math.max(0, Math.min(10, newsScore));

  return {
    newsScore:          parseFloat(newsScore.toFixed(2)),
    totalRecencyWeight: parseFloat(totalWeight.toFixed(4)),
    scoredArticles,
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function updateNewsOnly() {
  const runSlot = getRunSlot();
  const slotLabel = runSlot === 1 ? 'Pre-Market (Slot 1)'
                  : runSlot === 2 ? 'Midday (Slot 2)'
                  : 'Post-Close (Slot 3)';

  logger.info('╔════════════════════════════════════════════════════════════╗');
  logger.info(`║   INTRADAY NEWS UPDATE — ${slotLabel.padEnd(31)}║`);
  logger.info(`║   Date: ${TODAY}   UTC Hour: ${new Date().getUTCHours().toString().padStart(2,'0')}:xx                    ║`);
  logger.info('╚════════════════════════════════════════════════════════════╝');

  const redisClient = await getRedisClient();
  const issues = [];
  if (!redisClient) issues.push('Redis unreachable: scores and headlines on the dashboard were NOT updated');

  // Read current portfolio from Redis
  let portfolio = { stocks: [] };
  if (redisClient) {
    try {
      const raw = await redisClient.get('portfolio');
      if (raw) portfolio = JSON.parse(raw);
    } catch (e) {
      logger.error('Redis read failed: ' + e.message);
      issues.push('Redis read failed: ' + e.message);
    }
  }

  // Market regime written by the daily engine (same value the daily banding used). Missing = NORMAL, and it is logged.
  let marketRegime = 'NORMAL';
  if (redisClient) {
    try {
      const mr = JSON.parse(await redisClient.get('market_regime') || 'null');
      if (mr?.regime && ['NORMAL', 'STRESSED', 'BEAR'].includes(mr.regime)) marketRegime = mr.regime;
      else logger.warn('market_regime not in Redis: banding with NORMAL thresholds until the next daily run');
    } catch (e) { logger.warn(`market_regime read failed (${e.message}): banding with NORMAL thresholds`); }
  }

  const stocks = portfolio.stocks || [];
  if (stocks.length === 0) {
    logger.error('No stocks found in Redis (unreachable, or the "portfolio" key is missing/empty). Failing on purpose: this is not a successful run.');
    ci.finish('Intraday news', issues.length ? issues : ['Portfolio is empty in Redis']);
    if (redisClient) await redisClient.quit();
    process.exit(1);
  }

  let updatedCount = 0;

  for (const stock of stocks) {
    try {
      logger.info(`\n  ${stock.symbol}...`);

      const rawNews = await fetchNews(stock.symbol);

      if (rawNews.failed) issues.push(`${stock.symbol}: every news source failed`);
      if (!rawNews.length) {
        logger.info(`  ⚪ No news found — skipping Supabase log for this slot`);
        await sleep(1500);
        continue;
      }

      rawNews.forEach(n => logger.info(`    📰 [${getArticleRecencyWeight(n.published_at).toFixed(2)}w] ${n.headline.substring(0, 70)}`));

      const analyzedNews = newsAnalyzer.analyzeNews(rawNews, stock.symbol);
      const { newsScore, totalRecencyWeight, scoredArticles } =
        scoreNewsWithRecency(rawNews, analyzedNews);

      logger.info(`  → News score: ${newsScore.toFixed(2)} | Recency weight: ${totalRecencyWeight.toFixed(2)} | Articles: ${analyzedNews.length}`);

      // ── Log to Supabase (permanent record, used by master at EOD) ───────────
      const { error: supaError } = await supabase
        .from('intraday_news_log')
        .upsert({
          date:           TODAY,
          symbol:         stock.symbol,
          run_slot:       runSlot,
          news_score:     newsScore,
          recency_weight: totalRecencyWeight,
          article_count:  analyzedNews.length,
          headlines:      scoredArticles,   // stored as JSONB for audit
        }, { onConflict: 'date,symbol,run_slot' });

      if (supaError) {
        logger.warn(`  Supabase log failed for ${stock.symbol}: ${supaError.message}`);
      } else {
        logger.info(`  ✓ Logged to Supabase (slot ${runSlot})`);
      }

      // ── Update Redis frontend cache ──────────────────────────────────────────
      // Recompute composite using frozen master scores + new news score
      if (redisClient && stock.score_breakdown) {
        // Only the news component moved, so move the total by news weight x change. (The old full recompute used the pre-rebuild weights
        // and silently dropped the earnings adjustment on every intraday run.) ETF news weight 0.35, stocks 0.07, as in daily-update.js.
        // The weight is the one the daily score was BUILT with (profile + weights stored in score_breakdown by daily-update).
        // Until the first nightly run after this change, a labelled legacy fallback derives it from the same params.json.
        // If the weight or the stored score is unknown we do not guess: headlines are refreshed, the score is left alone.
        const wInfo = newsWeightFor(stock);
        const hasScore = typeof stock.latest_score === 'number' && Number.isFinite(stock.latest_score);
        const oldNews = typeof stock.score_breakdown.news === 'number' ? stock.score_breakdown.news : null;
        if (wInfo.weight == null || !hasScore || oldNews == null) {
          issues.push(`${stock.symbol}: news weight or stored score unavailable (${wInfo.source}); headlines refreshed, score unchanged`);
        } else {
          const newTotal = stock.score_breakdown._8kCriticalOverride ? stock.latest_score
            : Math.max(0, Math.min(10, stock.latest_score + wInfo.weight * (newsScore - oldNews)));
          const roundedTotal = Math.round(newTotal * 10) / 10;
          stock.score_breakdown.news = newsScore;
          stock.latest_score         = roundedTotal;
          // a holding the daily run could not rate stays unrated: news alone never creates a verdict
          stock.composite_signal     = stock.score_gate?.held ? 'INSUFFICIENT_DATA' : stock.shock?.applied ? stock.composite_signal : scoreBand(roundedTotal, marketRegime);   // same banding function and regime as the daily engine
          stock.composite_regime     = marketRegime;
          stock.news_weight_source   = wInfo.source;
        }
        stock.recent_news          = rawNews.map(n => ({
          headline:     n.headline,
          url:          n.url,
          published_at: n.published_at,
        }));
        stock.news_last_updated = new Date().toISOString();

        logger.info(`  ✓ Redis: composite ${stock.latest_score ?? 'n/a'}/10 → ${stock.composite_signal ?? 'n/a'} (${marketRegime})`);
        updatedCount++;
      }

    } catch (e) {
      logger.error(`  Error processing ${stock.symbol}: ${e.message}`);
    }

    // NewsData.io rate limit: ~1 req/sec on free tier
    await sleep(1500);
  }

  // ── Flush Redis ─────────────────────────────────────────────────────────────
  if (redisClient) {
    try {
      portfolio.stocks      = stocks;
      portfolio.lastUpdated = new Date().toISOString();
      await redisClient.set('portfolio', JSON.stringify(portfolio));
      logger.info(`\n→ Redis flushed (${updatedCount} stocks updated)`);
      await redisClient.quit();
    } catch (e) {
      logger.error('Redis flush failed: ' + e.message);
      issues.push('Redis flush failed: ' + e.message);
    }
  }

  logger.info('\n╔════════════════════════════════════════════════════════════╗');
  logger.info(`║  NEWS UPDATE COMPLETE — Slot ${runSlot} logged to Supabase          ║`);
  logger.info('╚════════════════════════════════════════════════════════════╝');
  ci.finish('Intraday news', issues, { Slot: runSlot, 'Stocks updated in Redis': updatedCount });
  process.exit(issues.some(i => i.startsWith('Redis')) ? 1 : 0);
}

updateNewsOnly().catch(err => {
  logger.error('FATAL:', err);
  process.exit(1);
});
