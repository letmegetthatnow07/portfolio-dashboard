'use strict';
/** Writes price bars, shock events and predictions. Returns { state, reason } and never throws. */
const BATCH = 500;

async function upsert(sb, table, rows, onConflict, ignoreDuplicates) {
  try {
    for (let i = 0; i < rows.length; i += BATCH) {
      const { error } = await sb.from(table).upsert(rows.slice(i, i + BATCH), { onConflict, ignoreDuplicates });
      if (error) return { state: 'FAILED', reason: `${table}: ${error.message}` };
    }
    return { state: 'OK', reason: null };
  } catch (e) { return { state: 'FAILED', reason: `${table}: ${e.message}` }; }
}

// Bars are split-adjusted by the provider, so a later split restates old rows: they are overwritten, not kept beside.
const savePriceHistory = (sb, symbol, bars) => upsert(sb, 'price_history',
  (bars || []).filter(b => b.c > 0).map(b => ({ symbol, date: new Date(b.t).toISOString().slice(0, 10), close: b.c, volume: b.v ?? null, adjustment: 'split', source: 'polygon' })),
  'symbol,date,source', false);

// Predictions and shock events are history: a rerun never rewrites them.
const savePrediction = (sb, row) => upsert(sb, 'predictions', [row], 'symbol,as_of,model_version', true);

const saveShock = (sb, symbol, shock, paramsVersion) => upsert(sb, 'shock_events',
  [{ symbol, type: shock.type, shock_date: shock.shockDate, start_date: shock.startDate, catalyst: shock.catalyst, triggers: shock.triggers, params_version: paramsVersion }],
  'symbol,type,shock_date', true);

module.exports = { savePriceHistory, savePrediction, saveShock };
