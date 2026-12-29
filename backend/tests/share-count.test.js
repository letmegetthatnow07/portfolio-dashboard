'use strict';
/** Filed share counts, splits, the provider cross-check and what is saved. Numbers worked out by hand. */
const fs = require('fs'), path = require('path');
const { figures, readSecFigures, shareFields, verifiedShares } = require('../lib/sec-figures');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const DEI = 'EntityCommonStockSharesOutstanding', GAAP = 'CommonStockSharesOutstanding';
const row = (concept, period_end, value, o = {}) => ({ concept, period_end, value, unit: 'shares', state: 'OK', public_at: `${period_end}T00:00:00Z`, hash: `${concept}${period_end}${value}`, ...o });
const pair = (tag, a, b) => [row(tag, '2025-04-20', a), row(tag, '2026-04-18', b)];
const at = '2026-05-01';
const stored = (rows, splits = []) => shareFields(figures(rows, at), splits);
const is = (f, pct, flag) => f.sharesYoYPct === pct && f.dilutionFlag === flag;

t(is(stored(pair(DEI, 100e6, 108e6)), 8, 'heavy'), '8% dilution', stored(pair(DEI, 100e6, 108e6)));
t(is(stored(pair(DEI, 100e6, 104e6)), 4, 'watch'), '4% is watch');
t(is(stored(pair(DEI, 100e6, 97e6)), -3, 'buyback'), '3% buyback');
t(is(stored(pair(DEI, 100e6, 200e6), [{ split_from: 1, split_to: 2 }]), 0, null), '2-for-1 split');
t(is(stored(pair(DEI, 100e6, 10e6), [{ split_from: 10, split_to: 1 }]), 0, null), '1-for-10 reverse split');
t(is(stored(pair(DEI, 100e6, 108e6), null), null, null), 'splits unavailable: unknown, not dilution');
t(is(stored([row(DEI, '2026-04-18', 100e6)]), null, null), 'no history');
t(figures(pair(DEI, 100e6, 108e6), '2027-06-01').shares === null && figures(pair(DEI, 100e6, 108e6), '2027-06-01').shareCount === null, 'stale counts are not used');
t(figures([...pair(DEI, 100e6, 108e6), ...pair(GAAP, 100e6, 100e6)], at).shares === null, 'tags that disagree (8% against 0%) give nothing');
t(figures([...pair(DEI, 100e6, 108e6), ...pair(GAAP, 90e6, 97.2e6)], at).shares.pct === 8, 'tags that agree on the change are accepted');
t(figures([row(GAAP, '2025-04-20', 100e6), row(DEI, '2026-04-18', 108e6)], at).shares === null, 'one tag is never compared with the other');
t(figures([...pair(DEI, 100e6, 108e6), row(DEI, '2026-04-18', 150e6, { state: 'DISPUTED', public_at: '2026-04-25T00:00:00Z' })], at).shares === null, 'a disputed count is excluded');
t(figures(pair('b:sharesOutstanding', 100e6, 108e6), at).shares === null, 'the merged series is not used: it mixes tags');

const filed = figures(pair(DEI, 100e6, 108e6), at).shareCount;
t(verifiedShares(109, filed) === 109, 'provider 109m against filed 108m agrees');
t(verifiedShares(108e6, filed) === null && verifiedShares(21.6, filed) === null && verifiedShares(null, filed) === null, 'wrong units, ADR units or nothing: not stored');

// Persistence: the database write and the holding record take exactly these fields.
const src = fs.readFileSync(path.join(__dirname, '../scripts/daily-update.js'), 'utf8');
t(/shares_yoy_pct:\s+fundamentals\?\.sharesYoYPct/.test(src) && /dilution_flag:\s+fundamentals\?\.dilutionFlag/.test(src), 'holding record reads the same field names');
t(!/52WeekShareChange|fundamentals\.sharesYoY\s*=/.test(src), 'no provider share change and no mismatched name');
const write = src.slice(src.indexOf('async function writeSupabaseQuarterlyFundamentals'));
const body = write.slice(0, write.indexOf('\n}\n') + 2);

(async () => {
  let sent;
  const save = new Function('supabase', 'rpcWithRetry', 'TODAY', 'logger', 'sanitizeMsg', `${body}; return writeSupabaseQuarterlyFundamentals;`)({ rpc: (n, a) => { sent = a; return Promise.resolve({ error: null }); } }, async f => f(), at, { warn() {} }, m => m);
  await save('X', {}, null, null, verifiedShares(109, filed), null);
  t(sent?.p_shares_outstanding_m === 109, 'the verified count reaches the database call', sent);

  const facts = pair(DEI, 100e6, 108e6);
  const store = { query: async table => ({ state: 'OK', data: table === 'financial_facts' ? facts : [{ record_ref: facts[1].hash, released_at: null }] }) };
  t((await readSecFigures(store, 'X', at)).shares === null, 'a quarantined count is excluded');
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} share-count tests passed`);
  process.exit(fail ? 1 : 0);
})();
