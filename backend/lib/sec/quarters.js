'use strict';
/**
 * Discrete quarters from SEC period facts. Pure: no network, no clock.
 * Q1 = 3 months. Q2 = 6 months - Q1. Q3 = 9 months - 6 months. Q4 = year - 9 months.
 * Periods are matched by their start and end DATES, never by array position.
 * A missing piece gives no quarter. It is never treated as zero.
 *
 * A fact is { start, end, val, publicAt, accession }.
 */
const { periodType } = require('../evidence-store');
const DAY = 86400000;
const addDay = d => new Date(Date.parse(d) + DAY).toISOString().slice(0, 10);
const STEPS = [['HALF', 'QUARTER'], ['NINE_MONTHS', 'HALF'], ['ANNUAL', 'NINE_MONTHS']];

/** What was known at time t: per period, the value from the latest publication. Two values in one publication = disputed. */
function knownAt(facts, t) {
  const periods = new Map();
  for (const f of facts) {
    if (f.publicAt > t) continue;
    const key = `${f.start}|${f.end}`, have = periods.get(key);
    if (!have || f.publicAt > have.publicAt) periods.set(key, { ...f, disputed: false });
    else if (f.publicAt === have.publicAt && f.val !== have.val) have.disputed = true;
  }
  return [...periods.values()];
}

const differ = (a, b, tolerance) => Math.abs(a - b) > tolerance * Math.max(Math.abs(a), Math.abs(b));

/** periods -> Map(end date -> quarter). A reported quarter wins; if the subtraction disagrees it is marked disputed. */
function quartersFrom(periods, tolerance) {
  const out = new Map(), chains = new Map();
  for (const p of periods) {
    const type = periodType({ period_start: p.start, period_end: p.end });
    if (!chains.has(p.start)) chains.set(p.start, {});
    chains.get(p.start)[type] = p;
    if (type === 'QUARTER') out.set(p.end, { start: p.start, end: p.end, value: p.val, disputed: p.disputed, method: 'reported', accession: p.accession });
  }
  for (const chain of chains.values()) {
    for (const [longer, shorter] of STEPS) {
      const a = chain[longer], b = chain[shorter];
      if (!a || !b) continue;
      const value = a.val - b.val, parts = [a.val, b.val], direct = out.get(a.end), disputed = a.disputed || b.disputed;
      if (!direct) out.set(a.end, { start: addDay(b.end), end: a.end, value, disputed, method: `${longer}-${shorter}`, parts, accession: a.publicAt >= b.publicAt ? a.accession : b.accession });
      else if (differ(direct.value, value, tolerance)) direct.disputed = true;
    }
  }
  return out;
}

/**
 * Point-in-time history. series = [{ tag, facts }] in priority order; tags are never mixed inside one subtraction.
 * Returns one row each time a quarter first appears or its value changes, stamped with the time it became public.
 */
function quarterHistory(series, { disputeTolerance }) {
  const times = [...new Set(series.flatMap(s => s.facts.map(f => f.publicAt)))].sort();
  const last = new Map(), rows = [];
  for (const t of times) {
    const now = new Map();
    for (const { tag, facts } of series) {
      for (const [end, q] of quartersFrom(knownAt(facts, t), disputeTolerance)) if (!now.has(end)) now.set(end, { ...q, tag });
    }
    for (const [end, q] of now) {
      const signature = `${q.value}|${q.disputed}`;
      if (last.get(end) === signature) continue;
      last.set(end, signature);
      rows.push({ ...q, publicAt: t });
    }
  }
  return rows;
}

/** The same quarter one year earlier, found by date. null when it is not there. */
function priorYearQuarter(quarters, quarter, toleranceDays) {
  const target = Date.parse(quarter.end) - 365 * DAY;
  return quarters.find(q => Math.abs(Date.parse(q.end) - target) <= toleranceDays * DAY) || null;
}

module.exports = { knownAt, quartersFrom, quarterHistory, priorYearQuarter };
