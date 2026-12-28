'use strict';
/** Returns of your holdings from the first reliable date, against the same money put into each benchmark. */
const S = require('./stats');
const { barOnOrBefore } = require('./series');
const { heldOn } = require('./ledger');

/** Value of the holdings on each session. A missing price makes the result unknown rather than smaller. */
function valueSeries({ dates, steps, bars, staleDays }) {
  const out = [], missing = new Set();
  for (const date of dates) {
    let value = 0;
    for (const [symbol, quantity] of heldOn(steps, date)) {
      if (quantity <= 0) continue;
      const bar = barOnOrBefore(bars[symbol] || [], date, staleDays);
      if (!bar) { missing.add(symbol); continue; }
      value += quantity * bar.close;
    }
    out.push({ date, value });
  }
  return { series: out, missing: [...missing] };
}

/** Money flows moved onto the next session (a dividend or trade dated on a closed day). */
function onSessions(flows, dates) {
  const net = new Map();
  for (const f of flows) {
    const d = dates.find(x => x >= f.date);
    if (d && d !== dates[0]) net.set(d, (net.get(d) || 0) + f.amount);
  }
  return net;
}

function timeWeighted(series, net) {
  const returns = [];
  for (let i = 1; i < series.length; i++) {
    const before = series[i - 1].value;
    if (before > 0) returns.push({ date: series[i].date, r: (series[i].value - (net.get(series[i].date) || 0)) / before - 1 });
  }
  return returns;
}

function measure(series, net, cfg) {
  const first = series[0], last = series[series.length - 1];
  const days = S.daysBetween(first.date, last.date);
  const flows = [{ date: first.date, amount: -first.value }, ...[...net].map(([date, amount]) => ({ date, amount: -amount })), { date: last.date, amount: last.value }];
  const twr = S.totalReturn(timeWeighted(series, net).map(x => x.r));
  return { xirr: days >= cfg.xirrMinDays ? S.xirr(flows) : null, twr, cagr: S.cagr(twr, days, cfg.cagrMinDays), days };
}

/** The benchmark receives the opening value and every later flow on the same days. trIndex: Map(date -> total-return level). */
function sameMoney(series, net, trIndex) {
  if (series.some(p => !trIndex.has(p.date))) return null;
  let units = series[0].value / trIndex.get(series[0].date);
  return series.map((p, i) => {
    if (i) units += (net.get(p.date) || 0) / trIndex.get(p.date);
    return { date: p.date, value: units * trIndex.get(p.date) };
  });
}

/** Both sides converted at the rate of the day. Any missing rate: rupee figures are unknown. */
function inRupees(series, net, rateOn) {
  const rates = new Map(series.map(p => [p.date, rateOn(p.date)]));
  if ([...rates.values()].some(r => r === null)) return null;
  return { series: series.map(p => ({ date: p.date, value: p.value * rates.get(p.date) })), net: new Map([...net].map(([d, a]) => [d, a * rates.get(d)])) };
}

function performance({ dates, steps, flows, bars, benchmarkIndex, rateOn, cfg }) {
  const { series, missing } = valueSeries({ dates, steps, bars, staleDays: cfg.staleCloseDays });
  const empty = { usd: { xirr: null, twr: null }, inr: { xirr: null, twr: null }, benchmarks: {} };
  if (missing.length) return { state: 'MISSING', reason: `no price for ${missing.length} holding(s)`, ...empty };
  if (series.length < 2 || !(series[0].value > 0)) return { state: 'INSUFFICIENT_HISTORY', reason: 'fewer than two sessions since the opening record', ...empty };
  const net = onSessions(flows, dates);
  const rupee = inRupees(series, net, rateOn);
  const out = {
    state: 'OK', reason: null, asOf: series[series.length - 1].date,
    usd: measure(series, net, cfg),
    inr: rupee ? measure(rupee.series, rupee.net, cfg) : { xirr: null, twr: null, reason: 'exchange rate missing' },
    benchmarks: {},
    daily: timeWeighted(series, net),
  };
  for (const [name, index] of Object.entries(benchmarkIndex)) {
    const same = sameMoney(series, net, index);
    if (!same) { out.benchmarks[name] = { state: 'MISSING' }; continue; }
    const r = inRupees(same, net, rateOn);
    out.benchmarks[name] = { state: 'OK', usd: measure(same, net, cfg), inr: r ? measure(r.series, r.net, cfg) : null };
  }
  return out;
}

module.exports = { valueSeries, onSessions, timeWeighted, measure, sameMoney, inRupees, performance };
