'use strict';
/**
 * Runs before the SEC load (same concurrency group, so nothing else is writing research rows):
 *   1. once: copy the research tables to Neon, check the counts, then point every reader at Neon
 *   2. keep the stock memory in step with the live portfolio and watchlist
 *   3. delete bulky data of names removed for longer than the grace period and never held
 *   4. report how full both databases are
 * The log is public, so it prints counts only.
 */
const config = require('../lib/research/config.json');
const { createStore, client } = require('../lib/evidence-store');
const { neonAdapter } = require('../lib/research/neon');
const { plan, decide } = require('../lib/research/registry');
const { report } = require('../lib/research/limits');
const { redact } = require('../lib/provider');

const must = (r, label) => { if (r.state === 'FAILED') throw new Error(`${label}: ${r.reason}`); return r.data || []; };

/** A row's natural identity: the columns that make it unique. */
const identity = (table, row) => JSON.stringify(config.conflict[table].split(',').map(c => row[c.trim()]));

/** Copy, verify every row, switch. Any failure leaves Supabase as the home. Supabase rows are left in place. */
async function moveResearch({ store, neon }) {
  const flag = await store.getFlag('research_store');
  if (flag.state === 'FAILED') throw new Error(`flags: ${flag.reason}`);
  if (flag.data?.value === 'neon') return { moved: false };
  await neon.ensureSchema();
  const counts = {};
  for (const table of config.tables) {
    const rows = must(await store.query(table), table).map(({ id, ...row }) => row);
    for (let i = 0; i < rows.length; i += config.batchSize) await neon.insert(table, rows.slice(i, i + config.batchSize), config.conflict[table]);
    const there = new Set((await neon.select(table)).map(r => identity(table, r)));
    const missing = rows.filter(r => !there.has(identity(table, r))).length;
    if (missing) throw new Error(`${table}: ${missing} of ${rows.length} rows are not on Neon; not switching`);
    counts[table] = rows.length;
  }
  must(await store.setFlag('research_store', 'neon', 'storage-maintenance'), 'switch');
  return { moved: true, counts };
}

/** Every symbol the permanent history shows was held. A failed read stops the whole job. */
async function pastHoldings(store) {
  const [days, screens, trades] = [
    must(await store.query('daily_metrics', { orderBy: ['date', 'symbol'] }), 'daily_metrics'),
    must(await store.query('multibagger_results', { eq: { held: true } }), 'multibagger_results'),
    must(await store.query('portfolio_transactions'), 'portfolio_transactions'),
  ];
  return [...new Set([...days, ...screens, ...trades].map(r => r.symbol).filter(Boolean))];
}

async function syncRegistry({ store, lists, past, now }) {
  const rows = must(await store.query('stock_registry'), 'stock_registry');
  const p = plan({ rows, ...lists, past, now });
  // jobs first: if the registry write then fails, the next run queues a harmless duplicate instead of losing one
  if (p.jobs.length) must(await store.insert('cleanup_jobs', p.jobs, 'symbol,due_at'), 'cleanup_jobs');
  for (const symbol of p.cancel) must(await store.update('cleanup_jobs', { symbol, status: 'PENDING' }, { status: 'CANCELLED' }), 'cancel');
  must(await store.upsert('stock_registry', p.save, 'symbol'), 'stock_registry');
  return { stocks: p.save.length, queued: p.jobs.length, cancelled: p.cancel.length, heldBack: p.heldBack };
}

async function runCleanup({ store, lists, past, now }) {
  const registry = new Map(must(await store.query('stock_registry'), 'stock_registry').map(r => [r.symbol, r]));
  const jobs = [];
  for (const status of ['PENDING', 'FAILED']) jobs.push(...must(await store.query('cleanup_jobs', { eq: { status }, lte: { due_at: new Date(now).toISOString() } }), 'cleanup_jobs'));
  const done = { deleted: 0, protected: 0, cancelled: 0, failed: 0 };
  for (const job of jobs) {
    const action = decide(registry.get(job.symbol), { ...lists, past });
    let status = action, detail = null;
    if (action === 'DELETE') {
      try {
        const s = job.symbol;
        detail = {};
        for (const [table, eq] of [['financial_facts', { symbol: s }], ['insider_transactions', { symbol: s }], ['source_documents', { symbol: s, source: 'sec' }], ['etf_holdings', { etf_symbol: s }]]) {
          const r = await store.remove(table, eq);
          if (r.state !== 'OK') throw new Error(`${table}: ${r.reason}`);
          detail[table] = r.data;
        }
        // so no reader takes the now-empty history as complete
        must(await store.saveSnapshot({ kind: 'sec_ingest_status', symbol: s, as_of: new Date(now).toISOString(), payload: { state: 'MISSING', insidersComplete: false, removed: true } }), 'status');
        status = 'DONE';
      } catch (e) { status = 'FAILED'; detail = { error: redact(e.message) }; }
    }
    must(await store.update('cleanup_jobs', { id: job.id }, { status, detail, finished_at: new Date(now).toISOString() }), 'job');
    done[status === 'DONE' ? 'deleted' : status.toLowerCase()]++;
  }
  return done;
}

/** null when either list is missing: a missing list is a fault, never "everything was removed". */
async function liveLists() {
  const { createClient } = require('redis');
  const redis = createClient({ url: process.env.REDIS_URL });
  await redis.connect();
  try {
    const [p, w] = [await redis.get('portfolio'), await redis.get('watchlist')];
    if (!p || !w) return null;
    return { held: (JSON.parse(p).stocks || []).map(s => s.symbol), watched: (JSON.parse(w).entries || []).map(s => s.symbol) };
  } finally { await redis.quit(); }
}

async function main() {
  const neon = neonAdapter();
  if (process.argv.includes('--check')) {
    if (!neon) throw new Error('add the secret NEON_DATABASE_URL');
    await neon.ensureSchema();
    console.log(`Neon connected and tables ready. ${report({ home: 'neon', neon: await neon.bytes(), supabase: null }).lines[1]}`);
    return;
  }
  if (!client()) throw new Error('Supabase is not configured');
  const store = createStore();
  if (neon) console.log(`Research data: ${JSON.stringify(await moveResearch({ store, neon }))}`);
  else console.log('No NEON_DATABASE_URL: research data stays where it is.');

  const lists = await liveLists();
  const registry = await store.query('stock_registry');
  if (registry.state === 'FAILED') console.log('Stock memory is not set up yet (approve the database migration).');
  else if (!lists) console.log('Portfolio or watchlist could not be read: stock memory and cleanup skipped.');
  else {
    const past = await pastHoldings(store), now = Date.now();
    console.log(`Stock memory: ${JSON.stringify(await syncRegistry({ store, lists, past, now }))}`);
    console.log(`Cleanup: ${JSON.stringify(await runCleanup({ store, lists, past, now }))}`);
  }

  const size = await store.usage();
  if (size.state !== 'OK') throw new Error(`sizes: ${size.reason}`);
  const r = report(size.data);
  console.log(r.lines.join('\n'));
  if (r.critical) throw new Error('a database is almost full');
}

if (require.main === module) main().catch(e => { console.error(`Storage upkeep failed: ${redact(e.message)}`); process.exit(1); });

module.exports = { moveResearch, syncRegistry, runCleanup, pastHoldings };
