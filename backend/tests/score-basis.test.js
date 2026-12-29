'use strict';
/** Changing inputs must not look like a changing business; coverage and share change, by hand. */
const { basisId, nextBasis, sameBasis } = require('../lib/score-basis');
const { inputCoverage } = require('../lib/layer1-gate');
const { figures, sharesNetOfSplits } = require('../lib/sec-figures');
const { withSecCash } = require('../lib/range-score');
const quant = require('../lib/quant-engine');
const { PARAMS } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

t(basisId(false, { state: 'OK' }) === 'provider' && basisId(true, { state: 'MISSING' }) === 'provider' && basisId(true, { state: 'OK' }) === 'filed-cash-flow', 'basis names');
t(nextBasis(undefined, 'provider', 'd9').since === null, 'nothing changes while the switch is off');
const changed = nextBasis({ id: 'provider', since: null }, 'filed-cash-flow', '2026-02-01');
t(changed.since === '2026-02-01' && nextBasis(changed, 'filed-cash-flow', '2026-03-01').since === '2026-02-01', 'the change date is kept');
const old = Array.from({ length: 30 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, fund_score: 7 }));
const rows = [...old, ...Array.from({ length: 7 }, (_, i) => ({ date: `2026-02-0${i + 1}`, fund_score: 3 }))];
t(quant._w1Trigger(rows.slice(0, 33).slice(-PARAMS.cascade.w1Days)), 'three days after the change, without the reset, it looks like decline');
const kept = sameBasis(rows, changed);
t(kept.length === 7 && !quant._w1Trigger(kept) && quant.evaluateFractalDecay(kept.slice(0, 3), 'HOLD') === 'INSUFFICIENT_DATA', 'with it, no decline; under a week there is no verdict', kept);

// fund weight 0.6, cash-flow share 0.3: 1.00 - 0.18
const f = { has: { roic: true, rev3y: true }, fcfMarginKnown: false, fcfMargin: 0, fcfYield: null, debtToEquity: 0 };
const s = { coverage: 1, weights: PARAMS.scoringProfiles.stock_with_insider };
t(inputCoverage(false, f, s) === 0.82, 'missing cash flow is 82%, not 100%', inputCoverage(false, f, s));

const share = (period_end, value) => ({ concept: 'EntityCommonStockSharesOutstanding', period_end, value, unit: 'shares', state: 'OK', public_at: `${period_end}T00:00:00Z` });
const change = (a, b, splits) => sharesNetOfSplits(figures([share('2025-04-20', a), share('2026-04-18', b)], '2026-05-01').shares, splits);
t(change(100, 108, []) === 8, '100 to 108 shares is 8%');
t(change(100, 130, [{ split_from: 4, split_to: 5 }]) === 4, 'a 5-for-4 split leaves 4% real dilution', change(100, 130, [{ split_from: 4, split_to: 5 }]));
t(change(100, 1000, [{ split_from: 1, split_to: 10 }]) === 0, 'a ten-for-one split is not dilution');
t(change(100, 125, null) === null, 'splits that cannot be checked leave the change unknown');
t(change(100, 1000, []) === null, 'an unexplained tenfold jump is not trusted');
t(figures([share('2026-04-18', 100)], '2026-05-01').shares === null, 'one count is not a change');

t(withSecCash({ has: { opMarginValue: 0.3 }, marketCapM: 100, fcfConversionKnown: false }, { state: 'OK', fcf: 2e6, revenue: 1e7 }).fcfConversionKnown === true, 'filed cash flow makes conversion known');
console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} score-basis tests passed`);
process.exit(fail ? 1 : 0);
