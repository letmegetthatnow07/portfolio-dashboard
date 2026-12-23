'use strict';
/**
 * Read/write access to the Stage 0 tables. Every call returns { state, data, reason } and never throws.
 * A run whose required write failed is INCOMPLETE and must publish no definitive signal or prediction.
 */
const { redact } = require('./provider');

const PAGE = 1000;
const ok = data => ({ state: 'OK', data, reason: null });
const missing = reason => ({ state: 'MISSING', data: null, reason });
const failed = reason => ({ state: 'FAILED', data: null, reason: redact(reason) });

/** Length of a fact's period. Balance-sheet values have no start date (INSTANT). */
function periodType({ period_start: from, period_end: to }) {
  if (!from) return 'INSTANT';
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  if (days >= 75 && days <= 105) return 'QUARTER';
  if (days >= 165 && days <= 200) return 'HALF';
  if (days >= 255 && days <= 290) return 'NINE_MONTHS';
  if (days >= 340 && days <= 380) return 'ANNUAL';
  return 'OTHER';
}

function client() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) return null;
  const { createClient } = require('@supabase/supabase-js');
  return createClient(url, key, { realtime: { transport: require('ws') } });
}

function createStore(sb = client()) {
  async function guard(fn) {
    if (!sb) return failed('Supabase not configured');
    try { return await fn(); } catch (e) { return failed(e.message); }
  }
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  async function all(build, orderBy = ['id']) {
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      let q = build();
      for (const col of orderBy) q = q.order(col, { ascending: true });
      const data = must(await q.range(from, from + PAGE - 1));
      rows.push(...(data || []));
      if (!data || data.length < PAGE) return rows;
    }
  }

  const insert = (table, rows, onConflict) => guard(async () => {
    if (!onConflict) return failed('onConflict is required so a re-run cannot duplicate rows');
    if (!rows.length) return ok(0);
    must(await sb.from(table).upsert(rows, { onConflict, ignoreDuplicates: true }));
    return ok(rows.length);
  });

  /** Plain filtered read, all pages. orderBy must be a unique key of the table (most tables: id). */
  const query = (table, { eq = {}, lte = {}, gte = {}, orderBy = ['id'] } = {}) => guard(async () => {
    const rows = await all(() => {
      let q = sb.from(table).select('*');
      for (const [op, filters] of Object.entries({ eq, lte, gte })) for (const [col, val] of Object.entries(filters)) q = q[op](col, val);
      return q;
    }, orderBy);
    return rows.length ? ok(rows) : missing(`no rows in ${table}`);
  });

  /**
   * Latest fact per concept, period length and unit that was public by asOf and is not quarantined.
   * A quarter is never overwritten by a year-to-date or annual figure; dimensional (segment) facts are left out.
   * Keys look like "Revenue|QUARTER|USD". Each row keeps its own state: the caller must still check it.
   */
  const getEvidenceDigest = (symbol, asOf) => guard(async () => {
    if (!Number.isFinite(Date.parse(asOf))) return failed('asOf is required');
    const rows = await all(() => sb.from('financial_facts').select('*').eq('symbol', symbol).lte('public_at', asOf));
    const held = await all(() => sb.from('data_quarantine').select('id,record_ref').eq('table_name', 'financial_facts').is('released_at', null));
    const bad = new Set(held.map(r => r.record_ref));
    const facts = {};
    const newer = (a, b) => (a.period_end || '').localeCompare(b.period_end || '') || Date.parse(a.public_at) - Date.parse(b.public_at);
    for (const r of rows) {
      if (bad.has(r.hash) || (r.dimensions && Object.keys(r.dimensions).length)) continue;
      const key = `${r.concept}|${periodType(r)}|${r.unit || ''}`;
      if (!facts[key] || newer(r, facts[key]) > 0) facts[key] = r;
    }
    return Object.keys(facts).length ? ok({ symbol, asOf, facts }) : missing('no facts stored');
  });

  /** Open-market buys (code P) and sells (S). Unpriced rows are counted, never valued at 0. */
  const getInsiderSummary = (symbol, asOf, days = 90) => guard(async () => {
    const end = Date.parse(asOf);
    if (!Number.isFinite(end)) return failed('asOf is required');
    const from = new Date(end - days * 86400000).toISOString().slice(0, 10);
    const rows = await all(() => sb.from('insider_transactions').select('*').eq('symbol', symbol)
      .gte('transaction_date', from).lte('public_at', asOf).in('code', ['P', 'S']));
    if (!rows.length) return missing('no insider transactions stored for the window');
    const out = { symbol, asOf, days, buys: 0, sells: 0, buyValue: null, sellValue: null, unpriced: 0 };
    for (const r of rows) {
      const side = r.code === 'P' ? 'buy' : 'sell';
      out[`${side}s`]++;
      if (r.shares == null || r.price == null) { out.unpriced++; continue; }
      out[`${side}Value`] = (out[`${side}Value`] ?? 0) + Number(r.shares) * Number(r.price);
    }
    return ok(out);
  });

  const saveSnapshot = row => insert('analytics_snapshots', [row], 'kind,symbol,as_of');
  const setFlag = (flag, value, setBy) => guard(async () => { must(await sb.from('system_flags').insert({ flag, value, set_by: setBy })); return ok(true); });
  const getFlag = flag => guard(async () => {
    const data = must(await sb.from('system_flags').select('value,set_by,created_at').eq('flag', flag).order('id', { ascending: false }).limit(1));
    return data?.length ? ok(data[0]) : missing('flag never set');
  });

  async function startRun(job) {
    const started = await guard(async () => ok(must(await sb.from('job_runs').insert({ job }).select('id').single()).id));
    const problems = started.state === 'OK' ? [] : [`job_runs: ${started.reason}`];
    return {
      require(result, label) { if (result.state !== 'OK') problems.push(`${label}: ${result.reason}`); return result; },
      canPublish: () => problems.length === 0,
      async finish() {
        const status = problems.length ? 'INCOMPLETE' : 'COMPLETE';
        if (started.state !== 'OK') return { status, problems };
        const saved = await guard(async () => { must(await sb.from('job_runs').update({ status, finished_at: new Date().toISOString(), detail: { problems } }).eq('id', started.data)); return ok(true); });
        return { status: saved.state === 'OK' ? status : 'INCOMPLETE', problems };
      },
    };
  }

  const reserve = async ({ provider, windowStart, n, cap }) => {
    if (!sb) throw new Error('Supabase not configured');
    return must(await sb.rpc('reserve_calls', { p_provider: provider, p_window_start: windowStart, p_n: n, p_cap: cap })) === true;
  };

  return { insert, query, getEvidenceDigest, getInsiderSummary, saveSnapshot, setFlag, getFlag, startRun, reserve };
}

module.exports = { createStore, client, periodType };
