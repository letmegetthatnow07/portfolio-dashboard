'use strict';
/** Prices, splits, dividends (Polygon/Massive) and rates (FRED), all through provider.js so quotas are respected. */
const POLY = 'https://api.polygon.io';
const day = t => new Date(t).toISOString().slice(0, 10);

function marketData({ provider, polygonKey, fredKey }) {
  const get = async (name, url) => {
    const r = await provider.call(name, url, { timeoutMs: 20000 });
    if (r.state !== 'OK') throw new Error(`${name} ${r.state}: ${r.reason}`);
    return r.data;
  };
  const t = s => encodeURIComponent(s);
  return {
    async bars(symbol, from, to) {
      const d = await get('polygon', `${POLY}/v2/aggs/ticker/${t(symbol)}/range/1/day/${from}/${to}?adjusted=true&sort=asc&limit=50000&apiKey=${polygonKey}`);
      return (d.results || []).filter(b => b.c > 0).map(b => ({ date: day(b.t), open: b.o ?? null, high: b.h ?? null, low: b.l ?? null, close: b.c, volume: b.v ?? null }));
    },
    async splits(symbol) {
      const d = await get('polygon', `${POLY}/v3/reference/splits?ticker=${t(symbol)}&limit=1000&apiKey=${polygonKey}`);
      return (d.results || []).filter(x => x.split_from > 0 && x.split_to > 0).map(x => ({ date: x.execution_date, ratio: x.split_to / x.split_from }));
    },
    async dividends(symbol, from) {
      const d = await get('polygon', `${POLY}/v3/reference/dividends?ticker=${t(symbol)}&ex_dividend_date.gte=${from}&limit=1000&apiKey=${polygonKey}`);
      return (d.results || []).filter(x => x.cash_amount > 0 && x.ex_dividend_date && (!x.currency || x.currency === 'USD'))
        .map(x => ({ date: x.ex_dividend_date, amount: x.cash_amount }));
    },
    async fred(series, from) {
      if (!fredKey) throw new Error('FRED_API_KEY is not set');
      const d = await get('fred', `https://api.stlouisfed.org/fred/series/observations?series_id=${t(series)}&observation_start=${from}&file_type=json&api_key=${fredKey}`);
      return (d.observations || []).filter(o => o.value !== '.' && Number.isFinite(Number(o.value))).map(o => ({ date: o.date, close: Number(o.value) }));
    },
  };
}

module.exports = { marketData };
