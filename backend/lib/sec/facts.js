'use strict';
/**
 * SEC companyfacts -> rows for the financial_facts table. Pure.
 *   raw rows       concept = the SEC tag, exactly as filed (restatements kept as extra rows)
 *   'q:<name>'     discrete quarters (see quarters.js)
 *   'b:<name>'     balance-sheet values under one stable name
 * companyfacts holds only standard, company-wide facts: segment and company-specific tags are not in it.
 */
const crypto = require('crypto');
const { knownAt, quarterHistory } = require('./quarters');

const sha = parts => crypto.createHash('sha256').update(parts.join('|')).digest('hex');
const isCurrency = unit => /^[A-Z]{3}$/.test(unit);

/** Changes whenever the tag lists change, so companies already loaded are read again. */
const factRulesId = config => sha([JSON.stringify([config.quarterly, config.fallbackOnly, config.balance, config.average])]).slice(0, 12);

/**
 * A fallback tag counts only where no usual tag reports anything for an overlapping period, so the two are
 * never mixed inside one year. Where the usual tag is merely incomplete, the quarter stays missing.
 */
function onlyWhereAbsent(fallback, usual) {
  const units = {};
  for (const [unit, facts] of Object.entries(fallback.units)) {
    const taken = usual.flatMap(p => p.units[unit] || []);
    const free = facts.filter(f => !taken.some(u => u.start <= f.end && u.end >= f.start));
    if (free.length) units[unit] = free;
  }
  return { ...fallback, units };
}

/** One tag -> facts grouped by unit, each stamped with the time its filing became public. */
function read(companyfacts, name, acceptedByAccession, since) {
  const [taxonomy, tag] = name.split(':');
  const units = companyfacts?.facts?.[taxonomy]?.[tag]?.units || {};
  const out = {};
  for (const [unit, list] of Object.entries(units)) {
    const facts = list.filter(e => Number.isFinite(e.val) && e.end >= since && e.accn && e.filed).map(e => ({
      start: e.start || null, end: e.end, val: e.val, accession: e.accn, form: e.form || null,
      publicAt: acceptedByAccession.get(e.accn) || `${e.filed}T23:59:59.000Z`,   // no exact time: assume end of that day
    }));
    if (facts.length) out[unit] = facts.sort((a, b) => a.publicAt.localeCompare(b.publicAt));
  }
  return { taxonomy, tag, units: out };
}

function row(meta, concept, unit, f, extra) {
  return {
    symbol: meta.symbol, cik: meta.cik, concept, value: f.val, state: extra.disputed ? 'DISPUTED' : 'OK',
    source: extra.source, accession: f.accession, period_start: f.start, period_end: f.end, public_at: f.publicAt,
    retrieved_at: meta.retrievedAt, unit, currency: isCurrency(unit) ? unit : null, scale: 1,
    accounting_basis: extra.taxonomy, taxonomy: extra.taxonomy, form: f.form || null,
    hash: sha([meta.symbol, meta.cik, concept, unit, f.start, f.end, f.val, f.accession]),
    reason: extra.reason || null,
  };
}

/** Raw values of one tag: a row when a period first appears and again only if its value changes. */
function rawRows(meta, parsed, unit, facts) {
  const last = new Map(), rows = [], clash = new Map();
  for (const f of facts) {
    const k = `${f.start}|${f.end}|${f.accession}`;
    if (!clash.has(k)) clash.set(k, new Set());
    clash.get(k).add(f.val);
  }
  for (const f of facts) {
    const period = `${f.start}|${f.end}`;
    const disputed = clash.get(`${period}|${f.accession}`).size > 1;
    if (!disputed && last.get(period) === f.val) continue;
    last.set(period, f.val);
    rows.push(row(meta, parsed.tag, unit, f, { source: 'sec', taxonomy: parsed.taxonomy, disputed, reason: disputed ? 'two values in one filing' : null }));
  }
  return rows;
}

function factRows({ companyfacts, symbol, cik, acceptedByAccession, asOf, config }) {
  const meta = { symbol, cik, retrievedAt: asOf };
  const since = `${Number(asOf.slice(0, 4)) - config.factYears}${asOf.slice(4, 10)}`;
  const rows = new Map();
  const add = r => rows.set(r.hash, r);

  for (const group of ['quarterly', 'balance', 'average']) {
    for (const [name, tags] of Object.entries(config[group])) {
      const usual = tags.map(t => read(companyfacts, t, acceptedByAccession, since));
      const spare = (group === 'quarterly' && config.fallbackOnly?.[name]) || [];
      const parsed = [...usual, ...spare.map(t => onlyWhereAbsent(read(companyfacts, t, acceptedByAccession, since), usual))];
      for (const p of parsed) for (const [unit, facts] of Object.entries(p.units)) rawRows(meta, p, unit, facts).forEach(add);
      if (group === 'average') continue;                                  // averages cannot be subtracted or re-labelled

      for (const unit of new Set(parsed.flatMap(p => Object.keys(p.units)))) {
        const series = parsed.filter(p => p.units[unit]).map(p => ({ tag: `${p.taxonomy}:${p.tag}`, facts: p.units[unit] }));
        if (group === 'quarterly') {
          for (const q of quarterHistory(series, config)) {
            add(row(meta, `q:${name}`, unit, { start: q.start, end: q.end, val: q.value, accession: q.accession, publicAt: q.publicAt },
              { source: 'sec-derived', taxonomy: q.tag.split(':')[0], disputed: q.disputed, reason: `tag=${q.tag}; method=${q.method}${q.parts ? ` (${q.parts[0]} minus ${q.parts[1]})` : ''}` }));
          }
        } else {
          const last = new Map();
          for (const t of [...new Set(series.flatMap(s => s.facts.map(f => f.publicAt)))].sort()) {
            const now = new Map();
            for (const s of series) for (const f of knownAt(s.facts, t)) if (!now.has(f.end)) now.set(f.end, { ...f, tag: s.tag });
            for (const [end, f] of now) {
              const signature = `${f.val}|${f.disputed}`;
              if (last.get(end) === signature) continue;
              last.set(end, signature);
              add(row(meta, `b:${name}`, unit, { ...f, start: null, publicAt: t },
                { source: 'sec-derived', taxonomy: f.tag.split(':')[0], disputed: f.disputed, reason: `tag=${f.tag}` }));
            }
          }
        }
      }
    }
  }
  return [...rows.values()];
}

module.exports = { factRows, factRulesId };
