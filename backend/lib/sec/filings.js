'use strict';
/** The list of a company's filings from SEC "submissions". */
async function listFilings(cik, since, get) {
  const top = (await get(`https://data.sec.gov/submissions/CIK${cik}.json`, { timeout: 20000 })).data;
  const pages = [top.filings.recent];
  for (const extra of top.filings.files || []) {
    if (extra.filingTo && extra.filingTo < since) continue;              // that whole page is too old
    pages.push((await get(`https://data.sec.gov/submissions/${extra.name}`, { timeout: 20000 })).data);
  }
  const filings = [];
  for (const p of pages) p.form.forEach((form, i) => {
    const filed = p.filingDate[i];
    if (filed < since) return;
    const accession = p.accessionNumber[i];
    const doc = String(p.primaryDocument?.[i] || '').replace(/^xsl[^/]*\//, '');
    filings.push({
      form, filed, accession, doc,
      accepted: p.acceptanceDateTime?.[i] || `${filed}T23:59:59.000Z`,
      items: String(p.items?.[i] || '').split(',').map(s => s.trim()).filter(Boolean),
      isXBRL: !!Number(p.isXBRL?.[i]),
      url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, '')}/${doc}`,
    });
  });
  return { sic: top.sic || null, filings };
}

const baseForm = form => String(form).replace(/\/A$/, '');

module.exports = { listFilings, baseForm };
