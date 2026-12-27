'use strict';
/**
 * Turns recorded transactions into positions and money flows, on TODAY's share basis (provider splits applied), so they
 * match split-adjusted prices. Anything that cannot be worked out is listed in `problems`; nothing is guessed.
 * Flow sign here: positive = money put into the holdings, negative = money paid back to you. Cash balances are not tracked.
 */
const { daysBetween } = require('./stats');
const { splitFactor, addMonths } = require('./series');

const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** A row that another row corrects no longer counts. */
function effective(rows) {
  const replaced = new Set(rows.map(r => r.corrects_id).filter(v => v !== null && v !== undefined).map(String));
  return rows.filter(r => !replaced.has(String(r.id)));
}

/**
 * opening: { date, positions: [{symbol, quantity, price}] } as of `date`'s close.
 * splits / dividends: { SYMBOL: [{date, ratio}] } and { SYMBOL: [{date, amount}] } (amount per share as declared).
 */
function build({ opening, transactions = [], splits = {}, dividends = {}, upTo, matchDays }) {
  const problems = [], flows = [], lots = new Map(), steps = [];
  const held = new Map();
  for (const p of opening.positions) {
    const f = splitFactor(splits[p.symbol], opening.date);
    held.set(p.symbol, p.quantity * f);
    lots.set(p.symbol, [{ date: null, quantity: p.quantity * f, lotId: null }]);     // bought on an unknown date
  }
  steps.push({ date: opening.date, held: new Map(held) });

  const rows = effective(transactions).filter(r => r.trade_date > opening.date && r.trade_date <= upTo)
    .sort((a, b) => (a.trade_date === b.trade_date ? Number(a.id) - Number(b.id) : a.trade_date < b.trade_date ? -1 : 1));
  const recorded = rows.filter(r => r.type === 'DIVIDEND').map(r => ({ symbol: r.symbol, date: r.trade_date, used: false }));

  // Provider dividends for names with no recorded dividend nearby, merged into the same timeline
  const events = rows.map(r => ({ date: r.trade_date, order: 1, row: r }));
  for (const [symbol, list] of Object.entries(dividends)) {
    for (const d of list) {
      if (d.date <= opening.date || d.date > upTo) continue;
      const match = recorded.find(x => !x.used && x.symbol === symbol && daysBetween(d.date, x.date) >= 0 && daysBetween(d.date, x.date) <= matchDays);
      if (match) { match.used = true; continue; }
      events.push({ date: d.date, order: 0, dividend: { symbol, perShare: d.amount / splitFactor(splits[symbol], d.date) } });
    }
  }
  events.sort((a, b) => (a.date === b.date ? a.order - b.order : a.date < b.date ? -1 : 1));

  for (const e of events) {
    if (e.dividend) {
      const amount = (held.get(e.dividend.symbol) || 0) * e.dividend.perShare;
      if (amount > 0) flows.push({ date: e.date, amount: -amount, symbol: e.dividend.symbol, type: 'DIVIDEND' });
      continue;
    }
    const r = e.row, type = r.type, symbol = r.symbol;
    const bad = why => problems.push({ id: r.id, type, date: r.trade_date, reason: why });
    if (type === 'SPLIT' || type === 'DEPOSIT' || type === 'WITHDRAWAL') continue;    // splits come from the provider; cash is not tracked
    if (type === 'MERGER' || type === 'SPIN_OFF') { bad('mergers and spin-offs are not worked out yet'); continue; }
    if (r.currency !== 'USD') { bad('only US-dollar entries can be used'); continue; }
    const fees = num(r.fees) ?? 0;                                                   // an empty fee box means no fee
    if (type === 'DIVIDEND' || type === 'WITHHOLDING' || type === 'FEE') {
      const amount = num(r.amount) ?? (type === 'FEE' ? num(r.fees) : null);
      if (amount === null) { bad('amount missing'); continue; }
      flows.push({ date: e.date, amount: type === 'DIVIDEND' ? -Math.abs(amount) : Math.abs(amount), symbol, type });
      continue;
    }
    const q = num(r.quantity), price = num(r.price);
    if (q === null || q === 0 || price === null || !(price >= 0)) { bad('quantity or price missing'); continue; }
    const f = splitFactor(splits[symbol], r.trade_date);
    const quantity = (type === 'TRANSFER' ? q : Math.abs(q)) * f * (type === 'SELL' ? -1 : 1);
    const value = (quantity * price) / f;
    const next = (held.get(symbol) || 0) + quantity;
    if (next < -1e-9) { bad('more shares leave than were held'); continue; }
    held.set(symbol, next);
    flows.push({ date: e.date, amount: value + fees, symbol, type });
    const own = lots.get(symbol) || [];
    if (quantity > 0) own.push({ date: type === 'BUY' ? r.trade_date : null, quantity, lotId: r.lot_id || null });
    else {                                                                           // named lot first, then oldest first
      let left = -quantity;
      const order = [...own].sort((a, b) => Number(!!r.lot_id && b.lotId === r.lot_id) - Number(!!r.lot_id && a.lotId === r.lot_id));
      for (const lot of order) { const take = Math.min(lot.quantity, left); lot.quantity -= take; left -= take; if (left <= 0) break; }
    }
    lots.set(symbol, own.filter(l => l.quantity > 1e-9));
    steps.push({ date: e.date, held: new Map(held) });
  }
  return { held, lots, flows, steps, problems };
}

/** Do the ledger's share counts equal what the dashboard says is held? */
function reconcile(held, live, tolerance) {
  const symbols = new Set([...held.keys(), ...live.keys()]);
  return [...symbols].filter(s => Math.abs((held.get(s) || 0) - (live.get(s) || 0)) > tolerance);
}

const heldOn = (steps, date) => { let h = steps[0].held; for (const s of steps) { if (s.date <= date) h = s.held; else break; } return h; };

/** Days until each lot has been held longer than `months`. Unknown purchase date stays unknown. */
function taxTiming(lots, today, months) {
  const out = [];
  for (const [symbol, list] of lots) {
    for (const lot of list) {
      if (!lot.date) { out.push({ symbol, boughtOn: null, state: 'UNKNOWN_DATE', longTermOn: null, daysLeft: null }); continue; }
      const longTermOn = new Date(Date.parse(addMonths(lot.date, months)) + 86400000).toISOString().slice(0, 10);   // MORE than the period
      const left = daysBetween(today, longTermOn);
      out.push({ symbol, boughtOn: lot.date, state: left <= 0 ? 'LONG_TERM' : 'SHORT_TERM', longTermOn, daysLeft: Math.max(0, left) });
    }
  }
  return out;
}

module.exports = { effective, build, reconcile, heldOn, taxTiming };
