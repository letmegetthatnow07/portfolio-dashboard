'use strict';
/**
 * The research database (Neon, plain Postgres). Rows come back shaped exactly as Supabase returns them
 * (numbers as numbers, dates as text), so readers cannot tell which database answered.
 */
const fs = require('fs'), path = require('path');

const name = s => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`bad column or table name: ${s}`); return s; };
const names = list => list.split(',').map(c => name(c.trim())).join(',');

function where({ eq = {}, lte = {}, gte = {}, within = {} }) {
  const parts = [], values = [];
  for (const [op, filters] of [['=', eq], ['<=', lte], ['>=', gte]]) {
    for (const [col, value] of Object.entries(filters)) { values.push(value); parts.push(`${name(col)} ${op} $${values.length}`); }
  }
  for (const [col, list] of Object.entries(within)) { values.push(list); parts.push(`${name(col)} = any($${values.length})`); }
  return { sql: parts.length ? ` where ${parts.join(' and ')}` : '', values };
}

/** run(text, values) -> { rows, rowCount }. Injectable so it can be tested without a server. */
function adapter(run) {
  const table = t => `public.${name(t)}`;
  return {
    async insert(t, rows, onConflict) {
      if (!rows.length) return;
      const cols = [...new Set(rows.flatMap(Object.keys))].map(name).join(',');
      await run(`insert into ${table(t)} (${cols}) select ${cols} from json_populate_recordset(null::${table(t)}, $1) on conflict (${names(onConflict)}) do nothing`, [JSON.stringify(rows)]);
    },
    async select(t, { orderBy = ['id'], ...filters } = {}) {
      const w = where(filters);
      const out = await run(`select to_jsonb(x) as r from ${table(t)} x${w.sql} order by ${orderBy.map(name).join(',')}`, w.values);
      return out.rows.map(x => x.r);
    },
    async remove(t, eq) {
      const w = where({ eq });
      if (!w.sql) throw new Error('refusing to delete a whole table');
      return (await run(`delete from ${table(t)}${w.sql}`, w.values)).rowCount;
    },
    count: async t => Number((await run(`select count(*) as n from ${table(t)}`)).rows[0].n),
    bytes: async () => Number((await run('select pg_database_size(current_database()) as n')).rows[0].n),
    ensureSchema: () => run(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8')),
  };
}

/** Takes the address out of whatever was pasted (Neon also offers it wrapped as: psql '...'). Never echoes it. */
function connectionString(pasted) {
  const found = String(pasted).match(/postgres(?:ql)?:\/\/[^\s'"]+/);
  if (!found) throw new Error('NEON_DATABASE_URL is not a connection string: it must contain postgresql://');
  if (/:\*+@/.test(found[0])) throw new Error('NEON_DATABASE_URL has a hidden password (****): copy it with the password shown');
  // the same strict checking the driver applies today, said explicitly (it warns about the shorter words)
  return found[0].replace(/([?&]sslmode=)(prefer|require|verify-ca)\b/, '$1verify-full');
}

/** null when no connection string is set. The driver is loaded only when first used. */
function neonAdapter(url = process.env.NEON_DATABASE_URL) {
  if (!url) return null;
  let pool = null;
  return adapter((text, values) => {
    if (!pool) {
      const { Pool } = require('pg');
      pool = new Pool({ connectionString: connectionString(url), max: 3, allowExitOnIdle: true });
      pool.on('error', () => {});                                        // an idle connection Neon closed is not a failure
    }
    return pool.query(text, values);
  });
}

module.exports = { adapter, neonAdapter, connectionString };
