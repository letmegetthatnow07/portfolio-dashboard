'use strict';
/**
 * Trailing-12-month cash flow from SEC XBRL company facts, matched by DATES (never by array position).
 * TTM = last full year + this year-to-date - the same year-to-date a year earlier.
 * A missing piece returns state MISSING with a reason; nothing is ever assumed to be zero.
 */
const { secGet, getCik } = require('../shared/sec');

const CONCEPTS = {
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
  revenue: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'],
};
/** Used for ANY company, only when none of the usual fields covers the period. Always reported, so it can be checked. */
const FALLBACK = { capex: ['PaymentsToAcquireOtherPropertyPlantAndEquipment'] };
const DAY = 86400000, MAX_AGE_DAYS = 200;
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const near = (a, b, tol) => Math.abs(days(a, b)) <= tol;

/** One concept's facts -> { val, end } or null. */
function ttm(entries) {
  const latest = new Map();                              // one value per period: the most recently filed
  for (const e of entries || []) {
    if (!e.start || !e.end || !Number.isFinite(e.val)) continue;
    const k = `${e.start}|${e.end}`;
    if (!latest.has(k) || latest.get(k).filed < e.filed) latest.set(k, e);
  }
  const all = [...latest.values()].map(e => ({ ...e, len: days(e.start, e.end) }));
  const annual = all.filter(e => e.len >= 350 && e.len <= 380).sort((a, b) => b.end.localeCompare(a.end))[0];
  if (!annual) return null;
  const ytd = all.filter(e => e.len < 350 && e.end > annual.end && Math.abs(days(annual.end, e.start) - 1) <= 7)
    .sort((a, b) => b.end.localeCompare(a.end))[0];
  if (!ytd) return { val: annual.val, end: annual.end, ytd: null };
  const yearBack = d => new Date(Date.parse(d) - 365 * DAY).toISOString().slice(0, 10);
  const prior = all.find(e => near(e.start, yearBack(ytd.start), 10) && near(e.end, yearBack(ytd.end), 10));
  return prior ? { val: annual.val + ytd.val - prior.val, end: ytd.end, ytd: ytd.val } : null;
}

/** Diagnostic only: names and latest dates of related fields, so a mapping gap can be fixed from evidence. Never used for scoring. */
const LOOKS_LIKE = { ocf: /OperatingActivities/, capex: /^(PaymentsTo(Acquire|Develop)|PaymentsFor(Capital|Construction))|CapitalExpenditure/, revenue: /^Revenue|^SalesRevenue/ };
function seen(gaap, name) {
  const rows = Object.entries(gaap).filter(([k]) => LOOKS_LIKE[name].test(k)).map(([k, v]) => {
    const u = (v.units?.USD || []).filter(e => e.start && e.end);
    return u.length ? { k, end: u.reduce((a, e) => (e.end > a ? e.end : a), '') } : null;
  }).filter(Boolean).sort((a, b) => b.end.localeCompare(a.end)).slice(0, 6);
  return rows.map(r => `${r.k} (to ${r.end})`).join(', ') || 'none';
}

/** companyfacts JSON -> { state, fcf, revenue, ocf, capex, periodEnd } in USD. */
function cashFlowTTM(facts, asOf) {
  const gaap = facts?.facts?.['us-gaap'];
  if (!gaap) return { state: 'MISSING', reason: 'no US-GAAP facts (common for foreign filers)' };
  const out = {};
  const newest = names => names.map(c => { const x = ttm(gaap[c]?.units?.USD); return x && { ...x, field: c }; }).filter(Boolean).sort((a, b) => b.end.localeCompare(a.end))[0];
  for (const name of ['ocf', 'revenue', 'capex']) {
    let found = newest(CONCEPTS[name]);
    if (FALLBACK[name] && !(found && near(found.end, out.ocf.end, 7))) {
      const other = newest(FALLBACK[name]);
      if (other && near(other.end, out.ocf.end, 7)) found = { ...other, fallback: true };
    }
    if (!found) return { state: 'MISSING', reason: `no usable ${name} in filings; fields seen: ${seen(gaap, name)}` };
    out[name] = found;
  }
  const { ocf, capex, revenue } = out;
  if (!near(ocf.end, capex.end, 7) || !near(ocf.end, revenue.end, 7)) return { state: 'MISSING', reason: `periods differ (cash ${ocf.end}, capex ${capex.end}, revenue ${revenue.end})` };
  if (days(ocf.end, asOf) > MAX_AGE_DAYS) return { state: 'STALE', reason: `latest period ${ocf.end}` };
  if (!(revenue.val > 0) || capex.val < 0) return { state: 'MISSING', reason: 'revenue or capex has an unexpected sign' };
  return { state: 'OK', ocf: ocf.val, capex: capex.val, fcf: ocf.val - capex.val, revenue: revenue.val, periodEnd: ocf.end, capexField: capex.field, capexFallback: !!capex.fallback, capexYtd: capex.ytd };
}

async function fetchCashFlowTTM(symbol, asOf) {
  try {
    const cik = await getCik(symbol);
    if (!cik) return { state: 'MISSING', reason: 'no SEC company number' };
    const res = await secGet(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { timeout: 20000 });
    return cashFlowTTM(res.data, asOf);
  } catch (e) {
    return { state: 'FAILED', reason: e.response?.status ? `SEC answered ${e.response.status}` : e.message };
  }
}

module.exports = { ttm, cashFlowTTM, fetchCashFlowTTM };
