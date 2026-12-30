'use strict';
/**
 * Cash-flow figures and warning flags from the filed quarters in financial_facts ('q:' flows, 'b:' balances).
 * Read only, through the store. No row, a disputed row or a quarantined row means missing, never zero.
 */
const { PARAMS } = require('./shared/params');

const DAY = 86400000;
const gap = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;

/** Newest publication per period end for one concept and unit -> Map(end -> value). A disputed period is left out. */
function series(rows, concept, unit) {
  const latest = new Map();
  for (const r of rows) {
    if (r.concept !== concept || r.unit !== unit || !r.period_end) continue;
    const have = latest.get(r.period_end), t = Date.parse(r.public_at), v = Number(r.value);
    const bad = r.state !== 'OK' || r.value === null || !Number.isFinite(v);
    if (!have || t > have.t) latest.set(r.period_end, { t, v, bad });
    else if (t === have.t && (bad || v !== have.v)) have.bad = true;
  }
  const out = new Map([...latest].filter(([, x]) => !x.bad).map(([end, x]) => [end, x.v]));
  out.disputed = [...latest].filter(([, x]) => x.bad).map(([end]) => end);
  return out;
}

function trailingYear(flows, end) {
  const [min, max] = PARAMS.layer1.SEC_FIGURES.quarterGapDays;
  const ends = [...flows.ocf.keys()].filter(e => e <= end).sort().slice(-4);
  const miss = (code, reason) => ({ state: 'MISSING', code, reason });
  // a disputed period inside the year is the cause, not the hole it leaves
  const from = new Date(Date.parse(end) - 3 * max * DAY).toISOString().slice(0, 10);
  if (Object.values(flows).slice(0, 3).some(m => m.disputed.some(e => e >= from))) return miss('DISPUTED', 'a quarter in the year is disputed');
  if (ends.length < 4 || ends.some((e, i) => i && !(gap(ends[i - 1], e) >= min && gap(ends[i - 1], e) <= max))) return miss('MISSING_QUARTERS', 'four consecutive quarters are not stored');
  if (ends.some(e => !flows.capex.has(e) || !flows.revenue.has(e))) return miss('MISSING_CAPEX_OR_REVENUE', 'capex or revenue is missing for a quarter');
  const add = m => ends.reduce((s, e) => s + m.get(e), 0);
  const ocf = add(flows.ocf), capex = add(flows.capex), revenue = add(flows.revenue);
  if (!(revenue > 0) || capex < 0) return miss('UNEXPECTED_SIGN', 'revenue or capex has an unexpected sign');
  return { state: 'OK', code: 'OK', ocf, capex, fcf: ocf - capex, revenue, periodEnd: end };
}

/** Rows of one filed share tag, in shares. Tags are never mixed: a cover-page count and a balance-sheet count differ. */
function tagCounts(rows, tag) {
  return series(rows.filter(r => r.concept === tag), tag, 'shares');
}

/**
 * Year-on-year change in shares outstanding from filed counts, each tag against itself.
 * null = missing, stale, or the two tags disagree. A split is still in the number: see sharesNetOfSplits.
 */
function sharesChange(rows, asOf) {
  return shareHistory(rows, asOf).change;
}

/** { change, reason }: reason is 'missing', 'stale' or 'conflict' when there is no change to use. */
function shareHistory(rows, asOf) {
  const P = PARAMS.layer1.SEC_FIGURES, found = [];
  let stale = false;
  for (const tag of P.shareTags) {
    const counts = tagCounts(rows, tag);
    const end = [...counts.keys()].sort().pop();
    if (!end) continue;
    if (gap(end, asOf) > P.maxAgeDays) { stale = true; continue; }
    const prior = [...counts.keys()].filter(e => Math.abs(gap(e, end) - 365) <= P.sharesToleranceDays)
      .sort((a, b) => Math.abs(gap(a, end) - 365) - Math.abs(gap(b, end) - 365))[0];
    if (!prior || !(counts.get(prior) > 0) || !(counts.get(end) > 0)) continue;
    found.push({ tag, from: prior, to: end, pct: +(100 * (counts.get(end) / counts.get(prior) - 1)).toFixed(2) });
  }
  const none = reason => ({ change: null, reason });
  if (!found.length) return none(stale ? 'stale' : 'missing');
  if (found.some(f => Math.abs(f.pct - found[0].pct) > P.shareTagAgreePoints)) return none('conflict');
  return { change: found.sort((a, b) => b.to.localeCompare(a.to))[0], reason: null };
}

/** The newest filed share count, from either tag. */
function latestShareCount(rows, asOf) {
  const P = PARAMS.layer1.SEC_FIGURES;
  const all = P.shareTags.flatMap(tag => [...tagCounts(rows, tag)].map(([end, value]) => ({ tag, end, value })));
  const end = all.map(c => c.end).sort().pop();
  if (!end || gap(end, asOf) > P.maxAgeDays) return null;
  const same = all.filter(c => c.end === end && c.value > 0);   // in the order of params shareTags
  if (!same.length) return null;
  const values = same.map(c => c.value);
  // two tags, one date, different numbers: neither is trusted
  if (100 * (Math.max(...values) / Math.min(...values) - 1) > P.shareCountAgreePct) return null;
  return same[0];
}

/** The provider's current count (millions), only when it agrees with the filed count. Otherwise unknown. */
function verifiedShares(profileMillions, filed) {
  if (!(profileMillions > 0) || !filed) return null;
  const off = Math.abs(profileMillions * 1e6 / filed.value - 1) * 100;
  return off <= PARAMS.layer1.SEC_FIGURES.profileShareAgreePct ? profileMillions : null;
}

/** The change with stock splits taken out. null when splits are unknown, or what remains is still too large to trust. */
function sharesNetOfSplits(shares, splits) {
  if (!shares || !Array.isArray(splits)) return null;
  const ratio = splits.reduce((r, x) => (x.split_from > 0 && x.split_to > 0 ? r * (x.split_to / x.split_from) : r), 1);
  const pct = 100 * ((1 + shares.pct / 100) / ratio - 1);
  return Math.abs(pct) > PARAMS.layer1.SEC_FIGURES.sharesSplitSuspectPct ? null : +pct.toFixed(2);
}

/** The fields the engine stores. One percentage gives both shares_yoy_pct and dilution_flag. */
function shareFields(filed, splits) {
  const DP = PARAMS.layer1.DILUTION_PCT;
  const pct = filed?.shares ? sharesNetOfSplits(filed.shares, splits) : null;
  return {
    sharesYoYPct: pct,
    dilutionFlag: pct == null ? null : pct > DP.heavyAbove ? 'heavy' : pct > DP.watchAbove ? 'watch' : pct < DP.buybackBelow ? 'buyback' : null,
  };
}

function none(reason, code = 'NO_QUARTERS') {
  return { shares: null, sharesReason: 'missing', shareCount: null, state: 'MISSING', reason, quarterEnd: null, unit: null, ocf: null, capex: null, netIncome: null,
    capexException: false, earningsQualityFlag: null, debtMaturityFlag: null, ttm: { state: 'MISSING', code, reason } };
}

/** rows: financial_facts rows already limited to what was public by asOf. */
function figures(rows, asOf) {
  return { ...quarterFigures(rows, asOf), shares: sharesChange(rows, asOf), sharesReason: shareHistory(rows, asOf).reason, shareCount: latestShareCount(rows, asOf) };
}

function quarterFigures(rows, asOf) {
  const P = PARAMS.layer1.SEC_FIGURES;
  const newest = rows.filter(r => r.concept === 'q:ocf' && r.period_end).sort((a, b) => a.period_end.localeCompare(b.period_end) || Date.parse(a.public_at) - Date.parse(b.public_at)).pop();
  if (!newest) return none('no filed quarters stored');
  const unit = newest.unit;
  const flows = Object.fromEntries(['ocf', 'capex', 'revenue', 'netIncome'].map(n => [n, series(rows, `q:${n}`, unit)]));
  const end = [...flows.ocf.keys()].sort().pop();
  if (!end) return none('the filed quarters are disputed', 'DISPUTED');
  if (gap(end, asOf) > P.maxAgeDays) return none(`latest filed quarter ${end} is too old`, 'STALE');

  const ocf = flows.ocf.get(end), capex = flows.capex.get(end) ?? null, netIncome = flows.netIncome.get(end) ?? null;
  // same quarter a year earlier, found by date
  const prior = [...flows.capex.keys()].find(e => Math.abs(gap(e, end) - 365) <= P.priorYearToleranceDays);
  const before = prior ? flows.capex.get(prior) : null;
  const capexException = capex != null && before > 0 && ocf > 0 && (capex - before) / before > P.capexExceptionGrowth;

  let earningsQualityFlag = null;
  if (netIncome > 0) earningsQualityFlag = ocf < 0 ? 'risk' : ocf > netIncome * P.strongCashMultiple ? 'strong' : null;

  // both balances from the same date; unknown stays unknown
  const near = series(rows, 'b:debtCurrent', unit), far = series(rows, 'b:debtNoncurrent', unit);
  const at = [...near.keys()].filter(e => far.has(e)).sort().pop();
  let debtMaturityFlag = null;
  if (at && gap(at, asOf) <= P.maxAgeDays && near.get(at) + far.get(at) > 0) {
    const share = near.get(at) / (near.get(at) + far.get(at));
    debtMaturityFlag = share > P.maturityWallShare ? 'wall' : share > P.maturityWatchShare ? 'watch' : null;
  }

  // the provider's market value is in dollars, so a trailing year in another currency cannot be compared with it
  const ttm = unit === 'USD' ? trailingYear(flows, end) : { state: 'MISSING', code: 'NOT_USD', reason: `filed in ${unit}, not USD` };
  return { state: 'OK', reason: null, quarterEnd: end, unit, ocf, capex, netIncome, capexException, earningsQualityFlag, debtMaturityFlag, ttm };
}

async function readSecFigures(store, symbol, asOf) {
  const [facts, held] = await Promise.all([
    store.query('financial_facts', { eq: { symbol }, lte: { public_at: asOf } }),
    store.query('data_quarantine', { eq: { table_name: 'financial_facts' } }),
  ]);
  if (facts.state === 'FAILED') return none(facts.reason || 'the filed rows could not be read', 'READ_FAILED');
  if (facts.state !== 'OK') return none('no filed quarters stored');
  if (held.state === 'FAILED') return none('the quarantine list could not be read', 'READ_FAILED');
  const bad = new Set((held.data || []).filter(r => !r.released_at).map(r => r.record_ref));
  return figures(facts.data.filter(r => !bad.has(r.hash)), asOf);
}

module.exports = { figures, readSecFigures, series, sharesNetOfSplits, shareFields, verifiedShares };
