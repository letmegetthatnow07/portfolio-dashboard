'use strict';
/** Quality gate at its boundary and on incomplete data; exchange-rate direction, age and failures. */
const fs = require('fs'), path = require('path');
const { S, prevOf } = require('./helpers');
const FX = require('../../config/fx.json');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const held = q => S({ prev: prevOf('PASS'), q });
const gate = (fund, stored, extra = {}) => held({ score_fund: stored, score_breakdown: { fund }, ...extra }).qualityGate;

t(gate(4.99, 5.0).state === 'FAIL', '4.99 is under 5.00 even though it was stored as 5.0', gate(4.99, 5.0));
t(gate(5.0, 5.0).state === 'PASS' && gate(4.95, 5.0).state === 'FAIL', 'exactly 5.00 passes, 4.95 does not');
t(gate(9.0, 4.0).q === 4.0, 'a breakdown that disagrees with the stored score is ignored');
const gaps = { score_gate: { definitive: false, reasons: ['missing fcf_margin'] } };
let r = held({ score_fund: 4.0, score_breakdown: { fund: 4.0 }, ...gaps });
t(r.qualityGate.state === 'UNVERIFIED' && r.verdict !== 'NOT_MULTIBAGGER' && r.action !== 'HOLD_AND_ADD', 'low score on missing data: not a fail, no adding', [r.qualityGate.state, r.verdict, r.action]);
t(r.noDataCode !== 'UNSCORED' && r.score != null, 'the holding keeps its screen result', r.noDataCode);
r = S({ q: { score_fund: 4.0, score_breakdown: { fund: 4.0 }, ...gaps } });          // a holding with no earlier pass
t(r.status !== 'PASS' && r.verdict === 'INSUFFICIENT_DATA', 'and it cannot newly pass', [r.status, r.verdict]);
t(gate(8.0, 8.0, gaps).state === 'PASS', 'a high score is not changed while the strict-inputs switch is off');
t(gate(4.0, 4.0, { quality_signal: 'SELL', ...gaps }).state === 'FAIL', 'a sell signal still fails');

// exchange rates: run the screener's own function
const src = fs.readFileSync(path.join(__dirname, '../scripts/multibagger-screen.js'), 'utf8');
const body = src.slice(src.indexOf('  async function usdRate('), src.indexOf('  /** Is the US line an ADR'));
const AT = '2026-12-28T12:00:00.000Z', ago = n => new Date(Date.parse(AT.slice(0, 10)) - n * 86400000).toISOString().slice(0, 10);
const rate = (currency, { age = 3, value = '1.35', key = 'k', reply } = {}) => new Function('FX', 'process', 'fxCache', 'transport', 'RUN_AT', 'DAY', 'AbortSignal', `${body}; return usdRate;`)(
  FX, { env: { FRED_API_KEY: key } }, new Map(), { request: reply || (async () => ({ ok: true, json: async () => ({ observations: [{ date: ago(0), value: '.' }, { date: ago(age), value }] }) })) }, AT, 86400000, AbortSignal)(currency);
(async () => {
  t(Math.abs((await rate('CAD')).rate - 1 / 1.35) < 1e-12, 'CAD is quoted per dollar, so it is inverted');
  t(Math.abs((await rate('MXN', { value: '20' })).rate - 0.05) < 1e-12, 'MXN inverted');
  t((await rate('EUR')).rate === 1.35, 'EUR is already dollars per unit');
  t((await rate('CAD', { age: 14 })).rate > 0, '14 days old is accepted');
  const old = await rate('CAD', { age: 15 });
  t(!old.rate && old.reason.includes(ago(15)), '15 days is rejected and dated', old);
  t(/FRED_API_KEY/.test((await rate('CAD', { key: '' })).reason), 'missing key');
  t((await rate('CAD', { reply: async () => ({ ok: false, status: 429 }) })).reason === 'FRED answered 429', 'API error');
  t((await rate('CAD', { reply: async () => { throw new Error('secret-url'); } })).reason === 'exchange rate unavailable', 'network error without leaking the address');
  t(/no exchange rate series/.test((await rate('ARS')).reason), 'ARS has no series: PAM stays blocked');
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} quality-fx tests passed`);
  process.exit(fail ? 1 : 0);
})();
