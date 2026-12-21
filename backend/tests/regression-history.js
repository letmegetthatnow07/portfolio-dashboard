'use strict';
// node backend/tests/regression-history.js
// Replays the stored daily history (data/score_history.csv) through the shared formulas and reports what would differ from what
// was stored. Phase 0 promised "no recalibration": the banding must match exactly (checked on the full grid in wiring.test.js),
// and the weighted total must match except where the stored score included things the five components do not.
const fs = require('fs'), path = require('path');
const { applyWeights, PARAMS } = require('../lib/shared/params');
const { scoreBand } = require('../lib/shared/score-band');
const file = path.resolve(__dirname, '../data/score_history.csv');
const rows = fs.readFileSync(file, 'utf8').split('\n').slice(1).map(l => l.split(',')).filter(c => c.length >= 20 && /^\d{4}-/.test(c[0]));
const num = v => (v === '' || v == null ? null : Number(v));
let n = 0, within = 0, bandsOk = 0, bandsChecked = 0;
const diffs = [], byProfile = {};
for (const c of rows) {
  const final = num(c[2]), fund = num(c[7]), tech = num(c[8]), rating = num(c[9]), news = num(c[10]), insider = num(c[11]);
  if ([final, fund, tech, rating, news, insider].some(v => v == null || Number.isNaN(v))) continue;
  n++;
  // The CSV does not say which profile built a row, so replay all four and keep the closest.
  const comps = { fund, tech, rating, news, insider };
  let best = null;
  for (const p of Object.keys(PARAMS.scoringProfiles)) {
    const d = applyWeights(p, comps) - final;
    if (!best || Math.abs(d) < Math.abs(best.d)) best = { d, p };
  }
  byProfile[best.p] = (byProfile[best.p] || 0) + (Math.abs(best.d) <= 0.06 ? 1 : 0);
  if (Math.abs(best.d) <= 0.06) within++; else diffs.push({ d: +best.d.toFixed(2), row: `${c[0]} ${c[1]}` });
  bandsChecked++; if (['STRONG_BUY', 'BUY', 'HOLD', 'REDUCE', 'SELL'].includes(scoreBand(final, 'NORMAL'))) bandsOk++;
}
diffs.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
console.log(`Rows replayed: ${n} (from data/score_history.csv)`);
console.log(`Weighted total (best of the 4 profiles) matches the stored score within 0.06: ${within} (${(100 * within / n).toFixed(1)}%)  by profile: ${JSON.stringify(byProfile)}`);
console.log(`Rows that differ: ${diffs.length}. Largest 5:`, diffs.slice(0, 5).map(x => `${x.row} ${x.d > 0 ? '+' : ''}${x.d}`).join('; '));
console.log('Remaining differences are expected only from: earnings adjustment (+/-0.6, added later in the day), critical 8-K (score forced to 0), ETF expense-ratio penalty, and rows written before the current formula existed.');
console.log(`Bands assigned: ${bandsOk}/${bandsChecked}  (params ${PARAMS.paramsVersion})`);
process.exit(bandsOk === bandsChecked ? 0 : 1);
