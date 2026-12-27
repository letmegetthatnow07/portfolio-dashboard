'use strict';
/** Every evaluation is followed, including removed and unpriced names; then one full run of the job on fake data. */
const O = require('../lib/analytics/outcomes');
const { run } = require('../lib/analytics/run');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const near = (a, b) => a !== null && Math.abs(a - b) < 1e-9;

t(O.entryFrom('2026-03-02T15:00:00Z') === '2026-03-02' && O.entryFrom('2026-03-02T22:00:00Z') === '2026-03-03', 'no look-ahead: after the close means next day');
const evals = O.evaluations({
  predictions: [{ id: 7, symbol: 'A', as_of: '2026-05-01T00:00:00Z', model_version: 'm', payload: { to: 'SELL' } }],
  daily: [{ symbol: 'A', date: '2026-03-02', signal: 'HOLD' }, { symbol: 'A', date: '2026-03-03', signal: 'HOLD' }, { symbol: 'A', date: '2026-05-01', signal: 'SELL' }],
  registry: [{ symbol: 'G', status: 'REMOVED', last_removed_at: '2026-03-02T12:00:00Z', first_seen_at: '2026-03-01T12:00:00Z' }],
});
t(evals.map(e => e.type).join() === 'prediction,daily,removal,listed', 'one record per change; removals and unscored names included', evals);

const e = { type: 'screen', source: 'watchlist', symbol: 'A', label: 'PASS' };
const entry = { entryDate: '2026-01-05', close: 100, bench: { SPY: 100 }, basisDate: '2026-01-05' };
const market = { bars: { A: [{ date: '2026-01-05', close: 100 }, { date: '2026-07-02', close: 60 }], SPY: [{ date: '2026-07-02', close: 110 }] },
  splits: { A: [{ date: '2026-04-01', ratio: 2 }] }, dividends: { A: [{ date: '2026-03-01', amount: 2 }] }, fetchedOn: { A: '2026-08-01' }, today: '2026-08-01', staleDays: 7 };
const o = O.outcomeFor(e, entry, 6, market);
// entry 100 becomes 50 after the split; dividend 2 becomes 1; (60 + 1) / 50 - 1 = 22%, market 10%
t(o.state === 'MATURED' && near(o.return, 0.22) && near(o.benchmarks.SPY.excess, 0.12), 'split, dividend and benchmark', o);
const gone = O.outcomeFor(e, entry, 6, { ...market, bars: { ...market.bars, A: [{ date: '2026-02-02', close: 10 }] } });
t(gone.state === 'PRICE_ENDED' && gone.return < 0, 'a name whose prices stopped is kept, not dropped', gone);
t(O.outcomeFor(e, entry, 12, market) === null && O.outcomeFor(e, entry, 6, { ...market, fetchedOn: {} }) === null, 'not yet due, or prices not yet fetched');
t(O.summary([{ ...o, type: 'screen', symbol: 'A' }], 20, 'SPY')[0].state === 'TOO_FEW_TO_JUDGE', 'small samples are labelled');

(async () => {
  const dates = [];
  for (let d = Date.parse('2025-01-02'); d <= Date.parse('2026-12-24'); d += 86400000) if (![0, 6].includes(new Date(d).getUTCDay())) dates.push(new Date(d).toISOString().slice(0, 10));
  const tables = { daily_metrics: [{ symbol: 'GONE', date: '2025-02-03', signal: 'BUY' }], analytics_snapshots: [], price_history: [], prediction_outcomes: [],
    predictions: [{ id: 1, symbol: 'HELD', as_of: '2025-03-03T00:00:00Z', model_version: 'm', payload: { to: 'HOLD' } }],
    stock_registry: [{ symbol: 'GONE', status: 'REMOVED', ever_held: true, last_removed_at: '2025-06-02T10:00:00Z', first_seen_at: '2025-02-01T10:00:00Z' }] };
  const keys = { analytics_snapshots: ['kind', 'symbol', 'as_of'], price_history: ['symbol', 'date', 'source'], prediction_outcomes: ['prediction_id', 'horizon_days'] };
  const save = overwrite => async (name, rows) => {
    for (const r of rows) {
      const i = tables[name].findIndex(x => keys[name].every(k => x[k] === r[k]));
      if (i < 0) tables[name].push(r); else if (overwrite) tables[name][i] = r;
    }
    return { state: 'OK' };
  };
  const store = { query: async (name, { eq = {} } = {}) => ({ state: 'OK', data: (tables[name] || []).filter(r => Object.entries(eq).every(([k, v]) => r[k] === v)) }), upsert: save(true), insert: save(false) };
  const redis = { get: async k => (k === 'portfolio' ? JSON.stringify({ stocks: [{ symbol: 'HELD', quantity: 2 }] }) : null) };
  const data = { bars: async () => dates.map((date, i) => ({ date, close: 100 + i / 10, volume: 1 })), splits: async () => [], dividends: async () => [], fred: async () => dates.map(date => ({ date, close: 4 })) };
  const at = day => Date.parse(`${day}T23:00:00Z`);
  const first = await run({ store, redis, data, now: at('2026-12-23'), log: () => {} });
  t(!first.problems.length && first.perf.historyState === 'HISTORY_INCOMPLETE' && first.perf.from === '2026-12-23', 'opening record starts the history', first.perf);
  t(first.lines.some(l => l.symbol === 'GONE' && l.status === 'REMOVED' && l.sinceRemoval && l.sinceFirst), 'removed name still tracked', first.lines);
  t(tables.prediction_outcomes.length === 2, '6 and 12 months matured for the prediction', tables.prediction_outcomes.length);
  const count = tables.analytics_snapshots.length;
  const again = await run({ store, redis, data, now: at('2026-12-23'), log: () => {} });
  t(tables.analytics_snapshots.length === count && tables.prediction_outcomes.length === 2 && again.used === 0, 'a rerun adds nothing and asks for nothing');
  const next = await run({ store, redis, data, now: at('2026-12-24'), log: () => {} });
  t(next.perf.state === 'OK' && next.perf.usd.twr > 0 && next.perf.usd.xirr === null && next.risk.state === 'OK', 'performance from the next session; no XIRR on a short span', next.perf);
  const before = tables.analytics_snapshots.length;
  await run({ store, redis, data, now: at('2026-12-24'), dryRun: true, log: () => {} });
  t(tables.analytics_snapshots.length === before, 'a trial saves nothing');
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} outcome tests passed`);
  process.exit(fail ? 1 : 0);
})().catch(err => { console.error('CRASH', err); process.exit(1); });
