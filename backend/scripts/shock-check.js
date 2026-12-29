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
const { secGet, getCik } = require('../lib/shared/sec');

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


/** Waits out a rate limit (429) a few times before giving up. */
async function getRetrying(url, opts, { get = axios.get, sleep = wait, retries = PARAMS.providers.sec.retries } = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await get(url, opts); }
    catch (e) {
      if (e.response?.status !== 429 || attempt >= retries) throw e;
      await sleep((Number(e.response.headers?.['retry-after']) || PARAMS.providers.polygon.windowSeconds) * 1000 * (attempt + 1));
    }
  }
}

/** One price history per ticker, however many events name it. */
const once = load => { const seen = new Map(); return key => { if (!seen.has(key)) seen.set(key, load(key).catch(e => { seen.delete(key); throw e; })); return seen.get(key); }; };

/** 8-K dates and results-release dates (item 2.02) from EDGAR: what the live engine knows as filings and report dates. */
function filingDatesFrom(recent) {
  const filings = [], reports = [];
  (recent?.form || []).forEach((form, i) => {
    if (form !== '8-K' && form !== '8-K/A') return;
    filings.push(recent.filingDate[i]);
    if (String(recent.items?.[i] || '').split(',').map(x => x.trim()).includes('2.02')) reports.push(recent.filingDate[i]);
  });
  return { filings, reports };
}

async function secEvents(symbol) {
  const cik = await getCik(symbol);
  if (!cik) return { filings: [], reports: [], found: false };
  const res = await secGet(`https://data.sec.gov/submissions/CIK${cik}.json`);
  return { ...filingDatesFrom(res.data?.filings?.recent), found: true };
}

async function bars(symbol) {
  await wait(PARAMS.providers.polygon.minGapMs);
  const res = await getRetrying(`https://api.polygon.io/v2/aggs/ticker/${symbol}/range/1/day/${from()}/${iso(Date.now())}?adjusted=true&sort=asc&limit=1000&apiKey=${process.env.POLYGON_API_KEY}`, { timeout: 15000 });
  return toSeries(res.data?.results);
}

async function fred(id) {
  if (!process.env.FRED_API_KEY) return [];
  const res = await axios.get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&observation_start=${from()}&file_type=json&api_key=${process.env.FRED_API_KEY}`, { timeout: 15000 });
  return (res.data?.observations || []).map(o => ({ date: o.date, value: Number(o.value) })).filter(o => o.value > 0);
}

async function main() {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/handoff/shock-check-events.json'), 'utf8'));
  const history = once(bars), events = once(secEvents);
  const spy = await history(config.benchmark);
  const vix = await fred(PARAMS.shock.fredSeries.vix), dgs10 = await fred(PARAMS.shock.fredSeries.tenYear);
  const row = (name, asOf, r) => `| ${name} | ${asOf} | ${r.active ? r.type : 'none'} | ${r.triggers.join(', ') || '-'} | ${r.catalyst || '-'} | ${r.startDate || '-'} | ${r.insufficient.join(', ') || '-'} |`;
  const pct = x => `${(100 * x).toFixed(1)}%`;
  const near = (dates, d) => dates.filter(x => Math.abs(Date.parse(x) - Date.parse(d)) <= 7 * 86400000).join(', ');
  const moves = ['', '| Case | Largest move nearby | Needed to count | Earnings date found |', '|---|---|---|---|'];
  const out = ['### Shock detector on past events', '', '| Case | Date | Result | Triggers | Catalyst | Window start | Untested |', '|---|---|---|---|---|---|---|'];
  let problems = 0;
  for (const e of config.events) {
    try {
      const stock = await history(e.symbol);
      const last = [...stock].reverse().find(b => b.date <= e.date);
      let sec = { filings: [], reports: [], found: false };
      try { sec = await events(e.symbol); } catch (err) { problems++; console.log(`${e.symbol}: filings unavailable (${redact(err.message)})`); }
      out.push(last ? row(e.symbol, e.date, detectShock({ asOf: e.date, spy, vix, dgs10, stock, reportDates: sec.reports, filingDates: sec.filings })) : `| ${e.symbol} | ${e.date} | no price history | - | - | - | - |`);
      const n = nearest(stock, e.date);
      moves.push(n ? `| ${e.symbol} | ${pct(n.move)} on ${n.date} | ${pct(n.need)} | ${near(sec.reports, e.date) || (sec.found ? 'none' : 'not checked')} |` : `| ${e.symbol} | not enough history | - | - |`);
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

module.exports = { getRetrying, once, filingDatesFrom };
if (require.main === module) main().catch(e => { console.error(redact(e.message)); process.exit(1); });
