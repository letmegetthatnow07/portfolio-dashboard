'use strict';
/** Daily engine (Layer 1) integrity fixtures, worked out by hand. */
const fs = require('fs'), path = require('path');
const R = require('../lib/shared/returns');
const quant = require('../lib/quant-engine');
const { cascadeStatus } = require('../lib/cascade-status');
const { PARAMS } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const near = (a, b) => Math.abs(a - b) < 1e-12;
const bar = (day, c) => ({ t: day * 86400000, c });

// Returns: the stock has no bar for session 2, so 1 -> 3 is two days and must not count as one.
const r = R.alignedReturns([bar(0, 100), bar(1, 110), bar(3, 121), bar(4, 133.1)], [0, 1, 2, 3, 4].map(d => bar(d, 100 + d)));
t(r.stock.length === 2 && near(r.stock[0], 0.10) && near(r.stock[1], 0.10) && r.gaps === 1, 'a gap is rejected and counted', r);

// Beta: stock moves exactly 1.5x the benchmark. 30 returns is usable but labelled limited.
let m = 100, s = 100; const B = [bar(0, m)], S = [bar(0, s)];
for (let i = 1; i <= 30; i++) { const x = i % 2 ? 0.01 : -0.01; m *= 1 + x; s *= 1 + 1.5 * x; B.push(bar(i, m)); S.push(bar(i, s)); }
const b = R.calculateBetaDetailed(S, B);
t(Math.abs(b.beta - 1.5) < 1e-9 && b.n === 30 && b.flags.includes('LIMITED_SAMPLE'), 'beta 1.5 on a limited sample', b);

// ADD needs the full history of dated quality scores.
const need = PARAMS.add.qualityObservations;
const hist = n => Array.from({ length: n }, (_, i) => ({ date: `d${String(i).padStart(3, '0')}`, fund_score: i ? 7.5 : 6.5 }));
t(quant.evaluateAdd(hist(2), 10, 50, 0.05) === false, 'two points never add');
t(quant.evaluateAdd(hist(need - 1), 10, 50, 0.05) === false, 'one short never adds');
t(quant.evaluateAdd(hist(need), 10, 50, 0.05) === true, 'full history can add');
t(quant.evaluateAdd(Array.from({ length: need }, () => ({ date: 'same', fund_score: 7.5 })), 10, 50, 0.05) === false, 'repeated dates count once');

// Warning windows say when they have not been tested.
const c = cascadeStatus(hist(30));
t(c.w1 === 'OK' && c.w2 === 'OK' && c.w3 === 'UNAVAILABLE' && c.w4 === 'UNAVAILABLE' && c.observations === 30, 'cascade availability', c);

// Removed inputs stay removed.
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const live = ['scripts/daily-update.js', 'scripts/earnings-event.js', 'lib/quant-engine.js'].map(read).join('\n');
t(!/generativelanguage|GEMINI_API_KEY|filings-sentiment|filing_narrative_/.test(live), 'no AI or filing-tone calls');
t(!/fetchSECCashFlow|fetchCashFlowTTM/.test(live), 'SEC cash flow comes from the stored quarters only');
t(!fs.existsSync(path.join(__dirname, '../scripts/filing-narrative.js')), 'filing-narrative is deleted');
t(/event_type:\s+'RESULTS_RELEASED'/.test(read('scripts/earnings-event.js')), 'earnings rows carry the required event_type');
const wf = read('../.github/workflows/daily-update.yml');
t(!/\|\| true/.test(wf) && !/filing-narrative|GEMINI/.test(wf) && !/npm install/.test(wf), 'workflow hides no failure and runs no AI step');

// A market holiday has no bar in either series, so the sessions on each side are neighbours and the return counts.
const h = R.alignedReturns([bar(0, 100), bar(2, 110)], [bar(0, 100), bar(2, 101)]);
t(h.stock.length === 1 && !h.gaps, 'holiday is not a gap', h);
// The same bar twice counts once. Two different closes for one date are dropped, and no return jumps across them.
const same = R.alignedReturns([bar(0, 100), bar(1, 110), bar(1, 110)], [bar(0, 100), bar(1, 101)]);
t(same.stock.length === 1 && near(same.stock[0], 0.10), 'identical duplicate counts once', same);
for (const [s2, b2, who] of [[[bar(1, 999)], [], 'stock'], [[], [bar(1, 999)], 'benchmark']]) {
  const d = R.alignedReturns([bar(0, 100), bar(1, 110), bar(2, 121), ...s2], [bar(0, 100), bar(1, 101), bar(2, 102), ...b2]);
  t(d.stock.length === 0 && d.gaps === 1, `conflicting ${who} date is rejected`, d);
}

// Every workflow runs a Node version that the locked packages accept.
const lock = require('../package-lock.json').packages;
const nodeNeeded = Math.max(0, ...Object.values(lock).filter(p => !p.dev).map(p => Number(/^>=\s*(\d+)[.\d]*$/.exec(p.engines?.node ?? '')?.[1] ?? 0)));
const dir = path.join(__dirname, '../../.github/workflows');
for (const f of fs.readdirSync(dir)) for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/node-version:\s*'?(\d+)/g)) t(Number(m[1]) >= nodeNeeded, `${f} uses Node ${m[1]}, packages need ${nodeNeeded}`);

// ── Part B ──────────────────────────────────────────────────────────────────
const { inputGate, requiredMissing } = require('../lib/layer1-gate');
const full = { has: { roic: true, rev3y: true }, fcfMarginKnown: true, fcfMargin: 0.2, fcfYield: 0.03, debtToEquity: 0 };
t(requiredMissing(full).length === 0, 'complete inputs, zero debt included, are complete', requiredMissing(full));
t(requiredMissing({ ...full, has: { roic: false, rev3y: true } })[0] === 'roic', 'no ROIC is named');
t(requiredMissing({ ...full, fcfMargin: -0.1, fcfYield: null }).length === 0, 'a cash burner with no yield is not a gap');
const weights = PARAMS.scoringProfiles.stock_with_insider;
const g = (total, missing, coverage) => inputGate({ isETF: false, fundamentals: full, scoreObj: { total, weights, missing, coverage } });
t(g(6, ['news'], 0.93).definitive, 'news missing, 5.65 to 6.35 is HOLD either way');
t(!g(7.4, ['news'], 0.93).definitive, 'news missing, 7.05 to 7.75 crosses into BUY');
t(!g(6, ['rating', 'insider'], 0.75).definitive, '75% coverage is below the gate');

// The live scoring method itself, lifted from the daily script.
const daily = read('scripts/daily-update.js');
const method = (from, to) => daily.slice(daily.indexOf(from), daily.indexOf(to));
const quiet = { info() {}, warn() {}, error() {} };
const { applyWeights, coverageOf } = require('../lib/shared/params');
const engine = new Function('SCORING_PARAMS', 'PARAMS', 'applyWeights', 'coverageOf', 'logger', `return ({ ${method('  calculateScore(', '  getSignal(score')} })`)(PARAMS.layer1, PARAMS, applyWeights, coverageOf, quiet);
const tech = o => engine.calculateScore({ price: 100 }, null, { sma200: 100, sma50: 100, rsi: 50, ...o }, null, null, null);
t(tech({}).tech === 6, 'flat trend 5, RSI 50 scores 7, technical 6', tech({}).tech);
t(tech({ rsi: null }).tech === 5 && tech({ rsi: null }).missing.includes('tech'), 'no RSI is not read as oversold', tech({ rsi: null }));
t(tech({ sma200: null }).missing.includes('tech'), 'no 200-session average is listed as missing');
const fund = de => engine.calculateScore({ price: 1 }, { roic: 0.3, fcfMargin: 0.2, fcfMarginKnown: true, debtToEquity: de, grossMargin: 0.5, revenueGrowth3Y: 0.1, revenueGrowthYoY: 0.1, fcfYield: 0.02, fcfConversion: 1, _raw: { cashM: 900, totalDebtM: 10 } }, null, null, null, null).fund;
t(fund(-1) === fund(1.6), 'negative equity scores 2 even with more cash than debt (same as D/E 1.6)', [fund(-1), fund(1.6)]);

// The fundamentals reader, with a fake provider.
async function reader() {
  let metric;
  const fx = new Function('axios', `return ({ ${method('  async fetchFundamentals(', '  async fetchTechnicals(')} })`)({ get: async () => ({ data: { metric } }) });
  metric = { operatingCashFlowTTM: -50, capitalExpendituresTTM: 30, revenueTTM: 400, marketCapitalization: 1000 };
  const a = await fx.fetchFundamentals('X');
  t(near(a.fcfMargin, -0.2) && near(a.fcfYield, -0.08), 'operating -50 less capex 30 is -80: margin -20%, yield -8%', [a.fcfMargin, a.fcfYield]);
  metric = { operatingCashFlowTTM: 100, revenueTTM: 400, marketCapitalization: 1000 };
  const b2 = await fx.fetchFundamentals('X');
  t(b2.fcfMarginKnown === false && b2.fcfYield === null, 'unknown capex leaves free cash flow unknown', [b2.fcfMargin, b2.fcfYield]);
}

reader().then(() => {
console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} layer1-integrity tests passed`);
process.exit(fail ? 1 : 0);
});
