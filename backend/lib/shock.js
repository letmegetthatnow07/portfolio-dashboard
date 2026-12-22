'use strict';
/**
 * Market and single-stock shock detector. Pure: same inputs and asOf give the same output.
 * Series are [{ date: 'YYYY-MM-DD', value }] ascending, one row per session.
 * A trigger that lacks history is listed in `insufficient`; it is never read as "no shock".
 */
const { PARAMS } = require('./shared/params');

const sd = a => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const median = a => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const returnsOf = s => s.map((r, i) => (i && s[i - 1].value > 0 && r.value > 0 ? r.value / s[i - 1].value - 1 : null));
const EPS = 1e-9;   // so that a move of exactly 3.00% counts despite floating point

/** 5-day realised volatility at i divided by its median over the previous 252 sessions. null = not enough history. */
function volRatio(ret, i, P) {
  const vol = j => { const w = ret.slice(j - P.volDays + 1, j + 1); return j - P.volDays + 1 >= 1 && w.every(x => x != null) ? sd(w) : null; };
  const current = vol(i);
  const past = [];
  for (let j = i - P.volMedianDays; j < i; j++) { const v = j >= 0 ? vol(j) : null; if (v == null) return null; past.push(v); }
  const m = median(past);
  return current != null && m > 0 ? current / m : null;
}

const asOfDate = (series, date) => (series || []).filter(r => r.date <= date);

function marketTriggers(ctx, date) {
  const P = PARAMS.shock, out = [], insufficient = [];
  const i = ctx.spy.findIndex(r => r.date === date);
  const move = i >= 0 ? ctx.spyRet[i] : null;
  if (move == null) insufficient.push('SPY_MOVE'); else if (Math.abs(move) >= P.spyMove - EPS) out.push('SPY_MOVE');
  const ratio = i >= 0 ? volRatio(ctx.spyRet, i, P) : null;
  if (ratio == null) insufficient.push('SPY_VOL'); else if (ratio >= P.volShockRatio - EPS) out.push('SPY_VOL');
  const vix = asOfDate(ctx.vix, date), v = vix[vix.length - 1], vp = vix[vix.length - 2];
  if (!v || v.date !== date) insufficient.push('VIX');
  else if (v.value >= P.vixLevel || (vp && vp.value > 0 && v.value / vp.value - 1 >= P.vixJump - EPS)) out.push('VIX');
  const tnx = asOfDate(ctx.dgs10, date), y = tnx[tnx.length - 1], yp = tnx[tnx.length - 2];
  if (!y || y.date !== date || !yp) insufficient.push('DGS10');
  else if (Math.abs(y.value - yp.value) * 100 >= P.yieldMoveBp - EPS) out.push('DGS10');
  return { triggers: out, insufficient, volRatio: ratio };
}

function stockShockAt(ret, i) {
  const P = PARAMS.shock;
  const w = ret.slice(i - P.stockSdDays, i);
  if (i - P.stockSdDays < 1 || ret[i] == null || w.some(x => x == null)) return null;
  return Math.abs(ret[i]) >= Math.max(P.stockMinMove, P.stockSdMultiple * sd(w)) - EPS;
}

function catalystFor({ dates, i, reportDates = [], filingDates = [], headlineCounts = {}, marketShock }) {
  const P = PARAMS.shock, near = (d, before, after) => dates.slice(Math.max(0, i - before), i + after + 1).includes(d);
  if (reportDates.some(d => near(d, 1, 1))) return 'EARNINGS';
  if (filingDates.some(d => near(d, 2, 0))) return 'FILING_8K';
  const prior = dates.slice(Math.max(0, i - P.headlineDays), i).map(d => headlineCounts[d]);
  if (prior.length === P.headlineDays && prior.every(Number.isFinite)) {
    const m = median(prior);
    if (m > 0 && headlineCounts[dates[i]] >= P.headlineMultiple * m) return 'NEWS_SPIKE';
  }
  return marketShock ? 'MARKET' : 'UNEXPLAINED';
}

/**
 * Returns { state, active, type, shockDate, startDate, triggers, catalyst, sessionsSince, insufficient }.
 * Window: 5 sessions after the latest shock; a new shock restarts the count; capped at 10 sessions from the
 * first shock (15 if a second arrived); ends early once market volatility is under 1.5x its median and the
 * stock's last 2 sessions are within 2 standard deviations.
 */
function detectShock({ asOf, spy = [], vix = [], dgs10 = [], stock = [], reportDates, filingDates, headlineCounts }) {
  if (!asOf) throw new Error('asOf is required');
  const P = PARAMS.shock;
  const cut = s => asOfDate(s, asOf.slice(0, 10));
  const st = cut(stock), sp = cut(spy);
  const ctx = { spy: sp, spyRet: returnsOf(sp), vix: cut(vix), dgs10: cut(dgs10) };
  const ret = returnsOf(st), dates = st.map(r => r.date), end = st.length - 1;
  const none = { state: 'INSUFFICIENT_HISTORY', active: false, type: null, shockDate: null, startDate: null, triggers: [], catalyst: null, sessionsSince: null, insufficient: ['STOCK_BARS'] };
  if (end < 0) return none;

  let win = null, last = null;
  const calm = i => {
    const r = marketTriggers(ctx, dates[i]).volRatio;
    const base = ret.slice(Math.max(1, win.firstIdx - P.stockSdDays), win.firstIdx);
    if (r == null || r >= P.volCalmRatio || base.length < P.stockSdDays || base.some(x => x == null)) return false;
    const limit = 2 * sd(base);
    return [ret[i - 1], ret[i]].every(x => x != null && Math.abs(x) <= limit);
  };
  for (let i = Math.max(1, end - P.lookbackSessions); i <= end; i++) {
    const market = marketTriggers(ctx, dates[i]);
    const own = stockShockAt(ret, i);
    last = [...market.insufficient, ...(own == null ? ['STOCK_MOVE'] : [])];
    if (win && (i - win.lastIdx > P.windowSessions || i - win.firstIdx > (win.count > 1 ? P.maxSessionsRepeat : P.maxSessions))) win = null;
    if (own || market.triggers.length) {
      if (!win) win = { firstIdx: i, count: 0 };
      Object.assign(win, { lastIdx: i, count: win.count + 1, type: own ? 'STOCK' : 'MARKET', triggers: [...(own ? ['STOCK_MOVE'] : []), ...market.triggers],
        catalyst: catalystFor({ dates, i, reportDates, filingDates, headlineCounts, marketShock: market.triggers.length > 0 }) });
    } else if (win && i - win.lastIdx >= 2 && calm(i)) win = null;   // both "last 2 sessions" must come after the shock
  }
  if (!win) {
    const complete = last && last.length === 0;
    return { ...none, state: complete ? 'OK' : 'INSUFFICIENT_HISTORY', insufficient: last ?? ['STOCK_BARS'] };
  }
  return { state: 'OK', active: true, type: win.type, shockDate: dates[win.lastIdx], startDate: dates[win.firstIdx], triggers: win.triggers,
    catalyst: win.catalyst, sessionsSince: end - win.lastIdx, insufficient: last };
}

module.exports = { detectShock, volRatio, catalystFor };
