// api/portfolio/market-regime.js
// Returns the market regime the daily engine computed (Redis key "market_regime", written by backend/scripts/daily-update.js).
//   200 { regime: 'NORMAL' | 'STRESSED' | 'BEAR', spy21d, spyMaxDD21d, date }
//   204 nothing stored yet (the dashboard then shows no regime badge)
// The dashboard already called this path; the route did not exist before, so the regime badge never appeared.
import { createClient } from 'redis';

let redisClient = null;
async function getRedisClient() {
  if (!redisClient) {
    redisClient = createClient({ url: process.env.REDIS_URL });
    redisClient.on('error', err => console.error('Redis error:', err));
    await redisClient.connect();
  }
  return redisClient;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    const client = await getRedisClient();
    const raw = await client.get('market_regime');
    if (!raw) return res.status(204).end();
    let data;
    try { data = JSON.parse(raw); } catch { return res.status(500).json({ error: 'Malformed market regime data in cache' }); }
    return res.status(200).json(data);
  } catch (err) {
    console.error('[market-regime API]', err.message);
    return res.status(500).json({ error: 'Failed to retrieve market regime', message: err.message });
  }
}
