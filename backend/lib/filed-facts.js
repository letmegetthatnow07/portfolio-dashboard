'use strict';
/**
 * The one clean way to read a company's filed rows: public by asOf, quarantined rows removed.
 * state: OK, MISSING (nothing stored) or FAILED (rows or quarantine list unreadable: use nothing).
 */
async function readFiledFacts(store, symbol, asOf) {
  const [facts, held] = await Promise.all([
    store.query('financial_facts', { eq: { symbol }, ...(asOf ? { lte: { public_at: asOf } } : {}) }),
    store.query('data_quarantine', { eq: { table_name: 'financial_facts' } }),
  ]);
  const none = (state, reason) => ({ state, reason, data: [] });
  if (facts.state === 'FAILED') return none('FAILED', facts.reason || 'the filed rows could not be read');
  if (held.state === 'FAILED') return none('FAILED', 'the quarantine list could not be read');
  if (facts.state !== 'OK') return none('MISSING', 'no filed rows stored');
  const bad = new Set((held.data || []).filter(r => !r.released_at).map(r => r.record_ref));
  const data = facts.data.filter(r => !bad.has(r.hash));
  return data.length ? { state: 'OK', reason: null, data } : none('MISSING', 'every stored row is quarantined');
}

module.exports = { readFiledFacts };
