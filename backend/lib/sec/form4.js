'use strict';
/**
 * Insider open-market buys (P) and sales (S) from SEC Form 4 filings, last 6 months.
 * "Checked and found nothing" is state OK with zero totals. Any filing that cannot be read
 * makes the whole result FAILED, so a partial answer is never scored.
 * Role weights and the 10b5-1 half weight are the same as the live engine's.
 */
const { secGet, getCik } = require('../shared/sec');
const DAY = 86400000, MAX_FILINGS = 600;

const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}>\\s*(?:<value>)?\\s*([^<]*?)\\s*<`)); return m ? m[1] : null; };
const titleWeight = t => /CEO|CHIEF EXEC|CFO|CHIEF FIN/i.test(t || '') ? 3 : /COO|PRESIDENT|CHIEF OPE/i.test(t || '') ? 2 : 1;

function parseForm4(xml) {
  if (!/<ownershipDocument/.test(xml)) throw new Error('not an ownership XML document');
  const owner = tag(xml, 'rptOwnerCik'), title = tag(xml, 'officerTitle'), plan = /^(1|true)$/i.test(tag(xml, 'aff10b5One') || '');
  const is = name => new RegExp(`<${name}>\\s*(1|true)\\s*<`, 'i').test(xml);
  const holderOnly = is('isTenPercentOwner') && !is('isOfficer') && !is('isDirector');   // a large shareholder, not management
  return (xml.match(/<nonDerivativeTransaction>[\s\S]*?<\/nonDerivativeTransaction>/g) || []).map(t => ({
    owner, title, plan, holderOnly, code: tag(t, 'transactionCode'), date: tag(t, 'transactionDate'),
    shares: Number(tag(t, 'transactionShares') || NaN), price: Number(tag(t, 'transactionPricePerShare') || NaN),
  })).filter(r => r.code === 'P' || r.code === 'S');
}

/**
 * THE rule for which transaction rows count, used by every caller.
 * A correction (4/A) replaces the original's rows for that owner, day and type. A row repeated in ANOTHER filing
 * counts once; two identical lots inside one filing are two real lots.
 */
function currentRows(filings) {
  const amended = new Set(), seen = new Set(), out = [];
  for (const f of [...filings].sort((a, b) => (b.form === '4/A') - (a.form === '4/A'))) {
    const mine = [];
    for (const r of f.rows) {
      const slot = `${r.owner}|${r.date}|${r.code}`, key = `${slot}|${r.shares}|${r.price}`;
      if ((f.form !== '4/A' && amended.has(slot)) || seen.has(key)) continue;
      out.push(r); mine.push(key);
    }
    mine.forEach(k => seen.add(k));
    if (f.form === '4/A') f.rows.forEach(r => amended.add(`${r.owner}|${r.date}|${r.code}`));
  }
  return out;
}

/** filings: [{ form, rows }] -> totals. */
function aggregate(filings, asOf) {
  const now = Date.parse(asOf), since = now - 183 * DAY;
  let bought = 0, rawBought = 0, sold = 0, buys = 0, sales = 0, plannedRows = 0, soldUSD = 0, plannedUSD = 0; const recent = new Set();
  for (const r of currentRows(filings)) {
    const when = Date.parse(r.date);
    if (!(when >= since && when <= now)) continue;
    if (!(r.shares > 0) || !(r.price > 0)) return { state: 'FAILED', reason: 'a buy or sale has no readable price' };
    const value = r.shares * r.price;
    if (r.code === 'P') { bought += value * titleWeight(r.title); rawBought += value; buys++; if (when >= now - 30 * DAY) recent.add(r.owner); }
    else { sold += value * (r.plan ? 0.5 : 1); sales++; soldUSD += value; if (r.plan) { plannedRows++; plannedUSD += value; } }
  }
  return { state: 'OK', bought, rawBought, sold, cluster30d: recent.size, buys, sales, plannedRows, soldUSD, plannedUSD, _source: 'sec-form4' };
}

/** Every Form 4 filed since `since`, parsed. Throws if the list is incomplete, so callers never score a partial answer. */
async function loadForm4(cik, since, { get = secGet, maxFilings = MAX_FILINGS } = {}) {
  const top = (await get(`https://data.sec.gov/submissions/CIK${cik}.json`, { timeout: 20000 })).data;
  const list = [], pages = [top.filings.recent];
  const oldest = p => p.filingDate.reduce((a, b) => (a < b ? a : b), '9999');
  for (const extra of top.filings.files || []) {
    if (oldest(pages[pages.length - 1]) < since) break;
    pages.push((await get(`https://data.sec.gov/submissions/${extra.name}`, { timeout: 20000 })).data);
  }
  for (const p of pages) p.form.forEach((form, i) => {
    if ((form === '4' || form === '4/A') && p.filingDate[i] >= since) list.push({ form, filed: p.filingDate[i], acc: p.accessionNumber[i], doc: p.primaryDocument[i] });
  });
  if (list.length > maxFilings) throw new Error(`${list.length} filings: over the safety limit`);
  const filings = [];
  for (const f of list) {
    const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${f.acc.replace(/-/g, '')}/${f.doc.replace(/^xsl[^/]*\//, '')}`;
    filings.push({ form: f.form, filed: f.filed, rows: parseForm4((await get(url, { timeout: 20000, responseType: 'text' })).data) });
  }
  return { filings, submissions: top };
}

async function fetchInsiderForm4(symbol, asOf, { get = secGet } = {}) {
  try {
    const cik = await getCik(symbol);
    if (!cik) return { state: 'MISSING', reason: 'no SEC company number' };
    const since = new Date(Date.parse(asOf) - 183 * DAY).toISOString().slice(0, 10);
    const { filings } = await loadForm4(cik, since, { get });
    return { ...aggregate(filings, asOf), filings: filings.length };
  } catch (e) {
    return { state: 'FAILED', reason: e.response?.status ? `SEC answered ${e.response.status}` : e.message };
  }
}

module.exports = { parseForm4, currentRows, aggregate, loadForm4, fetchInsiderForm4 };
