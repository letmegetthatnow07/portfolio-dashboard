'use strict';
/**
 * Comparison group built from SEC data, with no company names in the code:
 * every filer with the SAME 4-digit industry code that reported the SAME calendar quarter, minus the company itself.
 * One entry per SEC company number, so share classes cannot count twice. Never widened to get a nicer answer.
 */
const { secGet } = require('../shared/sec');
const { PARAMS } = require('../shared/params');
const REVENUE = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'];
const DAY = 86400000, PAGE = 100, MAX_PAGES = 100;

/** Calendar quarters Q1-Q3 (Q4 is rarely filed on its own) that ended at least 45 days ago, newest first. */
function recentQuarters(asOf) {
  const out = [], year = Number(asOf.slice(0, 4));
  for (let y = year; y >= year - 1; y--) for (const [q, end] of [[3, '09-30'], [2, '06-30'], [1, '03-31']]) {
    if (Date.parse(asOf) - Date.parse(`${y}-${end}`) >= 45 * DAY) out.push({ year: y, q });
  }
  return out.slice(0, 3);
}

/** CIKs of every filer with this SIC code. */
async function companiesBySic(sic, get = secGet) {
  const all = new Set();
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&SIC=${Number(sic)}&owner=include&count=${PAGE}&start=${page * PAGE}&output=atom`;
    const xml = String((await get(url, { timeout: 20000, responseType: 'text' })).data);
    const before = all.size;
    for (const m of xml.matchAll(/<cik>\s*0*(\d+)\s*<\/cik>/gi)) all.add(Number(m[1]));
    if (all.size === before) return all;
  }
  throw new Error('industry list did not end: refusing a partial group');
}

async function frame(concept, period, get) {
  try {
    const res = await get(`https://data.sec.gov/api/xbrl/frames/us-gaap/${concept}/USD/${period}.json`, { timeout: 60000 });
    return new Map((res.data?.data || []).map(r => [Number(r.cik), r.val]));
  } catch (e) {
    if (e.response?.status === 404) return new Map();             // nobody used this field that quarter
    throw e;
  }
}

const quantile = (sorted, p) => { const i = (sorted.length - 1) * p, lo = Math.floor(i); return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo); };
const summary = (values, own) => {
  const s = [...values].sort((a, b) => a - b);
  return { count: s.length, q1: quantile(s, 0.25), median: quantile(s, 0.5), q3: quantile(s, 0.75), own: own ?? null,
    percentile: own == null ? null : Math.round(100 * s.filter(v => v < own).length / s.length) };
};

/** Same-quarter year-on-year revenue growth and gross margin against the group. */
async function peerComparison({ cik, sic, asOf }, { get = secGet, minPeers = PARAMS.peers.minPeers, cache = new Map() } = {}) {
  if (!Number(sic)) return { state: 'UNKNOWN', reason: 'no industry code' };
  const once = (key, fn) => { if (!cache.has(key)) cache.set(key, fn()); return cache.get(key); };
  const members = await once(`sic:${sic}`, () => companiesBySic(sic, get));
  if (!members.size) return { state: 'UNKNOWN', reason: 'the SEC industry list came back empty' };
  const own = Number(cik);
  let last = { state: 'INSUFFICIENT_PEERS', count: 0 };
  for (const { year, q } of recentQuarters(asOf)) {
    const now = `CY${year}Q${q}`, then = `CY${year - 1}Q${q}`;
    const growth = new Map(), margin = new Map();
    for (const concept of REVENUE) {                              // same field in both quarters for any one company
      const a = await once(`${concept}:${now}`, () => frame(concept, now, get));
      const b = await once(`${concept}:${then}`, () => frame(concept, then, get));
      const gp = await once(`GrossProfit:${now}`, () => frame('GrossProfit', now, get));
      for (const [c, v] of a) {
        if (growth.has(c) || !(c === own || members.has(c)) || !(v > 0) || !(b.get(c) > 0)) continue;
        growth.set(c, v / b.get(c) - 1);
        if (gp.has(c)) margin.set(c, gp.get(c) / v);
      }
    }
    const others = map => [...map].filter(([c]) => c !== own).map(([, v]) => v);
    const g = others(growth);
    if (g.length < minPeers) { if (g.length > last.count) last = { state: 'INSUFFICIENT_PEERS', count: g.length, quarter: now }; continue; }
    const m = others(margin);
    return { state: 'OK', quarter: now, listed: members.size, growth: summary(g, growth.get(own)), margin: m.length >= minPeers ? summary(m, margin.get(own)) : null };
  }
  return { ...last, reason: `fewer than ${minPeers} other companies with matching figures` };
}

module.exports = { recentQuarters, companiesBySic, peerComparison };
