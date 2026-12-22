'use strict';
// Nightly: compare each formula's output hash with the one recorded for its version.
// New version: record it. Same version, different hash: write a CRITICAL finding and fail the run.
const { hashEntry } = require('../lib/formula-hash');

async function checkDrift(sb, entries) {
  const out = { checked: 0, recorded: 0, drifted: [] };
  const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  for (const e of entries) {
    const hash = hashEntry(e);
    const rows = must(await sb.from('formula_fingerprints').select('output_hash').eq('formula_id', e.id).eq('version', e.version));
    out.checked++;
    if (!rows.length) { must(await sb.from('formula_fingerprints').insert({ formula_id: e.id, version: e.version, output_hash: hash })); out.recorded++; }
    else if (rows[0].output_hash !== hash) {
      out.drifted.push(e.id);
      must(await sb.from('findings').insert({ check_id: 'FORMULA_DRIFT', severity: 'CRITICAL', detail: { formula: e.id, version: e.version, recorded: rows[0].output_hash, current: hash } }));
    }
  }
  return out;
}
module.exports = { checkDrift };

if (require.main === module) {
  const sb = require('../lib/evidence-store').client();
  if (!sb) { console.error('Supabase not configured'); process.exit(1); }
  checkDrift(sb, require('../../docs/formulas/registry.json').entries).then(r => {
    console.log(`Formulas checked: ${r.checked}, newly recorded: ${r.recorded}, drifted: ${r.drifted.join(', ') || 'none'}`);
    process.exit(r.drifted.length ? 1 : 0);
  }).catch(e => { console.error(`Drift check failed: ${require('../lib/provider').redact(e.message)}`); process.exit(1); });
}
