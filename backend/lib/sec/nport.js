'use strict';
/** N-PORT XML -> fund holdings. A holding with no readable weight keeps weight null. */
const one = (xml, name) => (xml.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`)) || [])[1] || null;

function holdingRows({ xml, symbol, filing }) {
  const asOf = one(xml, 'repPdDate');
  if (!asOf) throw new Error('N-PORT without a report date');
  // A trust files one report per fund: refuse a report that is for a different one.
  if (filing.seriesId && one(xml, 'seriesId') !== filing.seriesId) throw new Error('N-PORT is for a different fund series');
  const byName = new Map();
  for (const block of xml.match(/<invstOrSec>[\s\S]*?<\/invstOrSec>/g) || []) {
    const cusip = one(block, 'cusip');
    const label = one(block, 'name') || one(block, 'title') || 'UNNAMED';
    const name = cusip && !/^0+$|^N\/A$/i.test(cusip) ? `${label} [${cusip}]` : label;
    const pct = one(block, 'pctVal');
    const weight = pct != null && Number.isFinite(Number(pct)) ? Number(pct) / 100 : null;
    const have = byName.get(name);
    if (have) have.weight = have.weight == null || weight == null ? null : have.weight + weight;
    else byName.set(name, {
      etf_symbol: symbol, as_of: asOf, name, weight, accession: filing.accession, public_at: filing.accepted,
      holding_symbol: (block.match(/<ticker value="([^"]+)"/) || [])[1] || null,
    });
  }
  return [...byName.values()];
}

module.exports = { holdingRows };
