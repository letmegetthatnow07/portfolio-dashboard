'use strict';
/**
 * Read-only replay of the shock detector on past events (docs/handoff/shock-check-events.json).
 * Writes nothing but a table on the run's Summary page. Judge it before switching shockRules on.
 */
const fs = require('fs'), path = require('path');
const axios = require('axios');
const { PARAMS } = require('../lib/shared/params');
const { detectShock } = require('../lib/shock');
const { toSeries } = require('../lib/shock-rules');
const { redact } = require('../lib/provider');

const iso = ms => new Date(ms).toISOString().slice(0, 10);
const wait = ms => new Promise(r => setTimeout(r, ms));
const from = () => iso(Date.now() - PARAMS.shock.historyYears * 365 * 86400000);

/** Largest one-day move within two sessions of the date, and the move that would have counted on that day. */
function nearest(series, date) {
  const P = PARAMS.shock, at = series.reduce((k, b, i) => (b.date <= date ? i : k), -1);
  let best = null;
  for (let i = Math.max(1, at - 2); i <= Math.min(series.length - 1, at + 2); i++) {
    const move = series[i].value / series[i - 1].value - 1;
    if (!best || Math.abs(move) > Math.abs(best.move)) best = { i, date: series[i].date, move };
  }
  if (!best || best.i <= P.stockSdDays) return null;
  const r = [];
  for (let j = best.i - P.stockSdDays; j < best.i; j++) r.push(series[j].value / series[j - 1].value - 1);
  const mean = r.reduce((a, x) => a + x, 0) / r.length;
  const need = Math.max(P.stockMinMove, P.stockSdMultiple * Math.sqrt(r.reduce((a, x) => a + (x - mean) ** 2, 0) / (r.length - 1)));
  return { date: best.date, move: best.move, need };
}

/** Earnings dates around the event, so the catalyst can be named. Empty when the provider has none. */
async function reportDates(symbol, date) {
  if (!process.env.FINNHUB_API_KEY) return [];
  const day = n => iso(Date.parse(date) + n * 86400000);
  try {
    const res = await axios.get('https://finnhub.io/api/v1/calendar/earnings', { params: { symbol, from: day(-7), to: day(7), token: process.env.FINNHUB_API_KEY }, timeout: 8000 });
    return (res.data?.earningsCalendar || []).map(e => e.date);
  } catch (_) { return []; }
}

async function bars(symbol) {
  await wait(PARAMS.providers.polygon.minGapMs);
  const res = await axios.get(`https://api.polygon.io/v2/aggs/ticker/${symbol}/range/1/day/${from()}/${iso(Date.now())}?adjusted=true&sort=asc&limit=1000&apiKey=${process.env.POLYGON_API_KEY}`, { timeout: 15000 });
  return toSeries(res.data?.results);
}

async function fred(id) {
  if (!process.env.FRED_API_KEY) return [];
  const res = await axios.get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&observation_start=${from()}&file_type=json&api_key=${process.env.FRED_API_KEY}`, { timeout: 15000 });
  return (res.data?.observations || []).map(o => ({ date: o.date, value: Number(o.value) })).filter(o => o.value > 0);
}

async function main() {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/handoff/shock-check-events.json'), 'utf8'));
  const spy = await bars(config.benchmark);
  const vix = await fred(PARAMS.shock.fredSeries.vix), dgs10 = await fred(PARAMS.shock.fredSeries.tenYear);
  const row = (name, asOf, r) => `| ${name} | ${asOf} | ${r.active ? r.type : 'none'} | ${r.triggers.join(', ') || '-'} | ${r.catalyst || '-'} | ${r.startDate || '-'} | ${r.insufficient.join(', ') || '-'} |`;
  const pct = x => `${(100 * x).toFixed(1)}%`;
  const moves = ['', '| Case | Largest move nearby | Needed to count | Earnings date found |', '|---|---|---|---|'];
  const out = ['### Shock detector on past events', '', '| Case | Date | Result | Triggers | Catalyst | Window start | Untested |', '|---|---|---|---|---|---|---|'];
  let problems = 0;
  for (const e of config.events) {
    try {
      const stock = await bars(e.symbol);
      const last = [...stock].reverse().find(b => b.date <= e.date);
      const reports = await reportDates(e.symbol, e.date);
      out.push(last ? row(e.symbol, e.date, detectShock({ asOf: e.date, spy, vix, dgs10, stock, reportDates: reports })) : `| ${e.symbol} | ${e.date} | no price history | - | - | - | - |`);
      const n = nearest(stock, e.date);
      moves.push(n ? `| ${e.symbol} | ${pct(n.move)} on ${n.date} | ${pct(n.need)} | ${reports.join(', ') || '-'} |` : `| ${e.symbol} | not enough history | - | - |`);
    } catch (err) { problems++; out.push(`| ${e.symbol} | ${e.date} | FAILED: ${redact(err.message)} | - | - | - | - |`); }
  }
  out.push(...moves);
  const { from: a, to: b } = config.marketWindow;
  const days = spy.filter(d => d.date >= a && d.date <= b)
    .map(d => ({ date: d.date, r: detectShock({ asOf: d.date, spy, vix, dgs10, stock: spy }) }))
    .filter(x => x.r.active && x.r.shockDate === x.date);
  out.push('', `Market shock days from ${a} to ${b}: ${days.length}`, '', ...days.map(x => `- ${x.date}: ${x.r.triggers.join(', ')}`));
  console.log(out.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${out.join('\n')}\n`);
  process.exit(problems ? 1 : 0);
}

main().catch(e => { console.error(redact(e.message)); process.exit(1); });
