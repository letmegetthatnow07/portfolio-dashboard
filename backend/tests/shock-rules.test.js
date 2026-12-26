'use strict';
/** Shock-window handling, history writes and AI independence, worked out by hand. */
const fs = require('fs'), path = require('path');
const S = require('../lib/shock-rules');
const H = require('../lib/history-writer');
const ec = require('../lib/earnings-context');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const near = (a, b) => Math.abs(a - b) < 1e-9;
const at = i => Date.UTC(2026, 0, 1) + i * 86400000, date = i => new Date(at(i)).toISOString().slice(0, 10);

// 61 quiet closes (returns of +1% and -1%), then a +30% day.
const bars = [{ t: at(0), c: 100 }];
for (let i = 1; i <= 60; i++) bars.push({ t: at(i), c: bars[i - 1].c * (i % 2 ? 1.01 : 0.99) });
bars.push({ t: at(61), c: bars[60].c * 1.3 });
const clipped = S.clipBars(bars, date(61));
const limit = 4 * Math.sqrt(60 * 0.0001 / 59);                       // four sample deviations
t(near(clipped[61].c / clipped[60].c - 1, limit), 'the jump is clipped to four deviations', clipped[61].c / clipped[60].c - 1);
t(S.clipBars(bars.slice(0, 30), date(29)) === null, 'too little history before the shock: nothing is clipped');

const flat = Array.from({ length: 20 }, (_, i) => ({ t: at(i), c: i === 19 ? 150 : 100 }));
t(S.medianClose(flat) === 100 && near(S.atMedianPrice({ fcfYield: 0.02 }, 150, flat).fcfYield, 0.03), 'yield 2% at 150 is 3% at the median price of 100');

const rows = [{ date: '2026-03-02', news_score: 6 }, { date: '2026-03-03', news_score: 2 }];
t(S.carriedNews(rows, '2026-03-03', 1) === 6, 'news held at the last score before the shock');
t(S.carriedNews(rows, '2026-03-03', 6) === null && S.carriedNews([], '2026-03-03', 1) === null, 'old or absent news is missing');
t(['ADD', 'SELL', 'TRIM_25', 'SPRING_CONFIRMED'].every(a => S.holdAction(a) === 'HOLD') && S.holdAction('WATCH') === 'WATCH', 'price actions wait, warnings stay');

// Removed AI fields cannot move the earnings adjustment, whatever they claim.
const event = { symbol: 'X', date: '2026-03-01', revenueSurprise: 4, epsSurprise: 3 };
const run = gemini => JSON.stringify(ec.assessEarningsContext({ surprises: null, event: { ...event, gemini }, highExpectations: false, now: Date.UTC(2026, 2, 5) }));
const extreme = { guidance_raised: true, guidance_lowered: true, management_tone: 'bearish', management_confidence: 1, green_flags: ['a'], red_flags: ['b'] };
t(run(null) === run(extreme), 'AI text fields change nothing');

(async () => {
  const calls = [];
  const sb = { from: table => ({ upsert: async (r, o) => (calls.push([table, r.length, o.ignoreDuplicates]), { error: null }) }) };
  await H.savePriceHistory(sb, 'X', Array.from({ length: 501 }, (_, i) => ({ t: at(i), c: 10, v: 1 })));
  await H.savePrediction(sb, {});
  t(JSON.stringify(calls) === '[["price_history",500,false],["price_history",1,false],["predictions",1,true]]', 'prices batch and restate, predictions never rewrite', calls);
  const bad = await H.savePrediction({ from: () => ({ upsert: async () => ({ error: { message: 'no table' } }) }) }, {});
  t(bad.state === 'FAILED' && /no table/.test(bad.reason), 'a failed write is reported', bad);
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} shock-rules tests passed`);
  process.exit(fail ? 1 : 0);
})();
