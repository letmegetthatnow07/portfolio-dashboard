'use strict';
/** One number, one place; and a ticker never changes a result. */
const fs = require('fs'), path = require('path');
const { PARAMS } = require('../lib/shared/params');
const { mb, metric, fys, SEC_OK, quality } = require('./helpers');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const root = path.join(__dirname, '../..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

t(/const SCORING_PARAMS = PARAMS\.layer1;/.test(read('backend/scripts/daily-update.js')), 'daily engine reads layer1');
t(/const PARAMS = \{\s*\.\.\.SHARED\.layer2,/.test(read('backend/lib/multibagger.js')), 'multibagger reads layer2');
for (const [k, v] of Object.entries(PARAMS.layer2)) if (k !== 'REFRESH_DAYS') t(mb.PARAMS[k] === v, `layer2.${k} in use`, [mb.PARAMS[k], v]);

// no section of params.json may sit unread: an edit there must change something
const walk = d => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'Legacy' ? [] : walk(`${d}/${e.name}`)) : /\.(js|jsx)$/.test(e.name) ? [`${d}/${e.name}`] : []));
const code = ['src', 'backend/lib', 'backend/scripts'].flatMap(walk).map(read).join('\n');
for (const key of Object.keys(PARAMS).filter(k => !['schemaVersion', 'paramsVersion', 'note'].includes(k)))
  t(new RegExp(`(PARAMS|SHARED)\\??\\.${key}\\b`).test(code), `params.${key} is read by the code`);

// the same facts give the same verdict whatever the ticker is called
const at = Date.now(), realNow = Date.now; Date.now = () => at;
const run = symbol => mb.screen({ symbol, metric: metric(), profile: { name: 'Co', finnhubIndustry: 'Software', shareOutstanding: 1000 }, estimates: mb.parseEstimates(fys()), stock: quality({ symbol }), sectorHealth: SEC_OK, held: true, source: 'portfolio' });
const strip = r => JSON.stringify(r, (k, v) => (['symbol', 'asOf', 'checkedAt'].includes(k) ? undefined : typeof v === 'number' ? +v.toFixed(6) : v));
const base = strip(run('ZZZZ'));
for (const s of ['NVDA', 'LLY', 'GOOG', 'NEWCO']) t(strip(run(s)) === base, `ticker ${s} does not change the result`);
Date.now = realNow;
const scoring = read('backend/scripts/daily-update.js').match(/  calculateScore\([\s\S]*?\n  getSignal\(/)[0];
t(!/\bsymbol\b/.test(scoring), 'the daily score function never sees a ticker');

console.log(fail ? `FAILED ${fail}` : `OK: ${pass} single-source tests passed`);
process.exit(fail ? 1 : 0);
