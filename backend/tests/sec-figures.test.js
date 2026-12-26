'use strict';
/** Filed-quarter figures and flags, worked out by hand. */
const fs = require('fs'), path = require('path');
const { figures, readSecFigures } = require('../lib/sec-figures');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const row = (concept, period_end, value, o = {}) => ({ concept, period_end, value, unit: 'USD', state: 'OK', public_at: `${period_end}T00:00:00Z`, hash: `${concept}${period_end}${value}`, ...o });
const ends = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'];
const set = (name, values) => values.map((v, i) => row(`q:${name}`, ends[i], v));
const rows = [...set('ocf', [50, 100, 100, 100, 200]), ...set('capex', [40, 10, 10, 10, 60]), ...set('revenue', [400, 500, 500, 500, 600]), ...set('netIncome', [10, 10, 10, 10, 100]),
  row('b:debtCurrent', '2026-03-31', 40), row('b:debtNoncurrent', '2026-03-31', 60)];

const f = figures(rows, '2026-05-01');
t(f.capexException && f.capex === 60, 'capex 60 against 40 a year earlier is up 50% with positive cash flow', f);
t(f.earningsQualityFlag === 'strong' && f.debtMaturityFlag === 'wall', 'cash 200 > 1.5 x income 100; 40 of 100 debt is due', f);
t(f.ttm.ocf === 500 && f.ttm.capex === 90 && f.ttm.fcf === 410 && f.ttm.revenue === 2100, 'last four quarters are added', f.ttm);

t(figures(rows.filter(r => !(r.concept === 'q:ocf' && r.period_end === '2025-09-30')), '2026-05-01').ttm.state === 'MISSING', 'a gap in the quarters gives no trailing year');
const disputed = figures([...rows, row('q:capex', '2026-03-31', 61, { state: 'DISPUTED', public_at: '2026-04-20T00:00:00Z' })], '2026-05-01');
t(disputed.capex === null && !disputed.capexException, 'a disputed restatement removes the figure', disputed);
const restated = figures([...rows, row('q:ocf', '2026-03-31', -5, { public_at: '2026-04-20T00:00:00Z' })], '2026-05-01');
t(restated.ocf === -5 && restated.earningsQualityFlag === 'risk' && !restated.capexException, 'the latest publication wins', restated);
t(figures(rows, '2027-01-01').state === 'MISSING', 'old quarters are not current');
t(figures([], '2026-05-01').state === 'MISSING', 'no rows is missing');
t(figures(rows.map(r => ({ ...r, unit: 'EUR' })), '2026-05-01').ttm.state === 'MISSING', 'another currency is not compared with a dollar market value');
t(!/cashflow/.test(fs.readFileSync(path.join(__dirname, '../scripts/daily-update.js'), 'utf8')), 'the daily engine does not load the old cash-flow reader');

(async () => {
  const store = quarantine => ({ query: async table => (table === 'financial_facts' ? { state: 'OK', data: rows } : quarantine) });
  const held = await readSecFigures(store({ state: 'OK', data: [{ record_ref: 'q:capex2026-03-3160', released_at: null }] }), 'X', '2026-05-01');
  t(held.capex === null, 'a quarantined row is not used', held);
  const unread = await readSecFigures(store({ state: 'FAILED' }), 'X', '2026-05-01');
  t(unread.state === 'MISSING', 'unreadable quarantine list: nothing is used', unread);
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} sec-figures tests passed`);
  process.exit(fail ? 1 : 0);
})();
