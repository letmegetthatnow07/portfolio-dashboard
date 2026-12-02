'use strict';
const { PARAMS, applyWeights, coverageOf } = require('../lib/shared/params');
const R = require('../lib/shared/returns');
const { scoreBand } = require('../lib/shared/score-band');
const { newsWeightFor } = require('../lib/shared/scoring-snapshot');
const O = require('../lib/shared/observation');
const V = require('../lib/validateAndNormalize');
let pass = 0, fail = 0;
const t = (ok, n, x) => { ok ? pass++ : (fail++, console.log('FAIL', n, x ?? '')); };
const throws = f => { try { f(); return false; } catch { return true; } };

// bands
t(scoreBand(null) === null && scoreBand(undefined) === null && scoreBand(NaN) === null, 'null score -> no band');
t(scoreBand(7.5) === 'BUY' && scoreBand(7.49) === 'HOLD', 'NORMAL buy at 7.5');
t(scoreBand(7.7, 'BEAR') === 'HOLD' && scoreBand(8.0, 'BEAR') === 'BUY', 'BEAR buy at 8.0');
t(scoreBand(7.7, 'STRESSED') === 'HOLD' && scoreBand(7.8, 'STRESSED') === 'BUY', 'STRESSED buy at 7.8');
t(scoreBand(8.5) === 'STRONG_BUY' && scoreBand(8.5, 'BEAR') === 'BUY' && scoreBand(9, 'BEAR') === 'STRONG_BUY', 'strong-buy thresholds');
t(scoreBand(4.5) === 'HOLD' && scoreBand(4.4) === 'REDUCE' && scoreBand(3.5) === 'REDUCE' && scoreBand(3.4) === 'SELL', 'lower bands match production');

// weights
const pn = 'stock_with_insider';
const comp = { fund: 8, insider: 6, rating: 7, tech: 5, news: 5 };
const a = applyWeights(pn, comp);
t(typeof a === 'number' && Math.abs(a - (8*.60+6*.15+7*.10+5*.08+5*.07)) < 1e-9, 'stock_with_insider math matches production', JSON.stringify(a));
t(throws(() => applyWeights(pn, { fund: 8 })), 'applyWeights throws on missing components');
t(throws(() => applyWeights(pn, { ...comp, news: null })), 'null component throws, not 0/5');

// snapshot
t(newsWeightFor({ score_breakdown: { weights: { news: 0.2 }, profile: 'x' } }).source === 'snapshot', 'uses stored weights');
t(newsWeightFor({ instrument_type: 'ETF' }).weight === PARAMS.scoringProfiles.etf_no_ratings.news && newsWeightFor({ instrument_type: 'ETF' }).source.startsWith('legacy'), 'legacy ETF fallback labelled');
t(newsWeightFor({}).weight === PARAMS.scoringProfiles.stock_with_insider.news, 'legacy stock fallback 7%');

// returns: date aligned, gaps
const D = 86400000, t0 = Date.UTC(2026, 0, 5);
const mk = (px, skip = []) => px.map((c, i) => ({ c, t: t0 + i * D })).filter((_, i) => !skip.includes(i));
const base = Array.from({ length: 90 }, (_, i) => 100 + Math.sin(i / 3) * 5 + i * .1);
const sp = base.map(x => x * 1.0);
const stk = base.map((x, i) => 100 + (x - 100) * 2);        // 2x leveraged moves => beta ~2
const b2 = R.calculateBetaDetailed(mk(stk), mk(sp));
t(b2.state === 'OK' && Math.abs(b2.beta - 2) < 0.15, 'beta ~2 for 2x series', JSON.stringify(b2));
t(R.calculateBetaDetailed(mk(stk.slice(0, 10)), mk(sp.slice(0, 10))).state === 'INSUFFICIENT_DATA', 'short history -> INSUFFICIENT_DATA');
const bz = R.calculateBetaDetailed(mk(stk), mk(sp.map(() => 100)));
t(bz.beta === null, 'flat benchmark -> null beta', JSON.stringify(bz));
const bc = R.calculateBetaDetailed(mk(stk.map((x, i) => 100 + (x - 100) * 10)), mk(sp));
t(bc.flags.includes('BETA_CLAMPED') && bc.beta === PARAMS.beta.max, 'clamp flagged', JSON.stringify(bc));
const ar = R.alignedReturns(mk(stk, [30]), mk(sp));
t(ar.stock.length === ar.bench.length, 'date-aligned lengths equal with a missing day');
t(R.nBarReturnPct(mk([1, 2]), 5) === null && Math.abs(R.nBarReturnPct(mk([100, 110]), 1) - 10) < 1e-9, 'nBarReturn null on short, correct otherwise');
t(R.excessReturn(5, 1, null) === null && R.excessReturn(5, 1, 2) === 3, 'excess return');

// observation + validate
t(O.num(null) === null && O.num(0) === 0 && O.num('x') === null && O.num(undefined) === null, 'num never turns null into 0');
t(V.normalizeScore(null) === null && V.normalizeScore(0) === 0 && V.normalizeScore(12) === 10 && V.normalizeScore(-1) === 0, 'normalizeScore');
t(V.normalizeSentiment(null) === null && V.normalizeSentiment(-3) === -1, 'normalizeSentiment');
t(V.normalizePercentage(null) === null && V.normalizePercentage(0) === 0 && V.normalizePercentage(150) === 100, 'normalizePercentage');
t(V.validatePriceData({ price: 0, timestamp: 1 }) === false && V.validatePriceData({ price: -1, timestamp: 1 }) === false, 'price <=0 invalid');

console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} tests passed`);
process.exit(fail ? 1 : 0);shared2.test.js
