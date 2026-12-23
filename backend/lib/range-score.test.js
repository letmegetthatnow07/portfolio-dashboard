'use strict';
/** Differential test: the real calculateScore() from daily-update.js against the range calculation. */
const fs = require('fs'), path = require('path');
const { PARAMS, applyWeights, coverageOf } = require('../lib/shared/params');
const { rangeCheck, fundPart, techPart } = require('../lib/range-score');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const src = fs.readFileSync(path.join(__dirname, '../scripts/daily-update.js'), 'utf8');
const P = new Function(`return ${src.match(/const SCORING_PARAMS = (\{[\s\S]*?\n\});/)[1]}`)();
const method = src.slice(src.indexOf('  calculateScore('), src.indexOf('  getSignal(score'));
const quiet = { info() {}, warn() {}, error() {} };
const engine = new Function('SCORING_PARAMS', 'PARAMS', 'applyWeights', 'coverageOf', 'logger', `return ({ ${method} })`)(P, PARAMS, applyWeights, coverageOf, quiet);

let seed = 11; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const between = (a, b) => +(a + rnd() * (b - a)).toFixed(4);
const pick = a => a[Math.floor(rnd() * a.length)];
const full = { roic: true, grossMargin: true, rev3y: true, revYoY: true, opMargin: true };
function sample() {
  const f = {
    has: { ...full }, roic: between(-0.2, 0.6), fcfMargin: between(-0.2, 0.5), fcfMarginKnown: true,
    debtToEquity: between(-1, 3), grossMargin: between(0.1, 0.9), _grossMargin5Y: between(0.1, 0.7),
    revenueGrowth3Y: between(-0.2, 0.6), revenueGrowthYoY: between(-0.2, 0.9), fcfConversion: between(-1, 1.5),
    fcfYield: between(0.001, 0.09), marketCapM: between(500, 500000), _raw: { cashM: between(0, 900), totalDebtM: between(0, 900) },
  };
  if (f.fcfMargin <= 0) f.fcfYield = null;      // real data: no positive cash-flow yield without positive cash flow
  const sbc = pick([0, between(1, 3000)]);
  const capex = { capexException: rnd() < 0.2, earningsQualityFlag: rnd() < 0.2 ? 'risk' : null };
  const price = between(20, 500);
  const tech = { rsi: between(5, 95), sma200: between(20, 500), sma50: between(20, 500), historyAsc: new Array(250).fill({}) };
  return { f, sbc, capex, price, tech };
}
function live({ f, sbc, capex, price, tech }) {
  const g = { ...f, _earningsQualityFlag: capex.earningsQualityFlag, ...(sbc > 0 ? { sbcMillions: sbc } : {}) };
  return engine.calculateScore({ price }, g, tech, { buy: 5, hold: 5 }, null, { bought: 0, sold: 0, _source: 'sec-api' }, capex.capexException, 6);
}

// 1. complete data: the two calculations agree
let worst = 0, mism = 0;
for (let i = 0; i < 4000; i++) {
  const s = sample(), o = live(s), fp = fundPart(s.f, { capex: s.capex, sbcMillions: s.sbc }, P), tp = techPart({ price: s.price }, s.tech);
  worst = Math.max(worst, Math.abs(fp.lo - o.fund), Math.abs(fp.hi - o.fund), Math.abs(tp.lo - o.tech), Math.abs(tp.hi - o.tech));
  const r = rangeCheck({ priceData: { price: s.price }, fundamentals: s.f, technicals: s.tech, ratings: { buy: 5, hold: 5 }, insiderData: { _source: 'sec-api' }, hasNews: true, capex: s.capex, sbcMillions: s.sbc, scoreObj: o, scoringParams: P });
  if (r.state === 'MISMATCH') mism++;
}
t(worst < 0.011 && mism === 0, 'complete data matches the live engine', { worst, mism });

// 2. hide inputs: the range must still contain the score the full data would have given
const hide = {
  roic: s => { s.f.has.roic = false; s.f.roic = 0; },
  fcf: s => { s.f.fcfMarginKnown = false; s.f.fcfMargin = 0; s.f.fcfYield = null; s.f.has.opMargin = false; },
  de: s => { s.f.debtToEquity = null; },
  gm: s => { s.f.has.grossMargin = false; s.f.grossMargin = 0; },
  gm5: s => { s.f._grossMargin5Y = null; },
  r3: s => { s.f.has.rev3y = false; s.f.revenueGrowth3Y = 0; },
  r1: s => { s.f.has.revYoY = false; s.f.revenueGrowthYoY = 0; },
  yield: s => { if (s.f.fcfMargin > 0) s.f.fcfYield = null; },
  sbc: s => { s.sbc = null; },
  capex: s => { s.capex = null; },
};
for (const [name, fn] of Object.entries(hide)) {
  let outside = 0, example = null;
  for (let i = 0; i < 1500; i++) {
    const s = sample(), truth = live(s).fund, gapped = { ...s, f: { ...s.f, has: { ...s.f.has } } };
    fn(gapped);
    const r = fundPart(gapped.f, { capex: gapped.capex, sbcMillions: gapped.sbc }, P);
    if (truth < r.lo - 0.011 || truth > r.hi + 0.011) { outside++; example = example || { truth, r }; }
  }
  t(outside === 0, `hidden ${name}: true score stays inside the range`, { outside, example });
}

// 3. provider fallbacks never count as data
const s = sample(), o = live(s);
const base = { priceData: { price: s.price }, fundamentals: s.f, technicals: s.tech, ratings: null, insiderData: { _source: 'finnhub' }, hasNews: false, capex: s.capex, sbcMillions: s.sbc, scoreObj: o, scoringParams: P };
const r = rangeCheck(base);
t(['insider', 'rating', 'news'].every(k => r.missing.includes(k)) && r.state === 'INSUFFICIENT_COVERAGE', 'invented insider, no rating, no news', r);
t(rangeCheck({ ...base, scoreObj: { ...o, total: 0, _8kCriticalOverride: true } }).state === 'CRITICAL_EVENT', 'critical filing stays separate');
t(techPart({ price: 100 }, { sma200: 90, sma50: 95, rsi: 50, historyAsc: new Array(120).fill({}) }).missing.includes('sma200'), '120 bars is not a 200-day average');
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} range-score tests passed`);
process.exit(fail ? 1 : 0);
