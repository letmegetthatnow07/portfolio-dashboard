'use strict';
/** One company from filed rows to the outcome record: filing -> figures -> score -> gate -> prediction -> outcomes -> audit. */
const fs = require('fs'), path = require('path');
const { readFiledFacts } = require('../lib/filed-facts');
const { readSecFigures, shareFields } = require('../lib/sec-figures');
const { withSecCash } = require('../lib/range-score');
const { inputGate } = require('../lib/layer1-gate');
const { savePrediction } = require('../lib/history-writer');
const outcomes = require('../lib/analytics/outcomes');
const { auditRecord } = require('../lib/data-audit');
const { PARAMS, applyWeights, coverageOf } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const ends = ['2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'];
const row = (concept, period_end, value, unit = 'USD', o = {}) => ({ concept, period_end, value, unit, state: 'OK', public_at: `${period_end}T00:00:00Z`, hash: `${concept}|${period_end}|${value}`, ...o });
const good = [...ends.flatMap(e => [row('q:ocf', e, 30e6), row('q:capex', e, 5e6), row('q:revenue', e, 100e6), row('q:netIncome', e, 15e6)]),
  row('EntityCommonStockSharesOutstanding', '2025-04-15', 100e6, 'shares'), row('EntityCommonStockSharesOutstanding', '2026-04-15', 108e6, 'shares')];
const wrong = row('q:ocf', '2026-03-31', 9e12, 'USD', { public_at: '2026-04-20T00:00:00Z' });   // a bad row, later quarantined
const store = { query: async table => ({ state: 'OK', data: table === 'financial_facts' ? [...good, wrong] : [{ record_ref: wrong.hash, released_at: null }] }) };
const src = fs.readFileSync(path.join(__dirname, '../scripts/daily-update.js'), 'utf8');
const engine = new Function('SCORING_PARAMS', 'PARAMS', 'applyWeights', 'coverageOf', 'logger', `return ({ ${src.slice(src.indexOf('  calculateScore('), src.indexOf('  getSignal(score'))} })`)(PARAMS.layer1, PARAMS, applyWeights, coverageOf, { info() {}, warn() {}, error() {} });

(async () => {
  const at = '2026-05-01';
  t((await readFiledFacts(store, 'X', at)).data.length === good.length, 'the quarantined row is gone before anyone reads it');
  const f = await readSecFigures(store, 'X', at);
  t(f.ttm.state === 'OK' && f.ttm.fcf === 100e6 && f.ttm.revenue === 400e6, 'trailing year: 120 - 20 = 100 on 400', f.ttm);
  const provider = { has: { roic: true, rev3y: true, revYoY: true, opMarginValue: 0.3 }, marketCapM: 2000, roic: 0.3, fcfMargin: 0, fcfMarginKnown: false, fcfYield: null, debtToEquity: 0.2, grossMargin: 0.6, revenueGrowth3Y: 0.15, revenueGrowthYoY: 0.15 };
  const filed = withSecCash(provider, f.ttm);
  t(filed.fcfMargin === 0.25 && filed.fcfYield === 0.05, 'margin 25%, yield 100 / 2000 = 5%', [filed.fcfMargin, filed.fcfYield]);
  const fundamentals = { ...filed, ...shareFields(f, []) };
  t(fundamentals.sharesYoYPct === 8 && fundamentals.dilutionFlag === 'heavy', '8% more shares');
  const score = engine.calculateScore({ price: 100 }, { ...fundamentals }, { rsi: 50, sma200: 100, sma50: 100 }, null, null, null);
  const gate = inputGate({ isETF: false, fundamentals, scoreObj: score });
  t(!gate.reasons.some(r => /fcf/.test(r)), 'filed cash flow satisfies the gate', gate.reasons);
  t(!inputGate({ isETF: false, fundamentals: provider, scoreObj: score }).definitive, 'without it the same company is not definitive');
  let saved;
  await savePrediction({ from: () => ({ upsert: async r => { saved = r[0]; return { error: null }; } }) }, { symbol: 'X', as_of: `${at}T00:00:00Z`, model_version: 'daily-engine', params_version: PARAMS.paramsVersion, payload: { to: 'HOLD', score: score.total } });
  t(outcomes.evaluations({ predictions: [{ id: 1, ...saved }] })[0].label === 'HOLD', 'analytics reads the saved verdict');
  const audit = auditRecord({ isETF: false, fundamentals, technicals: { sma200: 1, rsi: 50 }, ratings: {}, insiderData: null, secFigures: f, gate });
  t(audit['Filed cash flow (trailing year)'] === 'OK' && audit['Filed share change'] === 'usable' && audit['Insider data'] === 'missing', 'the audit counts the same facts', audit);
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} end-to-end tests passed`);
  process.exit(fail ? 1 : 0);
})();
