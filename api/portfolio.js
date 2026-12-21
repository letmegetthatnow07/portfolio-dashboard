import { createClient } from 'redis';

let redisClient = null;

async function getRedisClient() {
  if (!redisClient) {
    redisClient = createClient({
      url: process.env.REDIS_URL
    });
    
    redisClient.on('error', (err) => console.error('Redis error:', err));
    await redisClient.connect();
  }
  return redisClient;
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const client = await getRedisClient();
    let portfolio = { stocks: [], lastUpdated: null };

    try {
      const data = await client.get('portfolio');
      if (data) {
        portfolio = JSON.parse(data);
      }
    } catch (e) {
      console.error('Redis read error:', e);
    }

    const stocks = portfolio.stocks || [];
    
    // Calculate total portfolio value safely
    const totalPortfolioValue = stocks.reduce((sum, s) => {
      const price = parseFloat(s.current_price) || 0;
      const qty = parseFloat(s.quantity) || 0;
      return sum + (price * qty);
    }, 0);

    const stats = {
      totalStocks: stocks.length,
      totalValue: totalPortfolioValue,
      strongBuys: stocks.filter(s => s.signal === 'STRONG_BUY').length,
      buys: stocks.filter(s => s.signal === 'BUY').length,
      holds: stocks.filter(s => s.signal === 'HOLD').length,
      reduces: stocks.filter(s => s.signal === 'REDUCE').length,
      sells: stocks.filter(s => s.signal === 'SELL').length,
      // average over scored holdings only: a not-yet-scored position is missing, not a zero
      averageScore: stocks.filter(s => typeof s.latest_score === 'number').length > 0
        ? (stocks.reduce((sum, s) => sum + (typeof s.latest_score === 'number' ? s.latest_score : 0), 0) / stocks.filter(s => typeof s.latest_score === 'number').length).toFixed(2)
        : null
    };

    return res.status(200).json({
      status: 'success',
      timestamp: new Date().toISOString(),
      stats,
      portfolio: stocks
    });

  } catch (error) {
    console.error('Portfolio API error:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Failed to fetch portfolio',
      error: error.message
    });
  }
}
