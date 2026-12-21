import { createClient } from 'redis';
import instrument from '../../backend/lib/shared/instrument.js';
const { classifyInstrument, legacyInstrumentType } = instrument;

// ─── REDIS CLIENT ────────────────────────────────────────────────────────────

let redisClient = null;

async function getRedisClient() {
  if (!redisClient) {
    redisClient = createClient({ url: process.env.REDIS_URL });
    redisClient.on('error', err => console.error('Redis error:', err));
    await redisClient.connect();
  }
  return redisClient;
}

// ─── INSTRUMENT ENRICHMENT ────────────────────────────────────────────────────
//
// Two-source enrichment pipeline, run in parallel on add:
//
// Source A — FMP profile (primary for sector/industry/name/ETF flag):
//   Returns: companyName, sector, industry, exchange, country, currency,
//            isEtf (bool), isFund (bool), isActivelyTrading (bool), image
//   Free tier: 250 calls/day — one add = 1 call, fine.
//
// Source B — Finnhub profile2 (primary for instrument type classification):
//   Returns: type ("Common Stock", "ETP", "REIT", "DR", etc.), name,
//            exchange, country, expenseRatio (for ETFs)
//   Free tier: 60 calls/min — one add = 2 calls (profile2 + quote), fine.
//
// ETF detection logic (belt-and-suspenders):
//   1. FMP isEtf === true  → ETF
//   2. FMP isFund === true → ETF (closed-end funds, interval funds)
//   3. Finnhub type in ['ETP','ETF','Closed-End Fund','REIT','Open-End Fund'] → ETF
//   4. Otherwise → Stock (or ADR, preferred share — treated as stock)
//
// This handles ANY instrument you might add in the future — SHLD, AVNV, any
// new ETF, REIT, ADR — without ever touching this file.

async function enrichInstrument(symbol) {
  const result = {
    name:            symbol,          // official company/fund name
    sector:          'Unknown',
    industry:        'Unknown',
    exchange:        null,
    country:         null,
    currency:        null,            // only set when a provider states it (never assumed USD)
    isETF:           false,           // legacy flag: true for anything on the fund path
    instrumentType:  null,            // raw Finnhub type string (null = lookup returned nothing)
    classification:  null,            // shared taxonomy result (type, scoringPath, verified, flags)
    lookupOk:        false,
    expenseRatio:    null,            // annual % cost (ETFs only)
    isActivelyTrading: true,
    logoUrl:         null,
    currentPrice:    0,
    changePercent:   0,
  };

  // ── Parallel fetch: FMP profile + Finnhub profile2 + Finnhub quote ──────────
  const [fmpData, finnhubProfile, finnhubQuote] = await Promise.allSettled([
    fetch(
      `https://financialmodelingprep.com/stable/profile?symbol=${symbol}&apikey=${process.env.FMP_API_KEY}`,
      { signal: AbortSignal.timeout(8000) }
    ).then(r => r.json()).catch(() => null),

    fetch(
      `https://finnhub.io/api/v1/stock/profile2?symbol=${symbol}&token=${process.env.FINNHUB_API_KEY}`,
      { signal: AbortSignal.timeout(6000) }
    ).then(r => r.json()).catch(() => null),

    fetch(
      `https://finnhub.io/api/v1/quote?symbol=${symbol}&token=${process.env.FINNHUB_API_KEY}`,
      { signal: AbortSignal.timeout(6000) }
    ).then(r => r.json()).catch(() => null),
  ]);

  // ── Process FMP ─────────────────────────────────────────────────────────────
  const fmp = fmpData.status === 'fulfilled' && fmpData.value?.[0]
    ? fmpData.value[0] : null;

  if (fmp) {
    if (fmp.companyName) result.name    = fmp.companyName;
    if (fmp.sector)      result.sector  = fmp.sector  || 'Unknown';
    if (fmp.industry)    result.industry = fmp.industry || 'Unknown';
    if (fmp.exchangeShortName || fmp.exchange) result.exchange = fmp.exchangeShortName || fmp.exchange;
    if (fmp.country)     result.country  = fmp.country;
    if (fmp.currency)    result.currency = fmp.currency;
    if (fmp.image)       result.logoUrl  = fmp.image;
    if (fmp.isActivelyTrading === false) result.isActivelyTrading = false;

    result.fmpIsEtf = fmp.isEtf === true;
    result.fmpIsFund = fmp.isFund === true;
    result.lookupOk = true;
  }

  // ── Process Finnhub profile ──────────────────────────────────────────────────
  const fhProfile = finnhubProfile.status === 'fulfilled' && finnhubProfile.value
    ? finnhubProfile.value : null;

  if (fhProfile) {
    // Override name from Finnhub only if FMP didn't provide one
    if (!fmp?.companyName && fhProfile.name) result.name = fhProfile.name;

    // Store raw type string for logging
    if (fhProfile.type) result.instrumentType = fhProfile.type;

    if (fhProfile.name || fhProfile.type) result.lookupOk = true;
    if (fhProfile.currency && !fmp?.currency) result.currency = fhProfile.currency;

    // Expense ratio — Finnhub provides this for ETFs in decimal (e.g. 0.0013 = 0.13%)
    if (fhProfile.expenseRatio != null) {
      result.expenseRatio = parseFloat((fhProfile.expenseRatio * 100).toFixed(4));
    }

    // Exchange and country from Finnhub if not from FMP
    if (!result.exchange && fhProfile.exchange) result.exchange = fhProfile.exchange;
    if (!result.country  && fhProfile.country)  result.country  = fhProfile.country;
  }

  // ── Process Finnhub quote (initial price) ────────────────────────────────────
  const fhQuote = finnhubQuote.status === 'fulfilled' && finnhubQuote.value
    ? finnhubQuote.value : null;

  if (fhQuote?.c > 0) {
    result.currentPrice   = fhQuote.c;
    result.changePercent  = fhQuote.dp || 0;
  }

  // One taxonomy for the whole system (backend/lib/shared/instrument.js): an unknown security stays UNKNOWN, never "Stock".
  result.classification = classifyInstrument({
    finnhubType: result.instrumentType, fmpIsEtf: result.fmpIsEtf ?? null, fmpIsFund: result.fmpIsFund ?? null, lookupOk: result.lookupOk,
  });
  result.isETF = result.classification.scoringPath === 'FUND_TECH_NEWS';
  return result;
}

// ─── HANDLER ─────────────────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { symbol, quantity, average_price, type: manualType } = req.body;

    // ── Input validation ────────────────────────────────────────────────────
    if (!symbol || typeof symbol !== 'string') {
      return res.status(400).json({ error: 'Symbol is required' });
    }
    const cleanSymbol = symbol.trim().toUpperCase();
    if (cleanSymbol.length === 0 || cleanSymbol.length > 10) {
      return res.status(400).json({ error: 'Symbol must be 1–10 characters' });
    }
    const qty   = quantity      ? parseFloat(quantity)      : 0;
    const avgPx = average_price ? parseFloat(average_price) : 0;
    if (isNaN(qty) || qty < 0) {
      return res.status(400).json({ error: 'Quantity must be a non-negative number' });
    }
    if (isNaN(avgPx) || avgPx < 0) {
      return res.status(400).json({ error: 'Average price must be a non-negative number' });
    }

    // ── Load portfolio ───────────────────────────────────────────────────────
    const client = await getRedisClient();
    let portfolio = { stocks: [], lastUpdated: null };
    try {
      const raw = await client.get('portfolio');
      if (raw) portfolio = JSON.parse(raw);
    } catch (e) {
      console.error('Redis read error:', e);
    }

    // Duplicate check — case-insensitive
    if (portfolio.stocks.find(s => s.symbol.toUpperCase() === cleanSymbol)) {
      return res.status(400).json({ error: `${cleanSymbol} is already in your portfolio` });
    }

    // ── Enrich instrument data ───────────────────────────────────────────────
    // Runs profile2 + profile + quote in parallel — total ~6–8s worst case.
    // This is a one-time cost on add, not per-day. Worth the wait.
    let enriched = {
      name: cleanSymbol, sector: 'Unknown', industry: 'Unknown',
      exchange: null, country: null, currency: null,
      isETF: false, instrumentType: null, lookupOk: false, classification: null,
      expenseRatio: null, isActivelyTrading: true,
      logoUrl: null, currentPrice: 0, changePercent: 0,
    };

    try {
      enriched = await enrichInstrument(cleanSymbol);
      console.log(`[add] ${cleanSymbol}: type=${enriched.instrumentType} isETF=${enriched.isETF} price=${enriched.currentPrice}`);
    } catch (e) {
      console.error(`[add] Enrichment failed for ${cleanSymbol}:`, e.message);
      // Non-fatal — stock is added with defaults, EOD run will fill in data
    }

    // ── Manual type ──────────────────────────────────────────────────────────
    // The provider wins. The manual choice only fills in a type the providers could not give (stays flagged USER_ASSERTED_TYPE),
    // and a manual choice that disagrees with the provider is flagged USER_TYPE_DIFFERS_FROM_PROVIDER so it is visible, not silent.
    enriched.classification = classifyInstrument({
      finnhubType: enriched.instrumentType, fmpIsEtf: enriched.fmpIsEtf ?? null, fmpIsFund: enriched.fmpIsFund ?? null,
      lookupOk: enriched.lookupOk, manualType,
    });
    enriched.isETF = enriched.classification.scoringPath === 'FUND_TECH_NEWS';
    const cls = enriched.classification;

    // ── Build stock object ───────────────────────────────────────────────────
    const newStock = {
      id:           Date.now().toString(),
      symbol:       cleanSymbol,
      name:         enriched.name,
      type:         legacyInstrumentType(cls),         // 'ETF' for every fund-path security, 'Unknown' if unverified
      instrument_class:    cls.type,                     // STOCK | ADR | PREFERRED | REIT | ETF | FUND_OTHER | UNKNOWN
      scoring_path:        cls.scoringPath,              // OPERATING_COMPANY | FUND_TECH_NEWS | BLOCKED
      instrument_verified: cls.verified,                 // VERIFIED | MANUAL | UNVERIFIED
      instrument_flags:    cls.flags,
      instrument_type_raw: enriched.instrumentType,  // e.g. "ETP", "Common Stock", "REIT"
      region:       enriched.country || req.body.region || 'Global',
      sector:       enriched.sector,
      industry:     enriched.industry,
      exchange:     enriched.exchange,
      currency:     enriched.currency,
      expense_ratio: enriched.expenseRatio,          // null for stocks, % for ETFs
      logo_url:     enriched.logoUrl,
      is_actively_trading: enriched.isActivelyTrading,

      // Position data
      quantity:       qty,
      average_price:  avgPx,

      // Live data — populated immediately from the Finnhub quote (null = the quote failed), updated nightly
      current_price:  enriched.currentPrice > 0 ? enriched.currentPrice : null,
      change_percent: enriched.currentPrice > 0 ? enriched.changePercent : null,

      // No score yet: null, not a neutral 5 and not HOLD. The first EOD run fills these in.
      latest_score:   null,
      signal:         'PENDING',
      instrument_type: legacyInstrumentType(cls),

      // Timestamps
      createdAt:  new Date().toISOString(),
      updatedAt:  new Date().toISOString(),
    };

    // ── Save to Redis ────────────────────────────────────────────────────────
    portfolio.stocks.push(newStock);
    portfolio.lastUpdated = new Date().toISOString();
    await client.set('portfolio', JSON.stringify(portfolio));

    // ── Response ─────────────────────────────────────────────────────────────
    return res.status(201).json({
      status:    'success',
      message:   `${cleanSymbol} added successfully`,
      stock:     newStock,
      detected:  {
        type:         newStock.type,
        name:         newStock.name,
        sector:       newStock.sector,
        price:        newStock.current_price,
        expense_ratio: newStock.expense_ratio,
      },
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    console.error('Add stock error:', error);
    return res.status(500).json({
      error:   'Failed to add instrument',
      message: error.message,
    });
  }
}
