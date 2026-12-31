'use strict';
/**
 * Scores built from different inputs cannot be compared. When a company's basis changes (filed cash flow switched
 * on, or filed figures lost), earlier scores are left in the database but no longer fed to the warning windows or ADD,
 * so a change of data is never read as a change in the business.
 */
const basisId = (filedSwitch, secCash, insiderSwitch, form4) =>
  (filedSwitch && secCash?.state === 'OK' ? 'filed-cash-flow' : 'provider') + (insiderSwitch && form4?.state === 'OK' ? '+filed-insiders' : '');

/** previous: {id, since} stored on the holding, or nothing. Provider figures were the only basis before this existed. */
function nextBasis(previous, id, today) {
  const before = previous?.id || 'provider';
  return before === id ? { id, since: previous?.since ?? null } : { id, since: today };
}

const sameBasis = (rows, basis) => (basis?.since ? rows.filter(r => r.date >= basis.since) : rows);

module.exports = { basisId, nextBasis, sameBasis };
