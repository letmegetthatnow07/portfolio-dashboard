'use strict';
const v = require('../lib/verdict-range');
const { PARAMS } = require('../lib/shared/params');
const { scoreBand } = require('../lib/shared/score-band');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const W = PARAMS.scoringProfiles.stock_with_insider;
const all = (s, o = {}) => v.weighted(Object.entries(W).map(([key, weight]) => ({ key, weight, value: key in o ? o[key] : s })));

let p = all(8, { rating: null }), r = v.bandVerdict(p);
t(p.lo === 7.2 && p.hi === 8.2, '8s without rating: 7.2 to 8.2', p);
t(r.state === 'RANGE_SPANS_BANDS' && r.verdict === null && r.atLeast === 'HOLD', 'no Buy, but not below Hold', r);
r = v.bandVerdict(all(4, { rating: null }));
t(r.range[0] === 3.6 && r.range[1] === 4.6 && r.verdict === null, '4s: Reduce or Hold undecided', r);
r = v.bandVerdict(all(9, { rating: null }));
t(r.range[0] === 8.1 && r.range[1] === 9.1 && r.verdict === null && r.atLeast === 'BUY', '9s: at least Buy', r);
p = all(8);
t(p.lo === 8 && p.hi === 8 && v.bandVerdict(p).verdict === scoreBand(8), 'complete data equals today', p);
p = all(8, { rating: 0 });
t(p.lo === 7.2 && p.hi === 7.2 && p.missing.length === 0, 'a real zero is data', p);
r = v.bandVerdict(all(8, { rating: null, insider: null }));
t(r.state === 'INSUFFICIENT_COVERAGE' && r.coverage === 0.75, 'below the coverage gate', r);

// nested: one missing input inside the fund score reaches the final score
const fund = v.weighted([{ key: 'roic', weight: 0.4, value: null }, { key: 'fcf', weight: 0.3, value: 8 }, { key: 'debt', weight: 0.2, value: 8 }, { key: 'growth', weight: 0.1, value: 8 }]);
t(fund.lo === 4.8 && fund.hi === 8.8 && fund.coverage === 0.6, 'fund range without ROIC', fund);
p = v.weighted(Object.entries(W).map(([key, weight]) => (key === 'fund' ? { key, weight, part: fund } : { key, weight, value: 8 })));
t(p.coverage === 0.76 && p.missing.includes('roic'), 'ROIC gap is visible in the final score', p);

// fixed weights: only true non-applicability removes a weight
p = v.weighted([{ key: 'a', weight: 0.5, value: 6 }, { key: 'b', weight: 0.5, notApplicable: true }]);
t(p.lo === 6 && p.coverage === 1, 'not applicable leaves the denominator', p);

t(v.either(v.observed(3), v.observed(7)).hi === 7, 'undecided branch keeps both');
t(v.capAt(all(9), 6).hi === 6, 'cap');
p = v.shiftBy(v.observed(8), -1.8, 0.7);
t(p.lo === 6.2 && p.hi === 8.7, 'unknown valuation adjustment widens both ways', p);

// every threshold in every regime: just below, exactly at, just above
for (const regime of ['NORMAL', 'STRESSED', 'BEAR']) {
  const b = PARAMS.scoreBands;
  for (const x of [b.reduce, b.hold, b.buy[regime] ?? b.buy.default, b.strongBuy[regime] ?? b.strongBuy.default])
    for (const s of [x - 0.001, x, x + 0.001]) t(v.bandVerdict(v.observed(s), regime).verdict === scoreBand(s, regime), `${regime} at ${s}`);
}

// property: whatever the missing value turns out to be, a definitive verdict never changes
let bad = 0, seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
for (let i = 0; i < 5000; i++) {
  const vals = Object.fromEntries(Object.keys(W).map(k => [k, Math.round(rnd() * 1000) / 100]));
  const gap = Object.keys(W)[1 + Math.floor(rnd() * 4)];
  const got = v.bandVerdict(all(0, { ...vals, [gap]: null }));
  if (got.verdict && got.verdict !== v.bandVerdict(all(0, vals)).verdict) bad++;
}
t(bad === 0, 'no definitive verdict is overturned by the missing data', bad);
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} verdict-range tests passed`);
process.exit(fail ? 1 : 0);
