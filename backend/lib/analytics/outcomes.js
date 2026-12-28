'use strict';
/**
 * What happened after every evaluation of every name, whether it is still listed or not.
 * Evaluations: a prediction, a change of screener verdict, or (before predictions began) a change of daily signal.
 * The entry price is the first close that could have been acted on; it is recorded once and only adjusted for later splits.
 */
const S = require('./stats');
const { addDays, addMonths, barOnOrBefore, barOnOrAfter, splitFactor } = require('./series');
const { sessionDate, nyMinutes } = require('../market-calendar');

/** A check made before the New York close can use that day's close; one made after it must use the next. */
const entryFrom = iso => (nyMinutes(Date.parse(iso)) < 16 * 60 ? sessionDate(Date.parse(iso)) : addDays(sessionDate(Date.parse(iso)), 1));

function changes(rows, keyOf, labelOf, timeOf) {
  const last = new Map(), out = [];
  for (const r of [...rows].sort((a, b) => String(timeOf(a)).localeCompare(String(timeOf(b))))) {
    const k = keyOf(r), label = labelOf(r);
    if (label && last.get(k) !== label) out.push(r);
    last.set(k, label);
  }
  return out;
}

function evaluations({ predictions = [], screens = [], daily = [], registry = [] }) {
  const out = predictions.map(p => ({ type: 'prediction', source: p.model_version, symbol: p.symbol, asOf: new Date(p.as_of).toISOString(),
    from: new Date(p.as_of).toISOString().slice(0, 10), label: p.payload?.to ?? null, predictionId: p.id }));
  const screenLabel = r => [r.verdict, r.status, r.action].filter(Boolean).join(' / ');
  for (const r of changes(screens, r => `${r.symbol}|${r.source}`, screenLabel, r => r.checked_at)) {
    const asOf = new Date(r.checked_at).toISOString();
    out.push({ type: 'screen', source: r.source, symbol: r.symbol, asOf, from: entryFrom(asOf), label: screenLabel(r), predictionId: null });
  }
  const firstPrediction = new Map();
  for (const p of out.filter(e => e.type === 'prediction')) if (!firstPrediction.has(p.symbol) || p.from < firstPrediction.get(p.symbol)) firstPrediction.set(p.symbol, p.from);
  for (const r of changes(daily, r => r.symbol, r => r.signal, r => r.date)) {
    if (firstPrediction.has(r.symbol) && r.date >= firstPrediction.get(r.symbol)) continue;   // never count one change twice
    out.push({ type: 'daily', source: 'daily', symbol: r.symbol, asOf: new Date(`${r.date}T00:00:00Z`).toISOString(), from: r.date, label: r.signal, predictionId: null });
  }
  // a removal is a decision too; a name that was listed but never scored is still followed from the day it was first seen
  const scored = new Set(out.map(e => e.symbol));
  const event = (type, symbol, at, label) => { const asOf = new Date(at).toISOString(); out.push({ type, source: 'registry', symbol, asOf, from: entryFrom(asOf), label, predictionId: null }); };
  for (const r of registry) {
    if (r.status === 'REMOVED' && r.last_removed_at) event('removal', r.symbol, r.last_removed_at, 'REMOVED');
    if (!scored.has(r.symbol) && r.first_seen_at) event('listed', r.symbol, r.first_seen_at, 'FIRST_SEEN');
  }
  return out;
}

const entryKind = e => `evaluation_entry:${e.type}:${e.source}`;
const entryKey = e => `${entryKind(e)}|${e.symbol}|${new Date(e.asOf).toISOString()}`;

/** null until both the share and the calendar benchmark have a close to record. */
function entryFor(e, bars, benchmarkBars, basisDate, staleDays) {
  const bar = barOnOrAfter(bars[e.symbol] || [], e.from, staleDays);
  if (!bar) return null;
  const bench = {};
  for (const [name, list] of Object.entries(benchmarkBars)) {
    const b = barOnOrBefore(list, bar.date, staleDays);
    if (!b) return null;
    bench[name] = b.close;
  }
  return { entryDate: bar.date, close: bar.close, bench, basisDate };
}

/** Price plus dividends received between entry and end, per share bought at entry. */
function since(entryDate, entryClose, basisDate, endBar, splits, dividends) {
  const base = entryClose / splitFactor(splits, basisDate);
  const paid = (dividends || []).filter(d => d.date > entryDate && d.date <= endBar.date).reduce((s, d) => s + d.amount / splitFactor(splits, d.date), 0);
  return (endBar.close + paid) / base - 1;
}

function compare(entry, endBar, symbol, market) {
  const ret = since(entry.entryDate, entry.close, entry.basisDate, endBar, market.splits[symbol], market.dividends[symbol]);
  const benchmarks = {};
  for (const [name, start] of Object.entries(entry.bench)) {
    const b = barOnOrBefore(market.bars[name] || [], endBar.date, market.staleDays);
    const r = b ? since(entry.entryDate, start, entry.basisDate, b, market.splits[name], market.dividends[name]) : null;
    benchmarks[name] = { return: r, excess: r === null ? null : ret - r };
  }
  return { entryDate: entry.entryDate, endDate: endBar.date, return: ret, benchmarks };
}

/** market: {bars, splits, dividends, fetchedOn: {SYMBOL: date}, today, staleDays} */
function outcomeFor(e, entry, months, market) {
  const target = addMonths(entry.entryDate, months);
  if (target > market.today) return null;
  const list = market.bars[e.symbol] || [];
  const fetched = market.fetchedOn[e.symbol];
  if (!fetched || fetched <= target) return null;                                    // wait for prices that reach the date
  const end = barOnOrBefore(list, target);
  if (!end || end.date < entry.entryDate) return null;
  const state = S.daysBetween(end.date, target) <= market.staleDays ? 'MATURED' : 'PRICE_ENDED';   // delisted or unpriced: kept
  return { state, months, targetDate: target, label: e.label, ...compare(entry, end, e.symbol, market) };
}

/** One line per name for every name ever evaluated or listed. */
function tracking({ evals, entries, registry, market }) {
  const bySymbol = new Map(registry.map(r => [r.symbol, []]));
  for (const e of evals) (bySymbol.get(e.symbol) || bySymbol.set(e.symbol, []).get(e.symbol)).push(e);
  const info = new Map(registry.map(r => [r.symbol, r]));
  return [...bySymbol].map(([symbol, list]) => {
    list.sort((a, b) => a.asOf.localeCompare(b.asOf));
    const reg = info.get(symbol);
    const last = barOnOrBefore(market.bars[symbol] || [], market.today);
    const priced = list.filter(e => entries.has(entryKey(e)));
    const judged = priced.filter(e => e.type !== 'removal');
    const removal = reg?.status === 'REMOVED' ? priced.filter(e => e.type === 'removal').pop() : null;
    const line = e => (e && last ? { label: e.label, type: e.type, ...compare(entries.get(entryKey(e)), last, symbol, market) } : null);
    return {
      symbol, status: reg?.status ?? null, everHeld: reg?.ever_held ?? null, evaluations: list.filter(e => e.type !== 'removal' && e.type !== 'listed').length,
      priceState: !last ? 'MISSING' : S.daysBetween(last.date, market.today) > market.staleDays ? 'STALE' : 'OK',
      lastPriceDate: last?.date ?? null, sinceFirst: line(judged[0]), sinceLast: line(judged[judged.length - 1]), sinceRemoval: line(removal),
    };
  }).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/** How each kind of verdict did. Below minSample the figures are shown as too few to judge. */
function summary(outcomes, minSample, benchmark) {
  const groups = new Map();
  for (const o of outcomes) {
    const k = `${o.type}|${o.label}|${o.months}`;
    (groups.get(k) || groups.set(k, []).get(k)).push(o);
  }
  return [...groups.values()].map(list => {
    const ex = list.map(o => o.benchmarks[benchmark]?.excess).filter(x => x !== null && x !== undefined).sort((a, b) => a - b);
    const mid = ex.length >> 1;
    return { type: list[0].type, label: list[0].label, months: list[0].months, n: list.length, compared: ex.length,
      names: new Set(list.map(o => o.symbol)).size, priceEnded: list.filter(o => o.state === 'PRICE_ENDED').length,
      medianExcess: ex.length ? (ex.length % 2 ? ex[mid] : (ex[mid - 1] + ex[mid]) / 2) : null,
      shareBeating: ex.length ? ex.filter(x => x > 0).length / ex.length : null,
      benchmark, state: ex.length >= minSample ? 'OK' : 'TOO_FEW_TO_JUDGE' };
  });
}

module.exports = { entryFrom, evaluations, entryKind, entryKey, entryFor, since, compare, outcomeFor, tracking, summary };
