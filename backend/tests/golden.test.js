'use strict';
// Golden outputs of both engines. A changed number here means a score changed.
//   node backend/tests/golden.test.js            compare
//   node backend/tests/golden.test.js --write    re-record (only with an approved change)
const fs = require('fs'), path = require('path');
const quant = require('../lib/quant-engine');
const { scoreBand } = require('../lib/shared/score-band');
const { mb, S, LOSS, prevOf } = require('./helpers');
const FILE = path.join(__dirname, 'golden/engines.json');

const bars = (n, step) => Array.from({ length: n }, (_, i) => ({ t: i * 86400000, c: 100 + i * step + (i % 5), v: 1000 + i, rsi: 50 }));
const pick = r => ({ verdict: r.verdict, status: r.status, action: r.action, score: r.score, mult5y: r.valuation?.mult5y ?? null,
  afterTaxCagr: r.valuation?.afterTaxCagr ?? null, bearCagr: r.valuation?.bearCagr ?? null });
const actual = JSON.parse(JSON.stringify({
  layer1: {
    beta: quant.calculateBeta(bars(80, 0.8), bars(80, 0.3)),
    excess: quant.calculateExcessReturn(1.4, -6, -3),
    bands: ['NORMAL', 'STRESSED', 'BEAR'].map(r => [3.4, 3.5, 4.5, 7.5, 7.8, 8.0, 8.5, 9.0].map(s => scoreBand(s, r))),
    regimes: [-20, -12, -8, -5, 0].map(x => quant.classifyRegime(x)),
  },
  layer2: {
    base: pick(S()), lossMaker: pick(S({ m: LOSS, est: null })), lossAfterPass: pick(S({ prev: prevOf('PASS'), m: LOSS, est: null })),
    watchlist: pick(S({ held: false })),
    path: mb.growthPath ? mb.growthPath(0.3) : null,
  },
}));

if (process.argv.includes('--write')) { fs.writeFileSync(FILE, JSON.stringify(actual, null, 2) + '\n'); console.log('golden written'); process.exit(0); }
const expected = JSON.parse(fs.readFileSync(FILE, 'utf8'));
let fail = 0, n = 0;
for (const layer of Object.keys(expected)) for (const [k, v] of Object.entries(expected[layer])) {
  n++;
  if (JSON.stringify(v) !== JSON.stringify(actual[layer][k])) { fail++; console.log('FAIL', `${layer}.${k}`, JSON.stringify(actual[layer][k])); }
}
console.log(fail ? `FAILED ${fail} of ${n}` : `OK: ${n} golden outputs unchanged`);
process.exit(fail ? 1 : 0);
