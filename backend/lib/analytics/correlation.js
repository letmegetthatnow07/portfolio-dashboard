'use strict';
/** Rolling return correlation and the pair comparisons. Pure: generate-correlation.js does the reading and saving. */
const { looksLikeSplit } = require('../shared/returns');
const { PARAMS } = require('../shared/params');
const C = require('./config.json').correlation;

const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function pearson(x, y) {
  const n = x.length;
  if (n !== y.length || n < C.minReturns) return { r: null, n, lowConfidence: true };
  const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
  const mx = mean(x), my = mean(y);
  let top = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { const a = x[i] - mx, b = y[i] - my; top += a * b; dx += a * a; dy += b * b; }
  const d = Math.sqrt(dx * dy);
  return { r: d === 0 ? null : top / d, n, lowConfidence: n < C.fullConfidenceReturns };
}

/** calendar: session dates of the benchmark. Outside its range (or without it) the calendar-day gap rule applies. */
function matrixOf(prices, tickers, dates, calendar = []) {
  const session = new Map(calendar.map((d, i) => [d, i]));
  const first = calendar[0], last = calendar[calendar.length - 1];
  const covered = d => calendar.length > 0 && d >= first && d <= last;
  const oneDay = (a, b) => (covered(a) && covered(b) ? session.get(b) === session.get(a) + 1 : (Date.parse(b) - Date.parse(a)) / 86400000 <= C.maxGapDaysWithoutCalendar);
  const matrix = {}, lowConfidence = {}, dataPoints = {}, splitSkips = {};
  tickers.forEach((t1, i) => {
    matrix[t1] = {};
    tickers.forEach((t2, j) => {
      if (t1 === t2) { matrix[t1][t2] = 1.0; return; }
      const shared = dates.filter(d => prices[t1][d] !== undefined && prices[t2][d] !== undefined && (!covered(d) || session.has(d)));
      const r1 = [], r2 = [];
      for (let k = 1; k < shared.length; k++) {
        const prev = shared[k - 1], cur = shared[k];
        if (!oneDay(prev, cur)) continue;
        const a0 = prices[t1][prev], a1 = prices[t1][cur], b0 = prices[t2][prev], b1 = prices[t2][cur];
        if (!(a0 > 0 && b0 > 0)) continue;
        const x = (a1 - a0) / a0, y = (b1 - b0) / b0;
        if (looksLikeSplit(x)) { splitSkips[t1] = (splitSkips[t1] || 0) + 1; continue; }
        if (looksLikeSplit(y)) { splitSkips[t2] = (splitSkips[t2] || 0) + 1; continue; }
        r1.push(x); r2.push(y);
      }
      const p = pearson(r1, r2);
      matrix[t1][t2] = p.r === null ? null : parseFloat(p.r.toFixed(3));
      if (p.r !== null && p.lowConfidence) (lowConfidence[t1] ||= {})[t2] = true;
      if (i < j) (dataPoints[t1] ||= {})[t2] = p.n;
    });
  });
  return { matrix, lowConfidence, dataPoints, splitSkips };
}

/** rows: regime_flags, newest first. A missing figure is left out of its average, never counted as 0. */
function regimeStats(rows, shortCutoff) {
  const acc = {};
  for (const row of rows) {
    const a = acc[row.symbol] ||= { ex: [], exShort: [], q: [], qShort: [], w2: 0, w3: 0, w4: 0, rows: 0, action: row.action, regime: row.regime_status };
    // beta exactly 1 with excess exactly 0 is the old failed-calculation default, not a measurement
    const failed = num(row.beta_63d) === 1 && num(row.excess_return_pct) === 0;
    const ex = failed ? null : num(row.excess_return_pct), q = num(row.quality_score), recent = row.date >= shortCutoff;
    if (ex !== null) { a.ex.push(ex); if (recent) a.exShort.push(ex); }
    if (q !== null) { a.q.push(q); if (recent) a.qShort.push(q); }
    if (row.w2_confirmed) a.w2++;
    if (row.w3_confirmed) a.w3++;
    if (row.w4_confirmed) a.w4++;
    a.rows++;
  }
  const avg = list => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);
  return Object.fromEntries(Object.entries(acc).map(([sym, a]) => {
    const w2Pct = a.w2 / a.rows, w3Pct = a.w3 / a.rows, w4Pct = a.w4 / a.rows;
    const cascadeHealth = w4Pct > C.cascade.criticalW4Share ? 'CRITICAL' : w3Pct > C.cascade.decayingW3Share ? 'DECAYING' : w2Pct > C.cascade.weakeningW2Share ? 'WEAKENING' : 'HEALTHY';
    return [sym, { alpha21: avg(a.exShort), alpha63: avg(a.ex), qual21: avg(a.qShort), qual63: avg(a.q), cascadeHealth, w2Pct, w3Pct, w4Pct,
      dataRows: a.rows, action: a.action || 'HOLD', regime_status: a.regime || 'NORMAL' }];
  }));
}

const gap = (a, b) => (num(a) === null || num(b) === null ? null : a - b);

function evaluate(s, other) {
  const reasons = [], p = C.points;
  let score = 0;
  const short = gap(s.alpha21, other.alpha21), long = gap(s.alpha63, other.alpha63), quality = gap(s.qual63, other.qual63);
  if (short > C.minAlphaEdge) { score += p.edgeShort; reasons.push(`+${short.toFixed(1)}% alpha edge (21d)`); }
  else if (short > 0) score += p.edgeShortWeak;
  if (long > C.minAlphaEdge / 2 && short > C.minAlphaEdge) { score += p.edgeLong; reasons.push(`confirmed over 63d (+${long.toFixed(1)}%)`); }
  else if (long > 0 && short > 0) { score += p.edgeLongWeak; reasons.push(`weak 63d confirmation (+${long.toFixed(1)}%)`); }
  if (quality > C.minQualityEdge) { score += p.quality; reasons.push(`higher quality score (${s.qual63.toFixed(1)} vs ${other.qual63.toFixed(1)})`); }
  if (s.cascadeHealth === 'HEALTHY') score += p.healthy;
  const blocked = C.blockedActions.includes(s.action) || C.blockedRegimes.includes(s.regime_status) || C.blockedCascade.includes(s.cascadeHealth);
  return { score, reasons, blocked };
}

function insightsOf(tickers, matrix, stats) {
  const out = [];
  for (let i = 0; i < tickers.length; i++) {
    for (let j = i + 1; j < tickers.length; j++) {
      const t1 = tickers[i], t2 = tickers[j], corr = matrix[t1][t2];
      if (corr === null || corr < PARAMS.correlation.flag) continue;
      const s1 = stats[t1], s2 = stats[t2];
      const base = { pair: [t1, t2], correlation: corr,
        corrTier: corr >= PARAMS.correlation.extreme ? 'extreme' : corr >= PARAMS.correlation.high ? 'high' : 'moderate',
        t1Stats: s1 || null, t2Stats: s2 || null };
      const wait = reason => out.push({ ...base, verdict: 'MONITOR', verdictReason: reason, winner: null, loser: null });
      if (!(s1?.dataRows >= C.minHistoryRows && s2?.dataRows >= C.minHistoryRows)) { wait(`Too little stored history (under ${C.minHistoryRows} days) to compare them.`); continue; }
      const e1 = evaluate(s1, s2), e2 = evaluate(s2, s1);
      if (e1.blocked && e2.blocked) { wait(`Both ${t1} and ${t2} are in a decay or sell regime. Hold both until conditions improve.`); continue; }
      let first;                                                        // true: t1 ranks higher
      if (e1.blocked !== e2.blocked) first = e2.blocked;
      else if (e1.score !== e2.score) first = e1.score > e2.score;
      else { wait('Not enough evidence to prefer either one. Both show similar alpha and quality. Watch for a gap to open.'); continue; }
      const [winner, loser, w, l, we, le] = first ? [t1, t2, s1, s2, e1, e2] : [t2, t1, s2, s1, e2, e1];
      const winnerReasons = le.blocked ? [`${loser} is in ${l.cascadeHealth} cascade / ${l.action} action`] : we.reasons;
      out.push({ ...base, verdict: we.score >= C.recommendScore ? 'RECOMMEND' : 'WEAK_SIGNAL', winner, loser,
        winnerAlpha21: w.alpha21, winnerAlpha63: w.alpha63, winnerQual63: w.qual63, winnerCascade: w.cascadeHealth, winnerAction: w.action, winnerRegime: w.regime_status,
        loserAlpha21: l.alpha21, loserAlpha63: l.alpha63, loserQual63: l.qual63, loserCascade: l.cascadeHealth, loserAction: l.action, loserRegime: l.regime_status,
        winnerReasons, winnerScore: we.score });
    }
  }
  const tier = { RECOMMEND: 0, WEAK_SIGNAL: 1, MONITOR: 2 };
  return out.sort((a, b) => tier[a.verdict] - tier[b.verdict] || b.correlation - a.correlation);
}

module.exports = { pearson, matrixOf, regimeStats, insightsOf };
