'use strict';
/**
 * Risk of the holdings you have NOW, at today's weights, over past prices (a back-cast, labelled as one), plus
 * concentration, fund look-through and stress scenarios.
 */
const S = require('./stats');
const { PARAMS } = require('../shared/params');

/** positions: [{symbol, value}]; returns: {SYMBOL: Map(date -> r)}; riskFreeOn(date) -> daily rate or null */
function portfolioRisk({ positions, returns, benchmarks, riskFreeOn, cfg }) {
  const { windowReturns, minReturns, lossLevel } = cfg.risk, periods = cfg.tradingDaysPerYear;
  const total = positions.reduce((s, p) => s + p.value, 0);
  const used = positions.filter(p => (returns[p.symbol]?.size || 0) >= minReturns);
  const excluded = positions.filter(p => !used.includes(p)).map(p => p.symbol);
  const usedValue = used.reduce((s, p) => s + p.value, 0);
  const coverage = total > 0 ? usedValue / total : null;
  const base = { basis: 'CURRENT_WEIGHTS_BACKCAST', coverage, excluded };
  if (!used.length) return { state: 'INSUFFICIENT_HISTORY', ...base };
  const dates = [...returns[used[0].symbol].keys()].filter(d => used.every(p => returns[p.symbol].has(d))).sort().slice(-windowReturns);
  if (dates.length < minReturns) return { state: 'INSUFFICIENT_HISTORY', n: dates.length, ...base };
  const weights = used.map(p => p.value / usedValue);
  const series = used.map(p => dates.map(d => returns[p.symbol].get(d)));
  const port = dates.map((_, i) => series.reduce((s, x, j) => s + x[i] * weights[j], 0));
  const rf = dates.map(riskFreeOn);
  const contribution = S.riskContribution(weights, series);
  const out = {
    state: coverage >= PARAMS.gates.definitive.minCoverage ? 'OK' : 'PROVISIONAL', ...base,
    n: dates.length, from: dates[0], to: dates[dates.length - 1],
    volatility: S.annualVolatility(port, periods), maxDrawdown: S.maxDrawdown(port),
    sharpe: S.sharpe(port, rf, periods), sortino: S.sortino(port, rf, periods),
    worstDays: { level: lossLevel, ...S.historicalLoss(port, lossLevel) },
    benchmarks: {},
    contributions: used.map((p, i) => ({ symbol: p.symbol, weight: p.value / total, shareOfRisk: contribution ? contribution[i] : null })),
  };
  for (const [name, map] of Object.entries(benchmarks)) {
    const both = dates.map((d, i) => [port[i], map.get(d)]).filter(x => x[1] !== undefined);
    const a = both.map(x => x[0]), b = both.map(x => x[1]);
    out.benchmarks[name] = both.length < minReturns ? { state: 'INSUFFICIENT_HISTORY', n: both.length }
      : { state: 'OK', n: both.length, beta: S.beta(a, b), trackingError: S.trackingError(a, b, periods) };
  }
  return out;
}

/** industryOf(symbol) -> key or null. funds: {SYMBOL: {asOf, rows:[{holding_symbol, name, weight}]} | null} */
function concentration({ positions, industryOf, funds }) {
  const total = positions.reduce((s, p) => s + p.value, 0);
  if (!(total > 0)) return { state: 'MISSING' };
  const names = positions.map(p => ({ symbol: p.symbol, weight: p.value / total, industry: industryOf(p.symbol) })).sort((a, b) => b.weight - a.weight);
  const hhi = names.reduce((s, n) => s + n.weight ** 2, 0);
  const industries = {};
  for (const n of names) industries[n.industry || 'UNKNOWN'] = (industries[n.industry || 'UNKNOWN'] || 0) + n.weight;
  const through = new Map(), noLookThrough = [];
  let unseen = 0;
  const add = (key, w, via) => { const e = through.get(key) || { name: key, weight: 0, via: [] }; e.weight += w; e.via.push(via); through.set(key, e); };
  for (const n of names) {
    if (!(n.symbol in funds)) { add(n.symbol, n.weight, 'DIRECT'); continue; }
    const f = funds[n.symbol];
    if (!f) { noLookThrough.push(n.symbol); unseen += n.weight; continue; }
    let seen = 0;
    for (const r of f.rows) {
      if (!Number.isFinite(Number(r.weight)) || r.weight === null) continue;
      add((r.holding_symbol || r.name).toUpperCase(), n.weight * Number(r.weight), n.symbol);
      seen += Number(r.weight);
    }
    unseen += n.weight * Math.max(0, 1 - seen);
  }
  return {
    state: 'OK', names, hhi, effectiveNames: 1 / hhi, industries,
    lookThrough: [...through.values()].sort((a, b) => b.weight - a.weight),
    fundAsOf: Object.fromEntries(Object.entries(funds).filter(([, f]) => f).map(([s, f]) => [s, f.asOf])),
    noLookThrough, unseenWeight: unseen,
  };
}

/** Each scenario gives a change in value (fraction). Scenarios with no measured link say so instead of guessing. */
function stress({ positions, industryOf, betaOf, scenarios }) {
  const total = positions.reduce((s, p) => s + p.value, 0);
  if (!(total > 0)) return [];
  return scenarios.map(sc => {
    const out = { id: sc.id, label: sc.label };
    if (sc.notModelled) return { ...out, state: 'NOT_MODELLED', reason: sc.notModelled };
    if (sc.marketShock !== undefined) {
      let change = 0, covered = 0;
      for (const p of positions) { const b = betaOf(p.symbol); if (b !== null) { change += (p.value / total) * b * sc.marketShock; covered += p.value / total; } }
      return covered > 0 ? { ...out, state: covered >= PARAMS.gates.definitive.minCoverage ? 'OK' : 'PROVISIONAL', low: change, high: change, coverage: covered } : { ...out, state: 'MISSING', reason: 'no holding has a measured beta' };
    }
    const sh = sc.industryShock;
    let hit = 0, unclassified = 0;
    for (const p of positions) {
      const key = industryOf(p.symbol);
      if (!key) unclassified += p.value / total; else if (sh?.industries.includes(key)) hit += p.value / total;
    }
    const fx = 1 + (sc.fxShock || 0);
    const at = x => (1 + hit * x) * fx - 1;
    return { ...out, state: sh && unclassified > 0 ? 'PROVISIONAL' : 'OK', low: at(sh?.low || 0), high: at(sh?.high || 0),
      affectedWeight: sh ? hit : null, unclassifiedWeight: sh ? unclassified : null, currency: sc.fxShock ? 'INR' : 'USD' };
  });
}

module.exports = { portfolioRisk, concentration, stress };
