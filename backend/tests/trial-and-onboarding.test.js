'use strict';
/** Trial weights, strict cash-flow flags, share-tag conflicts, audit counts and new-ticker handling. */
const fs = require('fs'), path = require('path');
const { rangeCheck, fundPart } = require('../lib/range-score');
const { figures } = require('../lib/sec-figures');
const { inputGate } = require('../lib/layer1-gate');
const { auditRecord, auditSummary } = require('../lib/data-audit');
const { universe } = require('../scripts/switch-checks');
const { latestAnnual, yearFrom, reportedTtm, quarterSum } = require('../scripts/cashflow-check');
const { PARAMS } = require('../lib/shared/params');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const P = PARAMS.layer1, W = PARAMS.scoringProfiles;

// Trial weights follow the live profile. With insider unknown, only the with-insider weights carry it.
const base = { fundamentals: { has: { roic: true }, fcfMarginKnown: true, fcfMargin: 0.2, debtToEquity: 0 }, scoringParams: P, hasNews: true };
const run = (weights, extra = {}) => rangeCheck({ ...base, ...extra, scoreObj: { total: 6, fund: 6, tech: 5, rating: 6, news: 5, insider: 5, weights } });
t(!run(W.stock_no_insider).missing.includes('insider'), 'no-insider profile: insider is not a gap', run(W.stock_no_insider).missing);
t(run(W.stock_with_insider).missing.includes('insider'), 'with-insider profile: unknown insider is a gap');
t(run(W.stock_no_insider, { form4: { state: 'OK' }, form4Score: 7 }).coverage === run(W.stock_with_insider, { form4: { state: 'OK' }, form4Score: 7 }).coverage, 'filed insider data means the with-insider weights');

for (const [name, o] of [['undefined', {}], ['null', { fcfMarginKnown: null }], ['false', { fcfMarginKnown: false }], ['NaN margin', { fcfMarginKnown: true, fcfMargin: NaN }], ['text margin', { fcfMarginKnown: true, fcfMargin: '0.2' }]]) {
  t(fundPart({ has: {}, fcfMargin: 0.2, ...o }, {}, P).missing.includes('fcf_margin'), `cash flow ${name} is missing`);
}

const DEI = 'EntityCommonStockSharesOutstanding', GAAP = 'CommonStockSharesOutstanding';
const share = (concept, period_end, value) => ({ concept, period_end, value, unit: 'shares', state: 'OK', public_at: `${period_end}T00:00:00Z` });
t(figures([share(DEI, '2026-03-31', 100e6), share(GAAP, '2026-03-31', 180e6)], '2026-05-01').shareCount === null, 'same date, different counts: unknown');
t(figures([share(DEI, '2026-03-31', 100e6), share(GAAP, '2026-03-31', 100.5e6)], '2026-05-01').shareCount.value === 100e6, 'same date within 1% is accepted');

// Trailing-year status.
const q = (n, end, o = {}) => ({ concept: `q:${n}`, period_end: end, value: 10, unit: 'USD', state: 'OK', public_at: `${end}T00:00:00Z`, ...o });
const ends = ['2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'];
const year = ['ocf', 'capex', 'revenue'].flatMap(n => ends.map(e => q(n, e)));
const code = (rows, asOf = '2026-05-01') => figures(rows, asOf).ttm.code;
t(code(year) === 'OK' && code([]) === 'NO_QUARTERS' && code(year, '2027-06-01') === 'STALE', 'ok, none, stale');
t(code(year.slice(1)) === 'MISSING_QUARTERS' && code(year.filter(r => !(r.concept === 'q:capex' && r.period_end === ends[1]))) === 'MISSING_CAPEX_OR_REVENUE', 'gaps');
t(code([...year, q('capex', ends[1], { state: 'DISPUTED', public_at: '2026-04-01T00:00:00Z' })]) === 'DISPUTED', 'disputed');
t(code(year.map(r => ({ ...r, unit: 'EUR' }))) === 'NOT_USD', 'currency');

// New names: whatever is missing is reported and no verdict is definitive.
const good = { has: { roic: true, rev3y: true }, fcfMarginKnown: true, fcfMargin: 0.2, fcfYield: 0.03, debtToEquity: 0.2 };
const scoreObj = { total: 6, coverage: 1, missing: [], weights: W.stock_with_insider };
const verdict = (fundamentals, o = {}) => inputGate({ isETF: false, fundamentals, scoreObj: { ...scoreObj, ...o } });
t(verdict(good).definitive, 'ordinary US company with everything');
for (const [name, f] of [['ADR without filed cash flow', { ...good, fcfMarginKnown: false, fcfYield: null }], ['recent listing without 3-year growth', { ...good, has: { roic: true, rev3y: false } }], ['unavailable provider', null], ['no SEC number', { ...good, fcfMarginKnown: false, fcfYield: null }]]) {
  t(!verdict(f).definitive, `${name}: not definitive`, verdict(f));
}
t(figures([share(DEI, '2026-03-31', 100e6)], '2026-05-01').sharesReason === 'missing', 'multi-class or one filing: no share change, with a reason');
t(code(year.map(r => ({ ...r, unit: 'TWD' }))) === 'NOT_USD', 'foreign filer');
const etf = auditRecord({ isETF: true, technicals: { sma200: 1, rsi: 50 }, ratings: null, gate: { definitive: true } });
t(etf['Filed cash flow (trailing year)'] === 'not applicable' && etf['Analyst ratings'] === 'missing', 'ETF', etf);
const text = auditSummary([etf, etf], 0);
t(/not applicable: 2/.test(text) && /quarantine \| 0/.test(text), 'audit prints counts', text);

(async () => {
const empty = await require('../lib/sec-figures').readSecFigures({ query: async () => ({ state: 'MISSING', data: [] }) }, 'X', '2026-05-01');
t(empty.sharesReason === 'missing' && empty.shares === null && empty.shareCount === null && empty.ttm.code === 'NO_QUARTERS', 'a name with no filed rows says missing', empty);
// full year 100, this half 70, last half 40: trailing year 130
const f = (start, end, val) => ({ start, end, val, filed: end });
const reported = reportedTtm({ facts: { 'us-gaap': { X: { units: { USD: [f('2025-01-01', '2025-12-31', 100), f('2026-01-01', '2026-06-30', 70), f('2025-01-01', '2025-06-30', 40)] } } } } }, ['us-gaap:X']);
t(reported.value === 130 && reported.end === '2026-06-30', 'trailing year from reported periods', reported);
const switched = reportedTtm({ facts: { 'us-gaap': { Old: { units: { USD: [f('2025-01-01', '2025-12-31', 100), f('2025-01-01', '2025-06-30', 40)] } }, New: { units: { USD: [f('2026-01-01', '2026-06-30', 70)] } } } } }, ['us-gaap:New', 'us-gaap:Old']);
t(switched.value === 130, 'a change of tag between filings still gives the trailing year', switched);
const four = ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30'].map(e => q('ocf', e));
t(quarterSum(four, 'ocf', '2026-06-30') === 40 && quarterSum(four.slice(1), 'ocf', '2026-06-30') === null, 'four quarters or nothing');
const u = universe({ stocks: [{ symbol: 'A' }, { symbol: 'B' }] }, { entries: [{ symbol: 'B' }, { symbol: 'C' }] }, { watchlist: { C: 1, D: 1 } });
t(u.all.length === 4 && u.counts['In both'] === 1 && u.counts['Only in screener results'] === 1, 'universe is deduplicated and counted by source', u);

const facts = { facts: { 'us-gaap': { NetCashProvidedByUsedInOperatingActivities: { units: { USD: [{ form: '10-K', start: '2025-01-01', end: '2025-12-31', accn: 'a', filed: '2026-02-01' }, { form: '10-Q', start: '2026-01-01', end: '2026-03-31', accn: 'b', filed: '2026-05-01' }] } } } } };
t(latestAnnual(facts).accession === 'a', 'the annual filing is picked');
const fy = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31'].flatMap(e => [q('ocf', e), q('capex', e, { value: 2 })]);
t(yearFrom(fy, '2025-12-31').ocf === 40 && yearFrom(fy, '2025-12-31').capex === 8 && yearFrom(fy.slice(2), '2025-12-31').ocf === null, 'four quarters make the year, three do not');
console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} trial-and-onboarding tests passed`);
process.exit(fail ? 1 : 0);
})();
