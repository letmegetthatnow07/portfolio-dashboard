'use strict';
/** Stage 1 coverage rule: thin data can neither grant a pass nor take one away. */
const { S, mb, prevOf, quality } = require('./helpers');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

let r = mb.scoreWithCoverage({ a: [80, 3], b: [null, 1] });
t(r.score === 60 && r.scoreHigh === 85 && r.coverage === 0.75, 'missing weight stays in the denominator', r);
t(mb.scoreWithCoverage({ a: [80, 1] }).score === 80 && mb.scoreWithCoverage({ a: [80, 1] }).coverage === 1, 'complete data unchanged');
t(mb.scoreWithCoverage({ a: [90, 1] }, 10).score === 80, 'penalties apply');

const usual = S();   // the sample company has no earnings reports on file
t(usual.missingParts.join() === 'execution' && usual.coverage > 0.9 && usual.score < usual.scoreHigh && usual.status === 'PASS', 'one minor gap: proven score still passes', [usual.coverage, usual.score, usual.scoreHigh]);
const none = S({ q: { score_insider: null } });
t(none.missingParts.includes('sentiment') && none.scoreParts.sentiment === null && none.score < none.scoreHigh, 'a missing insider score is not 5', none.missingParts);

// no ROIC (mandatory): no new pass, whatever the rest says
const noRoic = o => S({ ...o, m: { roiTTM: null, roicTTM: null, roiAnnual: null, roicAnnual: null, roi5Y: null }, q: { roic: null } });
const fresh = noRoic({ held: false, source: 'watchlist' });
if (fresh.missingParts.includes('roic')) {
  t(fresh.status !== 'PASS' && fresh.action !== 'CANDIDATE_READY', 'no ROIC: no new pass', [fresh.verdict, fresh.action]);
  const held = noRoic({ prev: prevOf('PASS') });
  t(held.status === 'PASS' && held.action !== 'HOLD_AND_ADD', 'no ROIC: an existing pass stays, without adding', [held.status, held.verdict, held.action]);
} else t(false, 'fixture still supplies ROIC', fresh.missingParts);

console.log(fail ? `FAILED ${fail}` : `OK: ${pass} coverage tests passed`);
process.exit(fail ? 1 : 0);
