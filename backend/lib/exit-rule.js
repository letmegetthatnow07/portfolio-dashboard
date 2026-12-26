'use strict';
/**
 * Second exit rule (switch exitRuleV2): has the business itself deteriorated, filing by filing?
 * One business score (no share-price input) is kept per new filing. A filing is weak when its score is
 * dropPoints or more below the median of the priorFilings before it; confirmFilings weak filings in a row flag it.
 */
const { PARAMS } = require('./shared/params');

const median = a => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

/** scores: oldest first, one per filing. */
function assess(scores) {
  const { dropPoints, priorFilings, confirmFilings } = PARAMS.exitRule;
  const need = priorFilings + confirmFilings;
  if (scores.length < need) return { state: 'INSUFFICIENT_HISTORY', deteriorated: false, filings: scores.length, need };
  let weak = true;
  for (let i = scores.length - confirmFilings; i < scores.length; i++) {
    weak = weak && scores[i] <= median(scores.slice(i - priorFilings, i)) - dropPoints;
  }
  return { state: 'OK', deteriorated: weak, filings: scores.length, need };
}

/** Records today's score under the newest filing (the first score for a filing is kept) and assesses the series. */
async function trackExitRule(store, symbol, asOf, score) {
  const digest = await store.getEvidenceDigest(symbol, asOf);
  if (digest.state !== 'OK') return { state: 'NO_FILINGS', deteriorated: false, filings: 0 };
  const filed = Object.values(digest.data.facts).map(f => f.public_at).sort((a, b) => Date.parse(a) - Date.parse(b)).pop();
  await store.saveSnapshot({ kind: 'business_score', symbol, as_of: filed, payload: { score } });
  const saved = await store.query('analytics_snapshots', { eq: { kind: 'business_score', symbol } });
  if (saved.state !== 'OK') return { state: saved.state, deteriorated: false, filings: 0 };
  return assess(saved.data.sort((a, b) => Date.parse(a.as_of) - Date.parse(b.as_of)).map(r => r.payload.score));
}

module.exports = { assess, trackExitRule };
