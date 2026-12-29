'use strict';
/** The switch checks, and the filing-event rule on a real kind of case. */
const fs = require('fs'), path = require('path');
const { fields, limiter, completeQuarters } = require('../scripts/switch-checks');
const { PARAMS, applyWeights, coverageOf } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const some = fields({ roiAnnual: 0, revenueGrowth3Y: -2, operatingCashFlowTTM: 10, capitalExpendituresTTM: 4 });
t(some.ROIC && some['3-year revenue growth'], 'zero and negative are values', some);
t(!some['Free-cash-flow margin'] && some['Free-cash-flow amount'] && !some['Debt / equity'], 'no revenue means no margin, though the amount is known', some);
const q = (n, end, o = {}) => ({ concept: `q:${n}`, period_end: end, value: 1, unit: 'USD', state: 'OK', public_at: `${end}T00:00:00Z`, ...o });
const full = end => ['ocf', 'capex', 'revenue'].map(n => q(n, end));
const run = [...full('2025-03-31'), ...full('2025-06-30'), q('ocf', '2025-09-30'), ...full('2025-12-31'), ...full('2026-03-31'), ...full('2026-06-30')];
t(completeQuarters(run) === 3, 'a quarter without capex breaks the run', completeQuarters(run));

// Companies file item 3.01 for a voluntary move to another exchange (e.g. NYSE to Nasdaq), not only for trouble.
const src = fs.readFileSync(path.join(__dirname, '../scripts/daily-update.js'), 'utf8');
const engine = new Function('SCORING_PARAMS', 'PARAMS', 'applyWeights', 'coverageOf', 'logger', `return ({ ${src.slice(src.indexOf('  calculateScore('), src.indexOf('  getSignal(score'))} })`)(PARAMS.layer1, PARAMS, applyWeights, coverageOf, { info() {}, warn() {}, error() {} });
const score = hint => engine.calculateScore({ price: 100 }, { roic: 0.3, fcfMargin: 0.2, fcfMarginKnown: true, debtToEquity: 0, grossMargin: 0.6, revenueGrowth3Y: 0.15, revenueGrowthYoY: 0.15, fcfYield: 0.03, fcfConversion: 1 },
  { rsi: 50, sma200: 100, sma50: 100 }, null, null, null, false, null, false, null, { item: '3.01', label: 'DELISTING NOTICE', hint, icon: '', scoreAdj: PARAMS.layer1.EVENT_8K_SCORE['3.01'], daysOld: 1 });
const off = score('critical'), on = score('negative');
t(off.total === 0 && off._8kCriticalOverride, 'rule off: a healthy company moving exchange is forced to zero', off.total);
t(on.total > 0 && !on._8kCriticalOverride, 'rule on: it is reviewed, not forced to zero', on.total);
t(/eightKRules && recent8K\?\.item === '3\.01'/.test(src), 'the switch changes item 3.01 only');

(async () => {
  let used = 0;
  const good = await limiter(async ({ cap }) => ++used <= cap, 'w');
  const bad = await limiter(async () => true, 'w');
  t(good.ok && !bad.ok, 'the limiter check fails if the cap is not enforced', [good, bad]);
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} switch-checks tests passed`);
  process.exit(fail ? 1 : 0);
})();
