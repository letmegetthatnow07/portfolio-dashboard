'use strict';
/**
 * Comparison group built from SEC data, with no company names in the code:
 * every filer with the SAME 4-digit industry code that reported the SAME calendar quarter, minus the company itself.
 * One entry per SEC company number, so share classes cannot count twice. Never widened to get a nicer answer.
 */
const { secGet } = require('../shared/sec');
const { PARAMS } = require('../shared/params');
const { COST } = require('./evidence');          // same gross-margin definition as the company's own figure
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
    return new Map((res.data?.data || []).map(r => [Number(r.cik), { val: r.val, end: r.end }]));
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
    const growth = new Map(), margin = new Map(), size = new Map(), fields = {};
    const load = (concept, period) => once(`${concept}:${period}`, () => frame(concept, period, get));
    for (const concept of REVENUE) {                              // same field in both quarters for any one company
      const a = await load(concept, now), b = await load(concept, then);
      const gp = await load('GrossProfit', now), costs = [];
      for (const c of COST) costs.push(await load(c, now));
      for (const [c, v] of a) {
        const before = b.get(c);
        if (growth.has(c) || !(c === own || members.has(c)) || !(v.val > 0) || !(before?.val > 0)) continue;
        if (v.end && before.end && Math.abs((Date.parse(v.end) - Date.parse(before.end)) / DAY - 365) > 20) continue;   // not the same quarter
        growth.set(c, v.val / before.val - 1); size.set(c, v.val); fields[concept] = (fields[concept] || 0) + 1;
        const matched = x => x && (!x.end || !v.end || x.end === v.end);
        if (matched(gp.get(c))) margin.set(c, gp.get(c).val / v.val);
        else { const cost = costs.map(m => m.get(c)).find(matched); if (cost) margin.set(c, (v.val - cost.val) / v.val); }
      }
    }
    const others = map => [...map].filter(([c]) => c !== own).map(([, v]) => v);
    const g = others(growth);
    if (g.length < minPeers) { if (g.length > last.count) last = { state: 'INSUFFICIENT_PEERS', count: g.length, quarter: now }; continue; }
    const m = others(margin);
    // Size context without a cut-off: the half of the group (by quarter revenue) that the company itself belongs to.
    let sameSize = null;
    if (size.has(own)) {
      const sizes = others(size).sort((x, y) => x - y), middle = quantile(sizes, 0.5), big = size.get(own) >= middle;
      const half = map => [...map].filter(([c]) => c !== own && (size.get(c) >= middle) === big).map(([, v]) => v);
      const hg = half(growth), hm = half(margin);
      if (hg.length >= minPeers) sameSize = { half: big ? 'larger' : 'smaller', growth: summary(hg, growth.get(own)), margin: hm.length >= minPeers ? summary(hm, margin.get(own)) : null };
    }
    return { state: 'OK', quarter: now, listed: members.size, fields, sameSize, growth: summary(g, growth.get(own)), margin: m.length >= minPeers ? summary(m, margin.get(own)) : null };
  }
  return { ...last, reason: `fewer than ${minPeers} other companies with matching figures` };
}

module.exports = { recentQuarters, companiesBySic, peerComparison };
