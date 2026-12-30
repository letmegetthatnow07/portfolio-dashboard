'use strict';
/**
 * Reconciles share counts for a public list of companies (docs/handoff/share-check-companies.json), read only.
 * SEC companyfacts is parsed exactly as the ingest does it, then this engine's share rules are applied.
 * Each row names the filing so a person can open it and compare.
 */
const fs = require('fs'), path = require('path');
const axios = require('axios');
const { PARAMS } = require('../lib/shared/params');
const { secGet, getCik } = require('../lib/shared/sec');
const { factRows } = require('../lib/sec/facts');
const config = require('../lib/sec/sec-config.json');
const { figures, shareFields, verifiedShares } = require('../lib/sec-figures');
const { redact } = require('../lib/provider');
const { getRetrying } = require('./shock-check');   // another check may be using the price provider at the same time

const wait = ms => new Promise(r => setTimeout(r, ms));
const millions = v => (v > 0 ? (v / 1e6).toFixed(1) : '-');

async function one(symbol, now) {
  const cik = await getCik(symbol);
  if (!cik) return { symbol, note: 'no SEC number found' };
  const companyfacts = (await secGet(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { timeout: 30000 })).data;
  const rows = factRows({ companyfacts, symbol, cik, acceptedByAccession: new Map(), asOf: now, config });
  const f = figures(rows, now);
  let splits = null, profile = null;
  if (f.shares) {
    await wait(PARAMS.providers.polygon.minGapMs);
    try { splits = (await getRetrying(`https://api.polygon.io/v3/reference/splits?ticker=${symbol}&execution_date.gt=${f.shares.from}&execution_date.lte=${f.shares.to}&apiKey=${process.env.POLYGON_API_KEY}`, { timeout: 8000 })).data?.results ?? null; }
    catch (_) { splits = null; }
  }
  try { profile = Number((await axios.get(`https://finnhub.io/api/v1/stock/profile2?symbol=${symbol}&token=${process.env.FINNHUB_API_KEY}`, { timeout: 8000 })).data?.shareOutstanding) || null; } catch (_) { profile = null; }
  const accession = f.shareCount && rows.find(r => r.concept === f.shareCount.tag && r.period_end === f.shareCount.end)?.accession;
  return { symbol, splitsFailed: !!f.shares && !splits, filed: f.shareCount, change: f.shares, splits, fields: shareFields(f, splits), profile, verified: verifiedShares(profile, f.shareCount), accession };
}

function table(results) {
  const out = ['### Share counts, SEC against the provider', '', '| Company | Filed count (m) | As of | Tag | Change before splits | Splits | Stored change | Flag | Profile 2 (m) | Accepted | Filing |', '|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const r of results) {
    if (r.note) { out.push(`| ${r.symbol} | ${r.note} | | | | | | | | | |`); continue; }
    out.push(`| ${r.symbol} | ${millions(r.filed?.value)} | ${r.filed?.end ?? '-'} | ${r.change?.tag ?? r.filed?.tag ?? '-'} | ${r.change ? `${r.change.pct}% from ${r.change.from}` : 'unknown'} | ${r.splits ? r.splits.map(s => `${s.split_from}:${s.split_to}`).join(' ') || 'none' : 'not checked'} | ${r.fields.sharesYoYPct ?? 'unknown'} | ${r.fields.dilutionFlag ?? '-'} | ${r.profile ?? '-'} | ${r.verified ? 'yes' : 'no'} | ${r.accession || '-'} |`);
  }
  return out.join('\n');
}

async function main() {
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/handoff/share-check-companies.json'), 'utf8')).companies;
  const now = new Date().toISOString(), results = [];
  let problems = 0;
  for (const { symbol } of list) {
    try { const r = await one(symbol, now); if (r.splitsFailed) problems++; results.push(r); }
    catch (e) { problems++; results.push({ symbol, note: `failed: ${redact(e.message)}` }); }
  }
  const text = table(results);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  process.exit(problems ? 1 : 0);
}

module.exports = { table };
if (require.main === module) main().catch(e => { console.error(redact(e.message)); process.exit(1); });
