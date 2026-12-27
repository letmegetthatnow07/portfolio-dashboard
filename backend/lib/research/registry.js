'use strict';
/**
 * Stock memory: every name ever on the screener or in the portfolio, and the cleanup of bulky data for
 * names that were removed. Redis stays the live list; this is the permanent record of it.
 */
const config = require('./config.json');
const DAY = 86400000;
const upper = list => new Set(list.filter(Boolean).map(s => String(s).toUpperCase()));

/**
 * Pure. rows = stored registry; held / watched = live symbols; past = symbols the history shows were held.
 * Returns the rows to save, cleanup jobs to queue and symbols whose jobs must be cancelled.
 */
function plan({ rows, held, watched, past, now }) {
  const H = upper(held), W = upper(watched), P = upper(past), current = new Set([...H, ...W]);
  const at = new Date(now).toISOString(), due = new Date(now + config.graceDays * DAY).toISOString();
  const stored = new Map(rows.map(r => [r.symbol, r]));
  const gone = rows.filter(r => r.status === 'ACTIVE' && !current.has(r.symbol));
  const active = rows.filter(r => r.status === 'ACTIVE').length;
  // A list that suddenly empties is far more likely a fault than a decision.
  const heldBack = gone.length > 0 && (!current.size || (gone.length >= config.massRemovalFloor && gone.length > active * config.massRemovalShare));

  const save = [], jobs = [], cancel = [];
  for (const symbol of new Set([...stored.keys(), ...current, ...P])) {
    const old = stored.get(symbol);
    const row = {
      symbol, cik: old?.cik ?? null, status: old?.status ?? (current.has(symbol) ? 'ACTIVE' : 'REMOVED'),
      ever_held: !!old?.ever_held || H.has(symbol) || P.has(symbol),
      first_seen_at: old?.first_seen_at ?? at, last_added_at: old?.last_added_at ?? (current.has(symbol) ? at : null),
      last_removed_at: old?.last_removed_at ?? null, times_added: old?.times_added ?? (current.has(symbol) ? 1 : 0),
    };
    if (old?.status === 'REMOVED' && current.has(symbol)) {
      Object.assign(row, { status: 'ACTIVE', last_added_at: at, times_added: row.times_added + 1 });
      cancel.push(symbol);
    } else if (old?.status === 'ACTIVE' && !current.has(symbol) && !heldBack) {
      Object.assign(row, { status: 'REMOVED', last_removed_at: at });
      if (!row.ever_held) jobs.push({ symbol, due_at: due, status: 'PENDING' });
    }
    save.push(row);
  }
  return { save, jobs, cancel, heldBack };
}

/** Pure. What to do with one due job, rechecked at the moment of deletion. */
function decide(row, { held, watched, past }) {
  const symbol = row?.symbol;
  if (!row || row.status !== 'REMOVED' || upper(watched).has(symbol)) return 'CANCELLED';
  if (row.ever_held || upper(held).has(symbol) || upper(past).has(symbol)) return 'PROTECTED';
  return 'DELETE';
}

module.exports = { plan, decide };
