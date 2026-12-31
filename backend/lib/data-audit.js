'use strict';
/** Daily counts of what arrived usable, by source. Counts only: the run page of a public repository shows them. */

function auditRecord({ isETF, fundamentals, technicals, ratings, insiderData, secFigures, gate, shareState }) {
  const yes = v => (v ? 'usable' : 'missing');
  return {
    'Provider fundamentals': isETF ? 'not applicable' : yes(fundamentals),
    'Price history': yes(technicals && technicals.sma200 > 0 && Number.isFinite(technicals.rsi)),
    'Analyst ratings': yes(ratings),
    'Insider data': isETF ? 'not applicable' : yes(insiderData),
    'Filed cash flow (trailing year)': isETF || !secFigures ? 'not applicable' : secFigures.ttm.code,
    'Filed share count': isETF || !secFigures ? 'not applicable' : secFigures.shareCount ? 'usable' : 'missing',
    'Filed share change': isETF || !secFigures ? 'not applicable' : shareState || (secFigures.shares ? 'usable' : secFigures.sharesReason),
    'Enough data for a verdict': gate.definitive ? 'yes' : 'no',
  };
}

function auditSummary(records, quarantined) {
  const lines = ['### Data quality (holdings, counts only)', '', '| Input | Results |', '|---|---|'];
  for (const key of Object.keys(records[0] || {})) {
    const counts = {};
    for (const r of records) counts[r[key]] = (counts[r[key]] || 0) + 1;
    lines.push(`| ${key} | ${Object.entries(counts).map(([k, n]) => `${k}: ${n}`).join(', ')} |`);
  }
  lines.push(`| Rows in quarantine | ${quarantined == null ? 'could not be read' : quarantined} |`);
  return lines.join('\n');
}

module.exports = { auditRecord, auditSummary };
