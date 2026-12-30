'use strict';
/** What one part writes and another reads. A change on either side must break here. */
const fs = require('fs'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { savePriceHistory, savePrediction, saveShock } = require('../lib/history-writer');
const outcomes = require('../lib/analytics/outcomes');
const { requiredMissing } = require('../lib/layer1-gate');
const researchTables = require('../lib/research/config.json').tables;
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const daily = read('scripts/daily-update.js');

(async () => {
  const tables = [], rows = [];
  const sb = { from: table => ({ upsert: async (r, o) => (tables.push(table), rows.push([r[0], o.onConflict]), { error: null }) }) };
  await savePriceHistory(sb, 'X', [{ t: Date.UTC(2026, 0, 2), c: 10, v: 5 }]);
  await savePrediction(sb, {});
  await saveShock(sb, 'X', { triggers: [] }, 'v');
  t(tables.every(x => !researchTables.includes(x)), 'these writes go to Supabase: none of the tables has moved to Neon', tables);
  const [bar, key] = rows[0];
  const analytics = read('lib/analytics/run.js');
  t(bar.source === 'polygon' && bar.adjustment === 'split' && /adjustment: 'split', source: 'polygon'/.test(analytics) && analytics.includes(`'${key}'`), 'daily engine and analytics write the same price key and basis', bar);
  t(!('open' in bar) && !('high' in bar), 'daily engine never blanks the open, high and low that analytics stored');
})().then(() => {
  const out = outcomes.evaluations({ predictions: [{ id: 1, symbol: 'X', as_of: '2026-05-01T00:00:00Z', model_version: 'm', payload: { to: 'SELL' } }] });
  t(out[0].label === 'SELL' && /payload: \{ commit: [^,]+, from: [^,]+, to: action/.test(daily), 'outcomes read the verdict from payload.to');
  t(/model_version: modelVersion\(\)/.test(daily), 'the model name does not change with every commit');

  // The screener reads these holding fields.
  const screen = read('lib/multibagger.js') + read('scripts/multibagger-screen.js');
  for (const field of ['score_gate', 'dilution_flag', 'earnings_quality_flag', 'shock', 'quality_signal', 'score_fund']) {
    t(new RegExp(`\\b${field}:`).test(daily) && new RegExp(`\\.${field}\\b`).test(screen), `${field}: written daily and read by the screener`);
  }
  const gap = new RegExp(/FUND_GAP\s*=\s*\/(.*)\/([a-z]*)/.exec(read('lib/multibagger.js')).slice(1, 3)[0], 'i');
  const names = requiredMissing({ has: {}, fcfMarginKnown: false }).map(n => `missing ${n}`);
  t(names.every(n => gap.test(n)), 'the screener recognises every fundamentals gap the daily engine names', names.filter(n => !gap.test(n)));
  t(!/detectShock/.test(screen), 'only the daily engine detects shocks; the screener reads the result');

  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} handoffs tests passed`);
  process.exit(fail ? 1 : 0);
});
