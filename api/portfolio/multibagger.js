// api/portfolio/multibagger.js
//   GET  -> { generatedAt, portfolio: {SYM: result}, watchlist: {SYM: result} }
//   POST { symbol } -> screens one PORTFOLIO stock now (used right after a stock is added)
// The weekly portfolio thesis check and the full run live in backend/scripts/multibagger-screen.js.
// Only portfolio stocks are screened here: the stock must exist in the portfolio, because the screen reads
// the old quality engine's output from it and the result is stored under the portfolio.
import { createClient } from 'redis';
import mb from '../../backend/lib/multibagger.js';
import sec from '../../backend/lib/shared/sec.js';
import instrument from '../../backend/lib/shared/instrument.js';
const { isFundLikeRecord } = instrument;

// History saving is optional: if the store module or Supabase is unavailable the route must still work.
async function loadStore() {
  try { const m = await import('../../backend/lib/mb-store.js'); return m.default || m; }
  catch (e) { console.warn('[mb-store] unavailable:', e.message); return null; }
}

let redisClient = null;
async function getRedisClient() {
  if (!redisClient) {
    redisClient = createClient({ url: process.env.REDIS_URL });
    redisClient.on('error', err => console.error('Redis error:', err));
    await redisClient.connect();
  }
  return redisClient;
}
const parse = raw => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const client = await getRedisClient();
    const blob = parse(await client.get(mb.KEY)) || mb.emptyBlob();

    if (req.method === 'GET' && req.query?.history) {
      // Permanent history from Supabase (newest first): GET /api/portfolio/multibagger?history=CRWD
      const sym = String(req.query.history).trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(sym)) return res.status(400).json({ error: 'Valid symbol required' });
      try { const store = await loadStore(); return res.status(200).json({ symbol: sym, rows: store ? await store.readHistory(sym, Number(req.query.limit) || 60) : [] }); }
      catch (e) { return res.status(200).json({ symbol: sym, rows: [], warning: e.message }); }   // the dashboard falls back to the Redis history
    }
    if (req.method === 'GET') return res.status(200).json(blob);
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) return res.status(400).json({ error: 'Valid symbol required' });
    if (!process.env.FINNHUB_API_KEY) return res.status(500).json({ error: 'Screening is not configured (missing data key)' });

    const portfolio = parse(await client.get('portfolio')) || { stocks: [] };
    const stock = (portfolio.stocks || []).find(s => s.symbol.toUpperCase() === symbol) || null;
    if (!stock) return res.status(404).json({ error: `${symbol} is not in the portfolio. Use the Screener tab for stocks you do not own.` });
    if (isFundLikeRecord(stock)) {
      return res.status(200).json({ result: { symbol, status: 'NOT_APPLICABLE', verdict: 'NOT_APPLICABLE' } });
    }
    const held = (Number(stock.quantity) || 0) > 0;

    const inputs = await mb.fetchInputs(symbol, process.env.FINNHUB_API_KEY, process.env.FMP_API_KEY || null);
    if (mb.isEtfProfile(inputs.profile)) {
      const etfResult = mb.screen({ symbol, profile: inputs.profile, isETF: true, source: 'portfolio', held });
      blob.portfolio[symbol] = etfResult;                    // keep the stored result consistent with what we just learned
      await client.set(mb.KEY, JSON.stringify(blob));
      return res.status(200).json({ result: etfResult });
    }
    const sectorCache = parse(await client.get('sector_health')) || { data: {} };
    const filing = parse(await client.get(`filing_narrative_${symbol}`));
    const earnings = parse(await client.get(`earnings_event_${symbol}`));
    const surprises = parse(await client.get(`earnings_surprise_${symbol}`));
    const sectorFund = parse(await client.get('sector_fundamentals')) || { data: {} };
    const sectorHealth = await mb.sectorViewFor({   // never compare a company with itself, also right after it is added
      data: sectorCache.data, fund: sectorFund, symbol, cikOf: s => sec.getCik(s, { redis: client }),
      key: mb.sectorKeyFor(stock?.industry, stock?.sector, inputs.profile.finnhubIndustry, inputs.profile.fmpIndustry, inputs.profile.fmpSector),
    });
    const result = mb.screen({ symbol, ...inputs, stock, filing, earnings, surprises, sectorHealth, prev: blob.portfolio[symbol] || null, source: 'portfolio', held });

    // Advisory entry-timing overlay (PASS names only; a short timeout keeps the request fast; failure is non-fatal)
    try { await mb.attachTiming(result, { polyKey: process.env.POLYGON_API_KEY, fmpKey: process.env.FMP_API_KEY, timeoutMs: 6000 }); } catch (_) { /* optional */ }

    blob.portfolio[symbol] = result;
    await client.set(mb.KEY, JSON.stringify(blob));
    let history = { saved: 0, error: 'history store unavailable' };
    { const store = await loadStore(); if (store) history = await store.saveResults([{ result, source: 'portfolio' }]); }   // permanent history; never throws
    return res.status(200).json({ result, history });   // the caller can see whether the audit trail was saved
  } catch (err) {
    console.error('[multibagger API]', err.message);
    return res.status(500).json({ error: 'Screening failed', message: err.message });
  }
}
