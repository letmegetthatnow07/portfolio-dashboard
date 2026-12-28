'use strict';
/** Routing between the two databases, stock memory and cleanup. No network. */
const { createStore } = require('../lib/evidence-store');
const { plan, decide } = require('../lib/research/registry');
const { report } = require('../lib/research/limits');
const { adapter, connectionString } = require('../lib/research/neon');
const { runCleanup, moveResearch } = require('../scripts/storage-maintenance');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

/** A tiny Supabase: a flag and a record of which tables were touched. */
function fakeSupabase(flag, touched = []) {
  return { from(table) {
    let data = [];
    if (table === 'system_flags') data = flag.value ? [{ value: flag.value }] : [];
    else touched.push(table);
    const q = { data, error: flag.broken && table === 'system_flags' ? { message: 'down' } : null };
    for (const m of ['select', 'eq', 'order', 'limit', 'lte', 'gte', 'in', 'range', 'is']) q[m] = () => q;
    q.upsert = async () => ({ error: null });
    q.insert = async r => { if (table === 'system_flags') flag.value = r.value; return { error: null }; };
    return q;
  } };
}
const fakeNeon = log => ({ insert: async tb => log.push(['insert', tb]), select: async tb => { log.push(['select', tb]); return []; }, remove: async () => 1, bytes: async () => 1 });
const NOW = Date.parse('2027-01-01T00:00:00Z');
const row = (symbol, extra) => ({ symbol, status: 'ACTIVE', ever_held: false, times_added: 1, ...extra });

(async () => {
  let touched = [], log = [];
  await createStore(fakeSupabase({}, touched), fakeNeon(log)).query('financial_facts');
  t(touched.includes('financial_facts') && !log.length, 'before the switch, Supabase answers');
  touched = []; log = [];
  const after = createStore(fakeSupabase({ value: 'neon' }, touched), fakeNeon(log));
  await after.query('financial_facts'); await after.query('daily_metrics');
  t(log.length === 1 && !touched.includes('financial_facts') && touched.includes('daily_metrics'), 'after it, only research tables go to Neon', { touched, log });
  const lost = await createStore(fakeSupabase({ value: 'neon' }), null).query('financial_facts');
  t(lost.state === 'FAILED', 'on Neon with no secret: failed, never the stale copy', lost);
  t((await createStore(fakeSupabase({ broken: true }), null).query('financial_facts')).state === 'FAILED', 'unreadable flag: failed, not guessed');
  const flag = {}; touched = []; log = [];
  const same = createStore(fakeSupabase(flag, touched), fakeNeon(log));
  await same.query('financial_facts'); await same.setFlag('research_store', 'neon', 'test'); await same.query('financial_facts');
  t(log.length === 1, 'the store that flips the switch follows it at once', log);

  const lists = { held: ['H'], watched: ['W'] };
  let p = plan({ rows: [row('H'), row('W'), row('X'), row('OLD', {})], ...lists, past: ['OLD'], now: NOW });
  t(p.jobs.length === 1 && p.jobs[0].symbol === 'X' && p.jobs[0].due_at.startsWith('2027-01-31'), 'removed and never held: queued for 30 days later', p.jobs);
  t(p.save.find(r => r.symbol === 'OLD').ever_held === true && p.save.find(r => r.symbol === 'H').ever_held === true, 'current and past holdings are protected');
  p = plan({ rows: [row('X', { status: 'REMOVED' })], held: [], watched: ['X'], past: [], now: NOW });
  t(p.cancel.join() === 'X' && p.save[0].status === 'ACTIVE' && p.save[0].times_added === 2, 'adding again cancels the job');
  p = plan({ rows: [row('A'), row('B')], held: [], watched: [], past: [], now: NOW });
  t(p.heldBack && !p.jobs.length && p.save.every(r => r.status === 'ACTIVE'), 'empty lists remove nothing', p);
  p = plan({ rows: 'ABCDEFGHIJKL'.split('').map(s => row(s)), held: [], watched: ['A'], past: [], now: NOW });
  t(p.heldBack && !p.jobs.length, 'most of the list vanishing at once removes nothing');
  p = plan({ rows: 'ABCDEF'.split('').map(s => row(s)), held: [], watched: ['A'], past: [], now: NOW });
  t(p.heldBack && !p.jobs.length, 'five of six vanishing removes nothing', p.jobs);
  p = plan({ rows: [row('A'), row('B')], held: [], watched: ['A'], past: [], now: NOW });
  t(!p.heldBack && p.jobs.length === 1, 'one removal from a short list is a normal removal');
  t(decide(row('X', { status: 'REMOVED' }), { held: [], watched: [], past: [] }) === 'DELETE', 'eligible');
  t(decide(row('X', { status: 'REMOVED' }), { held: [], watched: ['X'], past: [] }) === 'CANCELLED', 'rechecked: back on the list');
  t(decide(row('X', { status: 'REMOVED' }), { held: [], watched: [], past: ['X'] }) === 'PROTECTED', 'rechecked: was held');

  const removed = [], saved = [], updates = [];
  const store = {
    query: async (tb, { eq = {} } = {}) => tb === 'stock_registry' ? { state: 'OK', data: [row('X', { status: 'REMOVED' })] }
      : eq.status === 'PENDING' ? { state: 'OK', data: [{ id: 1, symbol: 'X' }] } : { state: 'MISSING' },
    remove: async (tb, eq) => { removed.push([tb, eq]); return { state: 'OK', data: 3 }; },
    saveSnapshot: async r => { saved.push(r); return { state: 'OK' }; },
    update: async (tb, eq, v) => { updates.push(v); return { state: 'OK' }; },
  };
  const done = await runCleanup({ store, lists: { held: [], watched: [] }, past: [], now: NOW });
  t(done.deleted === 1 && removed.length === 4 && removed.every(([, eq]) => eq.symbol === 'X' || eq.etf_symbol === 'X'), 'deletes only that symbol, only bulky tables', removed);
  t(!removed.some(([tb]) => /transcript|predictions|multibagger|daily/.test(tb)) && updates[0].status === 'DONE' && saved[0].payload.insidersComplete === false, 'history and transcripts kept, status reset');

  const short = { getFlag: async () => ({ state: 'MISSING' }), query: async () => ({ state: 'OK', data: [{ id: 1, hash: 'a' }] }), setFlag: async () => { throw new Error('must not switch'); } };
  const neon = { ensureSchema: async () => {}, insert: async () => {}, select: async () => [{ hash: 'other' }] };   // same count, different row
  t(await moveResearch({ store: short, neon }).then(() => false, e => /not switching/.test(e.message)), 'the same number of rows but a different one does not switch');

  const sql = [];
  const a = adapter(async text => { sql.push(text); return { rows: [], rowCount: 0 }; });
  t(await a.remove('financial_facts', {}).then(() => false, () => true), 'never deletes a whole table');
  t(await a.select('x; drop', {}).then(() => false, () => true), 'bad table name refused');
  t(report({ home: 'neon', neon: 0.9 * 1073741824, supabase: null }).pauseLoading && report({ home: 'neon', neon: null, supabase: null }).lines[0].includes('unknown'), 'pause when nearly full; unknown stays unknown');

  const url = 'postgresql://u:p@host/db?sslmode=require';
  const strict = url.replace('require', 'verify-full');
  t(connectionString(`psql '${url}'`) === strict && connectionString(` ${url}\n`) === strict, 'pasted psql form is accepted, checking stays strict');
  const refused = v => { try { connectionString(v); return false; } catch (e) { return !e.message.includes('secretpw'); } };
  t(refused('secretpw') && refused('postgresql://u:****@host/db'), 'bad or hidden values refused without echoing them');

  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} research-store tests passed`);
  process.exit(fail ? 1 : 0);
})();
