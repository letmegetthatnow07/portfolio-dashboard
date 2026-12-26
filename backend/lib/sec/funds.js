'use strict';
/**
 * Funds that are one series inside a larger trust. The SEC's fund ticker list gives the series,
 * and its company browse feed (with the series ID as the CIK) lists only that fund's N-PORT reports.
 */
const MAP_URL = 'https://www.sec.gov/files/company_tickers_mf.json';

/** SEC's { fields, data } -> [{ symbol, cik, seriesId }] in the SEC's own order. */
function fundList(body) {
  const at = name => body.fields.indexOf(name);
  return body.data.filter(r => r[at('symbol')] && r[at('seriesId')]).map(r => ({
    symbol: String(r[at('symbol')]).toUpperCase(), cik: String(r[at('cik')]).padStart(10, '0'), seriesId: r[at('seriesId')],
  }));
}

let cached = null;
async function loadFunds(get) {
  cached ||= fundList((await get(MAP_URL, { timeout: 30000 })).data);
  return cached;
}

/** The feed -> filings, newest first. An unknown series gets an HTML page, which holds no entries. */
function seriesFilings(atom, fund) {
  return (String(atom).match(/<entry>[\s\S]*?<\/entry>/g) || []).map(entry => {
    const accession = (entry.match(/\d{10}-\d{2}-\d{6}/) || [])[0];
    const filed = (entry.match(/<filing-date>\s*(\d{4}-\d{2}-\d{2})/) || [])[1];
    const form = (entry.match(/<filing-type>\s*([^<\s]+)/) || [])[1] || 'NPORT-P';
    if (!accession || !filed) return null;
    return {
      form, filed, accession, accepted: `${filed}T23:59:59.000Z`, seriesId: fund.seriesId,
      url: `https://www.sec.gov/Archives/edgar/data/${Number(fund.cik)}/${accession.replace(/-/g, '')}/primary_doc.xml`,
    };
  }).filter(Boolean).sort((a, b) => b.filed.localeCompare(a.filed));
}

async function listSeriesFilings(fund, get) {
  const url = `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${fund.seriesId}&type=NPORT-P&output=atom&count=10`;
  return seriesFilings((await get(url, { timeout: 30000, responseType: 'text' })).data, fund);
}

module.exports = { fundList, loadFunds, seriesFilings, listSeriesFilings };
