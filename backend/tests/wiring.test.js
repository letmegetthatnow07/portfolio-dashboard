'use strict';
// node backend/tests/wiring.test.js
// "One system" checks: no file may define its own copy of a rule that params.json / lib/shared own, and the shared pieces
// must behave the same when called from the places that use them. Static checks read the real source files.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '../..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { PARAMS, applyWeights } = require('../lib/shared/params');
const { scoreBand } = require('../lib/shared/score-band');
const R = require('../lib/shared/returns');
const { classifyInstrument, legacyInstrumentType, isFundLikeRecord } = require('../lib/shared/instrument');
const quant = require('../lib/quant-engine');
const { newsWeightFor } = require('../lib/shared/scoring-snapshot');
const mb = require('../lib/multibagger');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };

const LIVE = ['backend/scripts/daily-update.js', 'backend/scripts/news-update.js', 'backend/scripts/earnings-event.js', 'backend/scripts/filing-narrative.js',
  'backend/scripts/generate-correlation.js', 'backend/scripts/multibagger-screen.js', 'backend/lib/quant-engine.js', 'backend/lib/multibagger.js']
  .filter(f => fs.existsSync(path.join(ROOT, f)));   // a stage may delete a file (Stage 2 removes filing-narrative.js)
const src = new Proxy(Object.fromEntries(LIVE.map(f => [f, read(f)])), { get: (o, k) => o[k] ?? '' });

// one banding function, one weight source
for (const f of ['backend/scripts/daily-update.js', 'backend/scripts/news-update.js']) {
  t(/score-band/.test(src[f]), `${f} uses the shared banding function`);
  t(!/>=\s*(7\.5|8\.5|7\.8|8\.0|9\.0)\)\s*return\s*'(BUY|STRONG_BUY)'/.test(src[f]), `${f} has no private BUY/STRONG_BUY thresholds`);
  t(!/function computeComposite/.test(src[f]), `${f} has no private composite formula`);
}
t(!/finalScore\s*=.*\*\s*0\.\d|fundScore \* 0\.|techScore \* 0\./.test(src['backend/scripts/daily-update.js']), 'daily-update has no hardcoded score weights');
t(/applyWeights\(profile/.test(src['backend/scripts/daily-update.js']) && /newsWeightFor/.test(src['backend/scripts/news-update.js']), 'daily builds with a stored profile; news re-weights from it');
t(/profile,\s*\n\s*weights:/.test(src['backend/scripts/daily-update.js']), 'daily-update stores profile + weights with the score');

// one SEC client, one calendar, one taxonomy
for (const f of LIVE) {
  t(!/example\.com|portfolio\.local/.test(src[f]), `${f}: no placeholder SEC contact`);
  if (f !== 'backend/lib/quant-engine.js') t(!/get\(\s*'https:\/\/www\.sec\.gov\/files\/company_tickers/.test(src[f]), `${f}: no private ticker->CIK download`);
}
t(/company_tickers\.json/.test(read('backend/lib/shared/sec.js')), 'the only ticker->CIK download lives in shared/sec.js');
for (const f of ['backend/scripts/daily-update.js', 'backend/scripts/news-update.js']) {
  t(/sessionDate\(\)/.test(src[f]) && !/const TODAY = new Date\(\)/.test(src[f]), `${f}: TODAY is the New York session date`);
}
t(!/function checkMarketOpen/.test(src['backend/scripts/earnings-event.js']) && !/function checkMarketOpen/.test(src['backend/scripts/filing-narrative.js']), 'no dead private market-open checks');
t(!/instrument_type\s*(===|!==)\s*'ETF'/.test(src['backend/scripts/earnings-event.js'] + src['backend/scripts/filing-narrative.js'] + src['backend/scripts/multibagger-screen.js']), 'scripts use isFundLikeRecord, not private ETF string checks');
t(!/ETF_TYPES\s*=/.test(src['backend/lib/multibagger.js']) && !/ETF_TYPES\s*=/.test(read('api/portfolio/add.js')), 'no second list of ETF types');
t(!/raw:\s*'Common Stock'/.test(src['backend/scripts/daily-update.js']), 'a failed lookup is never defaulted to Common Stock');

// dashboard reads the same numbers
const ui = read('src/components/enhanced-portfolio-dashboard.jsx');
t(/params\.json/.test(ui) && /PARAMS\.tax\.exitTax/.test(ui), 'dashboard tax rate comes from params.json');
t(!/absCeiling = (30|25|20|16|12|8);/.test(ui) && /stockCeilingByScore/.test(ui), 'dashboard ceilings come from params.json');
t(!/label=[^\n]*\((60|15|10|8|7|65|35)%\)/.test(ui), 'dashboard shows no hardcoded weight percentages');
t(mb.PARAMS.EXIT_TAX === PARAMS.tax.exitTax || process.env.CGT_RATE, 'multibagger default tax equals params.json');

// every PARAMS.a.b reference in live code exists in params.json
const missing = [];
for (const f of [...LIVE, 'backend/lib/shared/score-band.js']) {
  for (const m of read(f).matchAll(/\bPARAMS\.(\w+)\.(\w+)/g)) {
    if (!(m[1] in PARAMS) || !(m[2] in PARAMS[m[1]])) missing.push(`${f}: PARAMS.${m[1]}.${m[2]}`);
  }
}
t(missing.length === 0, 'every PARAMS reference resolves', missing.join('; '));

// behaviour: the shared pieces agree wherever they are called
t(legacyInstrumentType(classifyInstrument({ finnhubType: 'REIT' })) === 'ETF' && isFundLikeRecord({ instrument_type: 'ETF' }), 'REIT stays on the fund path with the legacy value ETF');
t(legacyInstrumentType(classifyInstrument({})) === 'Unknown', 'unverified security is Unknown, not Stock');
t(isFundLikeRecord({ scoring_path: 'OPERATING_COMPANY', instrument_type: 'ETF' }) === false, 'new scoring_path wins over the legacy value');
t(mb.isEtfProfile({ type: 'ETP' }) && mb.isEtfProfile({ type: 'REIT' }) && !mb.isEtfProfile({ type: 'Common Stock' }) && !mb.isEtfProfile({}), 'multibagger fund test uses the shared taxonomy');
t(quant.classifyRegime(PARAMS.regime.marketNoiseAbove + 0.01) === 'MARKET_NOISE' && quant.classifyRegime(PARAMS.regime.marketNoiseAbove - 0.01) === 'WATCH', 'regime boundary = params');
t(quant.classifyRegime(null) === 'INSUFFICIENT_DATA' && quant.calculateExcessReturn(null, 1, 2) === null, 'missing excess return is INSUFFICIENT_DATA, not 0');
t(quant.calculateBeta([{ c: 1, t: 1 }], [{ c: 1, t: 1 }]) === null, 'short history gives beta null, not 1.0');
const day = i => ({ c: 100 + (i > 16 ? i - 16 : 0), v: i > 16 ? 3000 : 1000, rsi: 30, t: i });
const h20 = Array.from({ length: 20 }, (_, i) => day(i));
t(quant.evaluateSpring(h20, PARAMS.spring.minQuality + 0.1, 0) === true, 'spring fires above the params quality bar');
t(quant.evaluateSpring(h20, PARAMS.spring.minQuality, 0) === false, 'spring needs strictly more than the params quality bar');
t(quant.evaluateSpring(h20.map(d => ({ ...d, v: 0 })), 9, 0) === false, 'spring cannot fire without volume data');
t(quant.evaluateSpring(h20, 9, PARAMS.spring.minExcess7d - 1) === false, 'spring rejects a falling knife below params minExcess7d');
const q63 = Array.from({ length: PARAMS.add.qualityObservations }, (_, i) => ({ fund_score: i ? 7.5 : 6.5 }));
t(quant.evaluateAdd(q63, PARAMS.add.minExcess21d + 1, PARAMS.add.maxRsi - 1, PARAMS.add.maxWeight - 0.01) === true && quant.evaluateAdd(q63, PARAMS.add.minExcess21d + 1, PARAMS.add.maxRsi - 1, PARAMS.add.maxWeight) === false, 'ADD weight limit = params');
t(quant.evaluateAdd(q63, null, 50, 0.01) === false, 'ADD cannot fire on a missing excess return');
t(R.looksLikeSplit(-0.75) && R.looksLikeSplit(1.0) && !R.looksLikeSplit(-0.45) && !R.looksLikeSplit(-0.1), 'split guard keeps genuine moves and drops split-shaped ones');
for (const [profile, w] of Object.entries(PARAMS.scoringProfiles)) {
  const stock = { score_breakdown: { profile, weights: w } };
  t(newsWeightFor(stock).weight === w.news && newsWeightFor(stock).source === 'snapshot', `news weight matches stored profile ${profile}`);
}
t(applyWeights('stock_with_insider', { fund: 10, insider: 10, rating: 10, tech: 10, news: 10 }) > 9.999, 'weights sum to 1');
const legacy = (s, r) => { const b = r === 'BEAR' ? 8.0 : r === 'STRESSED' ? 7.8 : 7.5, sb = r === 'BEAR' ? 9.0 : 8.5; return s >= sb ? 'STRONG_BUY' : s >= b ? 'BUY' : s >= 4.5 ? 'HOLD' : s >= 3.5 ? 'REDUCE' : 'SELL'; };
let same = true;
for (const r of ['NORMAL', 'STRESSED', 'BEAR']) for (let s = 0; s <= 10; s += 0.05) if (scoreBand(+s.toFixed(2), r) !== legacy(+s.toFixed(2), r)) same = false;
t(same, 'scoreBand equals the legacy banding on the whole grid (no recalibration)');

// Layer 2 numbers now also live in params.json; until Stage 1 reads them from there, the two must stay identical
const drift = Object.entries(PARAMS.layer2).filter(([k]) => k in mb.PARAMS && !['REFRESH_DAYS'].includes(k) && mb.PARAMS[k] !== PARAMS.layer2[k]).map(([k]) => k);
t(drift.length === 0, 'params.json layer2 equals multibagger.js constants', drift.join(', '));
t(Object.entries(PARAMS.switches).every(([, v]) => v === false), 'every new switch ships off');

console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} wiring tests passed`);
process.exit(fail ? 1 : 0);
