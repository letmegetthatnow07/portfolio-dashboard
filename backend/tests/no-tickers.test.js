'use strict';
/**
 * Code must work for any stock: no ticker symbols written into it.
 * The two sector comparison lists are KNOWN exceptions, to be replaced by industry cohorts. Nothing may be added.
 */
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '../..');
const KNOWN = { 'backend/lib/industry.js': /^const PEER_GROUPS = \{[\s\S]*?^\};/m, 'backend/lib/multibagger.js': /^const SECTOR_CONSTITUENTS = \{[\s\S]*?^\};/m };
const DIRS = ['api', 'src', 'backend/lib', 'backend/scripts', '.github/workflows'];
// symbols that have appeared in this portfolio or the comparison lists
const TICKERS = /(['"`])(NVDA|AVGO|AMD|TSM|ASML|MSFT|AAPL|GOOG|GOOGL|META|AMZN|TSLA|LLY|UNH|JNJ|CRWD|RKLB|ALAB|NVT|AIS|FMTM)(,[A-Z]+)*\1/;
const walk = d => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
const found = [];
for (const file of DIRS.flatMap(d => walk(path.join(root, d))).filter(f => /\.(js|jsx|json|ya?ml)$/.test(f))) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  let code = fs.readFileSync(file, 'utf8');
  if (KNOWN[rel]) code = code.replace(KNOWN[rel], '');
  code.split('\n').forEach((line, i) => { if (!/^\s*(\/\/|\*|#)/.test(line) && TICKERS.test(line)) found.push(`${rel}:${i + 1} ${line.trim().slice(0, 80)}`); });
}
if (found.length) { found.forEach(f => console.log('FAIL', f)); console.log(`FAILED ${found.length}`); process.exit(1); }
console.log('OK: no ticker symbols written into the code (two known comparison lists excepted)');
