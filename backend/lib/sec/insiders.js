'use strict';
/** Form 4 -> insider_transactions rows. The parsing and amendment rules are the ones already in form4.js. */
const crypto = require('crypto');
const { parseForm4, currentRows } = require('./form4');

const value = (xml, name) => (xml.match(new RegExp(`<${name}>\\s*(?:<value>)?\\s*([^<]*?)\\s*<`)) || [])[1] || null;
const flag = (xml, name) => new RegExp(`<${name}>\\s*(1|true)\\s*<`, 'i').test(xml);
const slot = r => `${r.insider_name}|${r.transaction_date}|${r.code}`;

/** Only open-market buys (P) and sales (S). An unreadable number stays null, never 0. */
function insiderRows({ xml, symbol, cik, filing, stored = [] }) {
  const name = value(xml, 'rptOwnerName') || value(xml, 'rptOwnerCik');
  const role = value(xml, 'officerTitle') || (flag(xml, 'isDirector') ? 'Director' : flag(xml, 'isTenPercentOwner') ? '10% owner' : null);
  return parseForm4(xml).map((t, i) => {
    const r = {
      symbol, cik, accession: filing.accession, line_no: i + 1, insider_name: name, role, code: t.code,
      shares: Number.isFinite(t.shares) ? t.shares : null, price: Number.isFinite(t.price) ? t.price : null,
      transaction_date: t.date, public_at: filing.accepted, is_10b5_1: t.plan, form: filing.form, amends_accession: null,
      hash: crypto.createHash('sha256').update(`${symbol}|${filing.accession}|${i + 1}`).digest('hex'),
    };
    if (filing.form === '4/A') r.amends_accession = stored.find(s => s.accession !== r.accession && slot(s) === slot(r))?.accession || null;
    return r;
  });
}

/** Stored rows -> the rows that count, with corrections replacing what they correct. Use this, not a plain sum. */
function currentInsiderRows(dbRows) {
  const filings = new Map();
  for (const r of dbRows) {
    if (!filings.has(r.accession)) filings.set(r.accession, { form: r.form, rows: [] });
    filings.get(r.accession).rows.push({ ...r, owner: r.insider_name, date: r.transaction_date });
  }
  return currentRows([...filings.values()]);
}

module.exports = { insiderRows, currentInsiderRows };
