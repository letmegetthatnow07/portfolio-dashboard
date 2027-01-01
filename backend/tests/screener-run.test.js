'use strict';
/** Runs the whole screener script, start to finish, with fake database and providers. A crash here fails Tests. */
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const preload = path.join(os.tmpdir(), `screener-fakes-${process.pid}.js`);
fs.writeFileSync(preload, `
const Module = require('module'), real = Module._load;
const DB = { portfolio: JSON.stringify({ stocks: [{ symbol: 'HELD', quantity: 5, current_price: 100, sma200: 95, type: 'Stock', shock: { active: true, type: 'STOCK', startDate: '2026-12-22' } }] }),
  watchlist: JSON.stringify({ entries: [{ symbol: 'WATCH' }, { symbol: 'HELD' }] }) };
const today = new Date().toISOString().slice(0, 10), year = +today.slice(0, 4);
const rateDay = new Date(Date.now() - 11 * 86400000).toISOString().slice(0, 10);   // a weekly series around a holiday
const money = url => url.includes('stlouisfed') ? { observations: [{ date: rateDay, value: '1.25' }] }
  : url.includes('/stable/profile') ? [{ isAdr: url.includes('WATCH'), currency: 'USD', price: 100 }]
  : url.includes('analyst-estimates') ? [1, 2, 3].map(n => ({ date: (year + n) + '-12-31', epsAvg: 4 + n, revenueAvg: 100 * (1 + n), numAnalystsEps: 9, numAnalystsRevenue: 9 })) : null;
const redis = { createClient: () => ({ on() {}, async connect() {}, async get(k) { return DB[k] ?? null; }, async set(k, v) { DB[k] = v; }, async quit() {} }) };
const axios = { get: async () => { const e = new Error('offline'); e.response = { status: 404 }; throw e; } };
const sb = { createClient: () => ({ rpc: async () => ({ data: true, error: null }), from: table => { const q = { then: (ok) => ok({ data: [], error: null }) };
  for (const k of ['select', 'eq', 'order', 'range', 'gte', 'lte', 'in', 'limit', 'insert']) q[k] = () => q;
  q.upsert = rows => { if (table === 'theses') console.log('THESES ' + rows.map(r => r.symbol).join()); if (table !== 'multibagger_results') return q; console.log('UPSERT ' + JSON.stringify(rows.map(r => r.symbol + ':' + r.source)));
    return Promise.resolve({ error: process.env.DB_DOWN ? { message: 'down' } : null }); }; return q; } }) };
process.on('exit', () => console.log('PENDING ' + (JSON.parse(DB.history_pending || '[]').length)));
Module._load = function (name, ...rest) { return name === '@supabase/supabase-js' ? sb : name === 'redis' ? redis : name === 'axios' ? axios : real.call(this, name, ...rest); };
global.fetch = async url => ({ ok: true, status: 200, text: async () => '', json: async () => money(String(url)) || (String(url).includes('profile2') ? { currency: 'EUR', name: 'T', finnhubIndustry: 'Semiconductors', shareOutstanding: 100 } : String(url).includes('/metric') ? { metric: { peTTM: 20, psTTM: 5, revenueGrowth3Y: 15, revenuePerShareTTM: 10 } } : []) });
const timer = global.setTimeout; global.setTimeout = (f, ms, ...a) => timer(f, Math.min(ms || 0, 1), ...a);
`);
const env = { PATH: process.env.PATH, HOME: process.env.HOME, FINNHUB_API_KEY: 'x', FMP_API_KEY: 'x', FRED_API_KEY: 'x', REDIS_URL: 'redis://fake', FORCE_RUN: 'true', SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_KEY: 'k' };
const summary = path.join(os.tmpdir(), `screener-summary-${process.pid}.md`);
env.GITHUB_STEP_SUMMARY = summary;
const run = spawnSync(process.execPath, ['-r', preload, path.join(__dirname, '../scripts/multibagger-screen.js')], { env, encoding: 'utf8', timeout: 60000 });
const down = spawnSync(process.execPath, ['-r', preload, path.join(__dirname, '../scripts/multibagger-screen.js')], { env: { ...env, DB_DOWN: '1' }, encoding: 'utf8', timeout: 60000 });
fs.unlinkSync(preload);
const out = `${run.stdout}${run.stderr}`;
const problems = [];
const report = fs.existsSync(summary) ? fs.readFileSync(summary, 'utf8') : '';
if (fs.existsSync(summary)) fs.unlinkSync(summary);
// the trial table exists only while the switch is off; when it is on, the rules apply to the result itself
if (!require('../lib/shared/params').PARAMS.switches.shockRules && (!/Shock rules: what they would have changed/.test(report) || !/\| HELD \| STOCK \|/.test(report))) problems.push('a recorded shock must appear in the trial table');
if (run.status !== 0 || /FATAL|is not a function|is not defined/.test(out)) problems.push('the run crashed');
if (!/Supabase history:/.test(out)) problems.push('never reached the history save');
if (!/Watchlist: 2 to screen/.test(out) || (out.match(/^\s+HELD\s/gm) || []).length !== 1) problems.push('a held stock on the watchlist must be screened once');
const sent = out.match(/^UPSERT (.*)$/m)?.[1] || '';
if (!/Supabase history: \d+ result\(s\) saved/.test(out) || !sent.includes('HELD:portfolio')) problems.push('the Supabase write did not happen');
if (sent.includes('HELD:watchlist')) problems.push('a holding was recorded twice');
if (!/PENDING 0/.test(out)) problems.push('saved rows were not cleared');
if (!/NOT saved/.test(down.stdout) || !/PENDING [1-9]/.test(down.stdout)) problems.push('unsaved results were not kept for retry');
if (!/\| HELD \| EUR \| ordinary share \| 1\.250 \| [\d-]+ \| 16\.0 \|/.test(report)) problems.push('a foreign ordinary share must be converted: 100 / (5 x 1.25) = 16.0');
if (!/\| WATCH \| EUR \| ADR, ratio unknown \|[^\n]*\| - \| the ADR ratio/.test(report)) problems.push('an ADR must not be converted without a ratio');
if (!/^THESES HELD$/m.test(out)) problems.push('the latest thesis state must be saved for a holding');
if (!/Provider calls: finnhub \d+/.test(out)) problems.push('provider calls must be counted');
if (problems.length) { console.log(out.slice(-1500)); problems.forEach(p => console.log('FAIL', p)); console.log(`FAILED ${problems.length}`); process.exit(1); }
console.log('OK: the screener runs start to finish and saves history');
