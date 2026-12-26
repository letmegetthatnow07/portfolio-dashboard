'use strict';
/** Filing-based exit rule, provider limits and a one-off score collapse, worked out by hand. */
const { assess, trackExitRule } = require('../lib/exit-rule');
const { wrap } = require('../lib/quota-http');
const { inputGate } = require('../lib/layer1-gate');
const quant = require('../lib/quant-engine');
const { PARAMS } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

t(assess([8, 8, 8, 8, 7]).state === 'INSUFFICIENT_HISTORY', 'five filings are not enough');
t(assess([8, 8, 8, 8, 7, 6.9]).deteriorated, '7 and 6.9 are each 1 or more below the median before them');
t(!assess([8, 8, 8, 8, 8, 6]).deteriorated, 'one weak filing is not confirmation');
t(!assess([8, 8, 8, 8, 7.1, 7]).deteriorated, 'a fall under one point does not count');

// One bad day after a long steady history is a warning at most, never Trim or Sell.
const steady = Array.from({ length: PARAMS.cascade.w4Days }, () => ({ fund_score: 9 }));
const collapse = [...steady.slice(1), { fund_score: 2 }];
const verdict = quant.evaluateFractalDecay(collapse, 'IDIOSYNCRATIC_DECAY');
t(verdict === 'WATCH', 'one-off collapse gives WATCH', verdict);

// Unknown cash conversion: 0.6 x 0.2 x 0.2 x 10 = 0.24 either way, enough to cross 7.5 from 7.4.
const f = { has: { roic: true, rev3y: true }, fcfMarginKnown: true, fcfMargin: 0.2, fcfYield: 0.03, debtToEquity: 0, fcfConversionKnown: false };
const g = total => inputGate({ isETF: false, fundamentals: f, scoreObj: { total, coverage: 1, missing: [], weights: PARAMS.scoringProfiles.stock_with_insider } });
t(!g(7.4).definitive && g(6).definitive, 'conversion cannot decide a verdict', [g(7.4), g(6)]);

(async () => {
  const none = await trackExitRule({ getEvidenceDigest: async () => ({ state: 'MISSING' }) }, 'X', '2026-01-01', 7);
  t(none.state === 'NO_FILINGS' && !none.deteriorated, 'no stored filings: nothing is recorded or flagged', none);

  const calls = [];
  const axios = { get: async url => (calls.push(['direct', url]), { data: 1 }), post: async () => ({}) };
  await wrap(axios, { enabled: () => false }).get('https://finnhub.io/api/v1/quote');
  const refused = wrap(axios, { enabled: () => true, reserve: async () => false, sleep: async () => {} });
  const error = await refused.get('https://financialmodelingprep.com/stable/quote', { params: { apikey: 'secretvalue123' } }).then(() => null, e => e.message);
  t(calls.length === 1 && /STALE/.test(error) && !/secretvalue123/.test(error), 'off calls direct; on refuses over the cap without leaking the key', [calls, error]);
  const granted = wrap(axios, { enabled: () => true, reserve: async () => true, sleep: async () => {}, fetchImpl: async url => (calls.push(['counted', url]), { ok: true, status: 200, json: async () => ({ a: 1 }) }) });
  const res = await granted.get('https://finnhub.io/api/v1/quote', { params: { symbol: 'X' } });
  t(res.data.a === 1 && /symbol=X/.test(calls[1][1]), 'on and granted: parameters are sent', calls);
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} exit-and-quota tests passed`);
  process.exit(fail ? 1 : 0);
})();
