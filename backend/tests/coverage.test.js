'use strict';
/** Stage 1 coverage rule: thin data can neither grant a pass nor take one away. */
const { S, mb, prevOf, fys } = require('./helpers');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

let r = mb.scoreWithCoverage({ a: [80, 3], b: [null, 1] });
t(r.score === 60 && r.scoreHigh === 85 && r.coverage === 0.75, 'missing weight stays in the denominator', r);
t(mb.scoreWithCoverage({ a: [80, 1] }).score === 80 && mb.scoreWithCoverage({ a: [80, 1] }).coverage === 1, 'complete data unchanged');
t(mb.scoreWithCoverage({ a: [90, 1] }, 10).score === 80, 'penalties apply');

const usual = S();   // the sample company has no earnings reports on file
t(usual.missingParts.join() === 'execution' && usual.coverage > 0.9 && usual.score < usual.scoreHigh && usual.status === 'PASS', 'one minor gap: proven score still passes', [usual.coverage, usual.score, usual.scoreHigh]);
const none = S({ q: { score_insider: null } });
t(!('sentiment' in none.scoreParts) && !none.missingParts.includes('sentiment'), 'sentiment is not part of the score', none.scoreParts);

// no ROIC (mandatory): no new pass, whatever the rest says
const noRoic = o => S({ ...o, m: { roiTTM: null, roicTTM: null, roiAnnual: null, roicAnnual: null, roi5Y: null }, q: { roic: null } });
const fresh = noRoic({ held: false, source: 'watchlist' });
if (fresh.missingParts.includes('roic')) {
  t(fresh.status !== 'PASS' && fresh.action !== 'CANDIDATE_READY', 'no ROIC: no new pass', [fresh.verdict, fresh.action]);
  const held = noRoic({ prev: prevOf('PASS') });
  t(held.status === 'PASS' && held.action !== 'HOLD_AND_ADD', 'no ROIC: an existing pass stays, without adding', [held.status, held.verdict, held.action]);
} else t(false, 'fixture still supplies ROIC', fresh.missingParts);

// analyst and insider scores cannot move the business score, for a holding or a watchlist name, at either pass mark
const pick = r => JSON.stringify([r.score, r.scoreHigh, r.coverage, r.scoreParts, r.verdict, r.status]);
for (const held of [true, false]) for (const g of [0.05, 0.12, 0.25, 0.4]) {
  const make = q => S({ held, source: held ? 'portfolio' : 'watchlist', m: { revenueGrowth3Y: g * 100, revenueGrowthTTMYoy: g * 100 }, est: mb.parseEstimates(fys(g, g + 0.02)), q });
  const base = pick(make({}));
  for (const q of [{ score_insider: 0, score_rating: 0 }, { score_insider: 10, score_rating: 10 }, { score_insider: null, score_rating: null }])
    t(pick(make(q)) === base, `sentiment inputs ${JSON.stringify(q)} change nothing (held ${held}, growth ${g})`);
}

// a sector break needs three different sets of figures, not three reruns
const day = n => new Date(Date.now() - n * 86400000).toISOString();
const read = (n, sig, rawBroken = true) => ({ asOf: day(n), sig, rawBroken });
t(mb.confirmedBreak([read(14, 'a'), read(7, 'b'), read(0, 'c')]) === true, 'three different readings confirm');
t(mb.confirmedBreak([read(14, 'a'), read(7, 'a'), read(0, 'a')]) === false, 'reruns do not confirm');
t(mb.confirmedBreak([read(28, 'a'), read(21, 'b'), read(14, 'c'), read(7, 'c'), read(0, 'c')]) === true, 'a confirmed break stays while figures are unchanged');
t(mb.confirmedBreak([read(100, 'a'), read(50, 'b'), read(0, 'c')]) === false, 'readings more than 35 days apart restart');
t(mb.confirmedBreak([read(14, 'a'), read(7, 'b', false), read(0, 'c')]) === false, 'one healthy reading breaks the run');
const peers = n => Array.from({ length: 4 }, () => ({ revenueGrowthTTMYoy: n }));
t(mb.assessSectorFundamentals(peers(-20)).label === 'UNKNOWN', 'trailing growth is not substituted for quarterly growth');

// boundary cases for the bear case and the growth solver
const cheap = S({ m: { peTTM: 8, peBasicExclExtraTTM: 8, peExclExtraTTM: 8 } });
t(cheap.flags.some(f => f.code === 'BEAR_CASE_LIMIT'), 'very low valuation: bear case is declared too kind', cheap.flags.map(f => f.code));
t(mb.requiredG0(() => ({ mult: 100 })) === 0 && mb.requiredG0(() => ({ mult: 0.1 })) === null, 'solver: already enough, or unreachable');
const edge = mb.requiredG0(g => ({ mult: 1 + g * 100 }));
t(edge > 0 && edge < 0.8, 'solver finds a value inside its interval', edge);

console.log(fail ? `FAILED ${fail}` : `OK: ${pass} coverage tests passed`);
process.exit(fail ? 1 : 0);
