'use strict';
/** Split history states, one-change-at-a-time comparison, growth-spending reading and coverage. Worked by hand. */
const fs = require('fs'), path = require('path');
const { fetchSplits, splitHistory, shareStatus } = require('../lib/split-history');
const { runExperiments, revisedRules } = require('../lib/experiments');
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
  t(columns.length === 5 && columns.every(Number.isFinite), 'five columns', columns);
  t(columns[0] !== columns[1] && columns[2] < columns[0], 'cash alone and insiders alone each move it', columns);
  const none = runExperiments({ score, base: f, filed: null, form4: { state: 'FAILED' } });
  t(none[1] === null && none[2] === null && none[4] === null, 'missing evidence is "not available", not a number', none);

  // Growth spending. Four year-end quarters now and three years earlier.
  const ends = y => [`${y}-03-31`, `${y}-06-30`, `${y}-09-30`, `${y}-12-31`];
  const make = ({ rev, profit, capex, ocf, equity, debt, cash, interest = 1 }) => {
    const out = [];
    [2023, 2026].forEach((y, k) => {
      ends(y).forEach(e => [['q:revenue', rev], ['q:operatingIncome', profit], ['q:capex', capex], ['q:ocf', ocf], ['q:netIncome', profit], ['q:interestExpense', [interest, interest]]]
        .forEach(([concept, v]) => out.push({ concept, period_end: e, value: v[k] / 4, unit: 'USD', state: 'OK', public_at: `${e}T00:00:00Z` })));
      [['b:equity', equity], ['b:debtNoncurrent', debt], ['b:cash', cash]].forEach(([concept, v]) => out.push({ concept, period_end: `${y}-12-31`, value: v[k], unit: 'USD', state: 'OK', public_at: `${y}-12-31T00:00:00Z` }));
    });
    return reinvestment(out, '2027-01-15');
  };
  const good = make({ rev: [1000, 2000], profit: [200, 500], capex: [100, 400], ocf: [250, 600], equity: [1000, 2000], debt: [200, 200], cash: [100, 100] });
  t(good.state === 'PRODUCTIVE_REINVESTMENT', 'profit up 300 on 1000 added capital (24% after tax), sales up 26% a year', good);
  const early = make({ rev: [1000, 2000], profit: [200, 250], capex: [100, 500], ocf: [250, 550], equity: [1000, 2000], debt: [200, 200], cash: [100, 100] });
  t(early.state === 'INVESTMENT_IN_PROGRESS', 'sales growing, returns not there yet', early);
  const poor = make({ rev: [1000, 1050], profit: [200, 190], capex: [100, 400], ocf: [500, 500], equity: [1000, 2000], debt: [200, 200], cash: [100, 100] });
  t(poor.state === 'LOW_RETURN_REINVESTMENT', 'capital doubled, sales flat', poor);
  const strain = make({ rev: [1000, 1200], profit: [100, 100], capex: [100, 500], ocf: [200, 200], equity: [1000, 1000], debt: [100, 900], cash: [100, 100] });
  t(strain.state === 'FINANCING_STRAIN', 'negative free cash flow funded by debt', strain);
  t(make({ rev: [1000, 1200], profit: [100, 60], capex: [100, 150], ocf: [200, 300], equity: [500, 500], debt: [900, 900], cash: [100, 100], interest: 40 }).state === 'FINANCING_STRAIN', 'interest cover 1.5 with net debt');
  t(reinvestment([], '2027-01-15').state === 'UNVERIFIED', 'no filings: unverified');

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
