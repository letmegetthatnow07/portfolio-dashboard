'use strict';
/** Split history states, one-change-at-a-time comparison, growth-spending reading and coverage. Worked by hand. */
const fs = require('fs'), path = require('path');
const { fetchSplits, splitHistory, shareStatus } = require('../lib/split-history');
const { runExperiments, revisedRules, growthAware } = require('../lib/experiments');
const { reinvestment } = require('../lib/reinvestment');
const { inputGate } = require('../lib/layer1-gate');
const { basisId } = require('../lib/score-basis');
const { PARAMS, applyWeights, coverageOf } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const res = (status, body, headers = {}) => ({ ok: status === 200, status, headers, json: async () => body });
const ask = (request, extra = {}) => fetchSplits({ symbol: 'X', from: '2025-01-01', to: '2026-01-01', key: 'secretkey', request, sleep: async () => {}, ...extra });

(async () => {
  t((await ask(async () => res(200, { status: 'OK', results: [] }))).state === 'NO_SPLITS', 'asked and none');
  t((await ask(async () => res(200, { status: 'OK', results: [{ split_from: 1, split_to: 2 }] }))).state === 'OK', 'a split');
  t((await ask(async () => res(200, { status: 'OK', results: [], next_url: 'u' }))).state === 'POLYGON_INCOMPLETE', 'more pages is incomplete');
  t((await ask(async () => res(200, {}))).splits === null, 'an empty body is not "no splits"');
  const waits = []; let n = 0;
  const after = await ask(async () => (++n < 2 ? res(429, null, { 'retry-after': '7' }) : res(200, { status: 'OK' })), { sleep: async ms => waits.push(ms) });
  t(after.state === 'NO_SPLITS' && waits[0] === 7000, 'Retry-After is respected', [after, waits]);
  n = 0;
  t((await ask(async () => { n++; return res(429, null); })).state === 'POLYGON_RATE_LIMITED' && n === 1 + PARAMS.layer1.SPLIT_HISTORY.retries, 'retries are bounded', n);
  n = 0;
  t((await ask(async () => { n++; return res(403, null); })).state === 'POLYGON_FAILED' && n === 1, 'a refusal that will not change is not retried');

  const rows = []; let calls = 0;
  const store = { query: async () => ({ data: rows }), saveSnapshot: async r => (rows.push(r), { state: 'OK' }) };
  const go = (to, now) => splitHistory({ store, symbol: 'X', from: 'a', to, now, key: 'k', sleep: async () => {}, request: async () => { calls++; return res(200, { status: 'OK', results: [] }); } });
  const day = 86400000;
  await go('b', 0); await go('b', day); t(calls === 1, 'the same window is asked once', calls);
  await go('c', day); t(calls === 2, 'new filed dates ask again');
  await go('b', (PARAMS.layer1.SPLIT_HISTORY.cacheDays + 1) * day); t(calls === 3, 'an old answer is refreshed');
  await splitHistory({ store, symbol: 'X', from: 'z', to: 'z', key: 'k', sleep: async () => {}, request: async () => res(403, null) });
  t(!rows.some(r => r.payload.to === 'z'), 'a failure is not cached');

  t(shareStatus({ shares: null, sharesReason: 'conflict' }) === 'SEC_CONFLICT' && shareStatus({ shares: null, sharesReason: 'stale' }) === 'SEC_STALE', 'filing reasons');
  t(shareStatus({ shares: {} }, { state: 'POLYGON_RATE_LIMITED', splits: null }) === 'POLYGON_RATE_LIMITED' && shareStatus({ shares: {} }, { state: 'NO_SPLITS', splits: [] }, null) === 'SPLIT_ADJUSTMENT_UNTRUSTED'
    && shareStatus({ shares: {} }, { state: 'NO_SPLITS', splits: [] }, 2) === 'NO_SPLITS', 'provider and result reasons');

  // The engine's own scoring method, so the comparison cannot drift from it.
  const src = fs.readFileSync(path.join(__dirname, '../scripts/daily-update.js'), 'utf8');
  const engine = new Function('SCORING_PARAMS', 'PARAMS', 'applyWeights', 'coverageOf', 'logger', `return ({ ${src.slice(src.indexOf('  calculateScore('), src.indexOf('  getSignal(score'))} })`)(PARAMS.layer1, PARAMS, applyWeights, coverageOf, { info() {}, warn() {}, error() {} });
  // capex exception on, FCF 1% of market value, stock pay 3x free cash flow
  const f = { roic: 0.3, fcfMargin: 0.05, fcfMarginKnown: true, fcfYield: 0.01, sbcMillions: 300, marketCapM: 10000, debtToEquity: 0.2, grossMargin: 0.6, revenueGrowth3Y: 0.15, revenueGrowthYoY: 0.15, fcfConversion: 1 };
  const score = (x, insiders, rules) => engine.calculateScore({ price: 100 }, x, { rsi: 50, sma200: 100, sma50: 100 }, null, null, insiders, true, null, false, null, null, rules);
  const R = revisedRules();
  const live = score({ ...f }, null, PARAMS.layer1), revised = score({ ...f }, null, R);
  t(live.drivers.sbcPenalty === 2.5 && revised.drivers.sbcPenalty === 0, 'revised rules: no second stock-pay penalty', [live.drivers, revised.drivers]);
  t(Math.abs(revised.drivers.fcfYield - (0.01 - 300 / 10000)) < 1e-12, 'revised price yield is after stock pay: 1% - 3% = -2%', revised.drivers.fcfYield);
  const noBonus = engine.calculateScore({ price: 100 }, { ...f }, null, null, null, null, false, null, false, null, null, R);
  t(noBonus.fund === revised.fund, 'revised rules give no points for higher spending', [noBonus.fund, revised.fund]);
  t(R.MOAT.yieldAdjustment === 0 && R.MOAT.weights.conversion === 0 && Math.abs(Object.values(R.MOAT.weights).reduce((a, b) => a + b) - 1) < 1e-9, 'moat: no price, no conversion, weights still total 1');
  t(PARAMS.layer1.CAPEX_FCF_BONUS > 0 && PARAMS.layer1.MOAT.yieldAdjustment > 0, 'the live rules are not touched');

  const columns = runExperiments({ score, base: { ...f, fcfMarginKnown: false, fcfYield: null }, filed: f, form4: { state: 'OK', bought: 0, rawBought: 0, sold: 5e6, _source: 'sec-form4' } });
  t(columns.length === 6 && columns.every(Number.isFinite), 'six columns', columns);
  t(columns[0] !== columns[1] && columns[2] < columns[0], 'cash alone and insiders alone each move it', columns);
  const none = runExperiments({ score, base: f, filed: null, form4: { state: 'FAILED' } });
  t(none[1] === null && none[2] === null && none[4] === null, 'missing evidence is "not available", not a number', none);

  // Growth spending: four quarters per year for 2023, 2025 and 2026; values are yearly totals.
  const make = ({ rev, profit, capex, ocf, equity, debt, cash, interest = [1, 1, 1], opts = { shareChange: 0 }, drop = [], years = [2023, 2025, 2026] }) => {
    const out = [];
    years.forEach((y, k) => {
      ['03-31', '06-30', '09-30', '12-31'].forEach(d => [['q:revenue', rev], ['q:operatingIncome', profit], ['q:netIncome', profit], ['q:capex', capex], ['q:ocf', ocf], ['q:interestExpense', interest]]
        .forEach(([concept, v]) => out.push({ concept, period_end: `${y}-${d}`, value: v[k] / 4, unit: 'USD', state: 'OK', public_at: `${y}-${d}T00:00:00Z` })));
      [['b:equity', equity], ['b:debtNoncurrent', debt], ['b:cash', cash]].forEach(([concept, v]) => out.push({ concept, period_end: `${y}-12-31`, value: v[k], unit: 'USD', state: 'OK', public_at: `${y}-12-31T00:00:00Z` }));
    });
    return reinvestment(out.filter(r => !drop.includes(r.concept)), '2027-01-15', opts);
  };
  const base = { rev: [1000, 1700, 2000], profit: [200, 420, 500], capex: [100, 300, 400], ocf: [250, 520, 600], equity: [1000, 1600, 2000], debt: [200, 200, 200], cash: [100, 100, 100] };
  const is = (name, o, state, extra = () => true) => { const v = make({ ...base, ...o }); t(v.state === state && extra(v), `${name}: ${state}`, v); };
  is('high investment, fast growth, high return', {}, 'PRODUCTIVE_REINVESTMENT');
  is('high investment, fast growth, returns not there yet', { profit: [200, 230, 250], equity: [1000, 1100, 2000] }, 'INVESTMENT_IN_PROGRESS');
  is('money in for over a year and still poor', { profit: [200, 190, 195], margin: 0, equity: [1000, 1900, 2000] }, 'LOW_RETURN_REINVESTMENT');
  is('poor older money is not hidden by fast growth', { profit: [200, 200, 210], equity: [1000, 1900, 2000] }, 'LOW_RETURN_REINVESTMENT');
  is('slow sales, high return is not low return', { rev: [1000, 1020, 1040] }, 'PRODUCTIVE_REINVESTMENT');
  is('strong business, no new investment', { capex: [100, 170, 200], ocf: [300, 520, 600], equity: [1000, 1020, 1050] }, 'UNVERIFIED', v => v.business === 'HEALTHY');
  is('negative cash flow, rising debt, weak cover, falling cash', { profit: [100, 90, 80], ocf: [200, 200, 150], debt: [300, 700, 1200], cash: [300, 150, 50], interest: [20, 40, 60] }, 'FINANCING_STRAIN');
  is('share-funded expansion with high returns and plenty of cash', { ocf: [250, 250, 250], cash: [900, 900, 900], equity: [1500, 2100, 2500], opts: { shareChange: 12 } }, 'PRODUCTIVE_REINVESTMENT', v => v.funding === 'new shares');
  is('losses but more cash than debt and margins improving', { profit: [-400, -200, -100], ocf: [-100, -50, 0], capex: [100, 300, 400], cash: [3000, 2500, 2000], equity: [3200, 3000, 3000], opts: { shareChange: 12 } }, 'INVESTMENT_IN_PROGRESS', v => v.funding === 'new shares');
  is('under a year of cash and no return', { profit: [-100, -200, -300], ocf: [-50, -100, -200], cash: [900, 700, 200], debt: [0, 0, 0], equity: [900, 1000, 1200], interest: [0, 0, 0] }, 'FINANCING_STRAIN');
  is('no debt tag and no interest is no debt', { drop: ['b:debtNoncurrent', 'q:interestExpense'] }, 'PRODUCTIVE_REINVESTMENT');
  is('interest paid but no debt tag is unknown', { drop: ['b:debtNoncurrent'] }, 'UNVERIFIED');
  is('no operating profit filed: net profit is used and said', { drop: ['q:operatingIncome'] }, 'PRODUCTIVE_REINVESTMENT', v => v.metrics.basis === 'net profit plus interest');
  is('a bank is not judged', { opts: { industry: 'Banking' } }, 'NOT_APPLICABLE');
  t(reinvestment([], '2027-01-15').state === 'UNVERIFIED', 'no filings: unverified');

  // Only a productive reading excuses the extra spending, and only in the shadow column.
  const view = make(base);
  const aware = growthAware({ ...f }, view);
  t(view.metrics.extraCapex === 200 && aware.fcfMargin > f.fcfMargin && aware.fcfYield > f.fcfYield, '400 capex against 10% of 2000 sales is 200 extra', [view.metrics.extraCapex, aware]);
  t(growthAware({ ...f }, { ...view, state: 'LOW_RETURN_REINVESTMENT' }).fcfMargin === f.fcfMargin, 'low return is excused nothing');

  const g = inputGate({ isETF: false, fundamentals: { has: { roic: true, rev3y: true }, fcfMarginKnown: false, debtToEquity: 0, fcfYield: null }, scoreObj: { total: 7, coverage: 1, missing: [], weights: PARAMS.scoringProfiles.stock_with_insider } });
  t(g.requiredCoverage === 0.6, 'two of five required inputs missing is 60%', g.requiredCoverage);
  t(basisId(false, null, true, { state: 'OK' }) === 'provider+filed-insiders' && basisId(false, null, false, { state: 'OK' }) === 'provider', 'filed insiders change the score basis only when switched on');
  // every top-level helper the nightly loop calls is still declared (an edit once removed one and only a live run showed it)
  for (const name of ['modelVersion', 'splitRequest', 'writeShadowSummary', 'writeGateSummary', 'writeRangeSummary', 'writeCashSummary', 'fetchFred']) {
    t(new RegExp(`(const|function) ${name}\\b`).test(src), `${name} is declared`);
  }
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} shadow-and-splits tests passed`);
  process.exit(fail ? 1 : 0);
})();
