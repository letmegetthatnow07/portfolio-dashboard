'use strict';
/**
 * Stage 3: fetch SEC filings, facts, insider trades and fund holdings into the Stage 0 tables.
 * Append-only and resumable: a filing is marked as seen only AFTER everything from it was saved.
 * Companies come from Redis (holdings first, then watchlist). The log is public, so it never prints a company.
 */
const config = require('../lib/sec/sec-config.json');
const { secGet, getCik, loadMap } = require('../lib/shared/sec');
const { PARAMS } = require('../lib/shared/params');
const { createStore } = require('../lib/evidence-store');
const { report } = require('../lib/research/limits');
const { redact } = require('../lib/provider');
const { listFilings, baseForm } = require('../lib/sec/filings');
const { factRows, factRulesId } = require('../lib/sec/facts');
const { textFlags, rulesId, htmlToText, riskParagraphs, changedParagraphs } = require('../lib/sec/text-rules');
const { insiderRows } = require('../lib/sec/insiders');
const { holdingRows } = require('../lib/sec/nport');
const { loadFunds, listSeriesFilings } = require('../lib/sec/funds');

const DAY = 86400000;
const dayBefore = (now, days) => new Date(now - days * DAY).toISOString().slice(0, 10);
const safe = e => redact(e.response?.status ? `SEC answered ${e.response.status}` : String(e.message)).replace(/https?:\/\/\S+/g, '[link]');

async function write(store, table, rows, onConflict) {
  for (let i = 0; i < rows.length; i += config.batchSize) {
    const r = await store.insert(table, rows.slice(i, i + config.batchSize), onConflict);
    if (r.state !== 'OK') throw new Error(`${table}: ${r.reason}`);
  }
}

async function readStored(store, table, eq) {
  const r = await store.query(table, { eq });
  if (r.state === 'FAILED') throw new Error(`${table}: ${r.reason}`);      // a failed read is not "nothing stored"
  return r.data || [];
}

async function ingestCompany({ symbol, cik, store, get, now, outOfTime }) {
  const asOf = new Date(now).toISOString();
  const { filings } = await listFilings(cik, dayBefore(now, config.factYears * 366), get);
  const seen = new Set((await readStored(store, 'source_documents', { symbol, source: 'sec' })).map(d => d.accession));
  const accepted = new Map(filings.map(f => [f.accession, f.accepted]));
  const fresh = filings.filter(f => !seen.has(f.accession));
  const of = list => f => list.includes(baseForm(f.form));
  const counts = { facts: 0, filings: 0, insiderRows: 0, fundRows: 0, failed: 0, waiting: 0, rescanned: 0 };
  let complete = true, insidersComplete = true;

  const markSeen = async f => {
    await write(store, 'source_documents', [{
      symbol, cik, source: 'sec', doc_type: f.form, accession: f.accession, url: f.url, public_at: f.accepted,
      retrieved_at: asOf, hash: `sec|${symbol}|${f.accession}`,
    }], 'hash');
    counts.filings++;
  };
  const each = async (list, fn) => {
    for (const f of list) {
      if (outOfTime()) { complete = false; return false; }
      try { await fn(f); } catch (e) { counts.failed++; complete = false; console.log(`    ${baseForm(f.form)} failed: ${safe(e)}`); }
    }
    return true;
  };
  const text = async url => htmlToText((await get(url, { timeout: 30000, responseType: 'text' })).data);

  // 1. numbers
  const factFilings = fresh.filter(of(config.factForms));
  let inFacts = new Set();
  // also when the tag lists have changed since this company's numbers were last read
  const readUnder = (await readStored(store, 'analytics_snapshots', { kind: 'sec_facts_rules', symbol }))
    .sort((a, b) => Date.parse(b.as_of) - Date.parse(a.as_of))[0]?.payload.id;
  const rulesChanged = readUnder !== factRulesId(config) && filings.some(of(config.factForms));
  if ((factFilings.length || rulesChanged) && !outOfTime()) {
    const companyfacts = (await get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { timeout: 30000 })).data;
    const rows = factRows({ companyfacts, symbol, cik, acceptedByAccession: accepted, asOf, config });
    await write(store, 'financial_facts', rows, 'hash');
    counts.facts = rows.length;
    if (readUnder !== factRulesId(config)) {
      await write(store, 'analytics_snapshots', [{ kind: 'sec_facts_rules', symbol, as_of: asOf, payload: { id: factRulesId(config) } }], 'kind,symbol,as_of');
    }
    inFacts = new Set(rows.map(r => r.accession));
  }

  // 2. documents: text rules for recent ones, a record for the rest
  const readText = async f => {
    if (!of(config.textForms)(f) || f.filed < dayBefore(now, config.textLookbackDays)) return;
    const body = await text(f.url);
    const payload = { accession: f.accession, form: f.form, url: f.url, state: 'UNVERIFIED', flags: textFlags(body, config), textRules: rulesId(config),
      items: f.items.filter(i => config.eightKItems.includes(i)), changedRiskParagraphs: null };
    const annual = baseForm(f.form);
    if (config.riskSections[annual]) {
      const before = filings.find(p => baseForm(p.form) === annual && p.filed < f.filed);
      if (before) payload.changedRiskParagraphs = changedParagraphs(riskParagraphs(body, config, annual), riskParagraphs(await text(before.url), config, annual), config);
    }
    await write(store, 'analytics_snapshots', [{ kind: 'filing_flags', symbol, as_of: f.accepted, payload }], 'kind,symbol,as_of');
  };
  const documents = fresh.filter(of([...config.factForms, ...config.textForms, ...config.recordForms]));
  await each(documents.sort((a, b) => b.accepted.localeCompare(a.accepted)), async f => {
    await readText(f);
    // New XBRL filings can reach the facts feed late: keep them "unseen" for a few days so numbers are fetched again.
    if (of(config.factForms)(f) && f.isXBRL && !inFacts.has(f.accession) && f.filed >= dayBefore(now, config.factsWaitDays)) { counts.waiting++; return; }
    await markSeen(f);
  });

  // 2b. filings read under older phrase rules are read again (the flags are rebuilt, nothing else changes)
  const older = (await readStored(store, 'analytics_snapshots', { kind: 'filing_flags', symbol }))
    .filter(s => s.payload.textRules !== rulesId(config) && config.rescanForms.includes(baseForm(s.payload.form)));
  for (const snapshot of older) {
    if (outOfTime()) break;
    try {
      const payload = { ...snapshot.payload, flags: textFlags(await text(snapshot.payload.url), config), textRules: rulesId(config) };
      const r = await store.upsert('analytics_snapshots', [{ kind: 'filing_flags', symbol, as_of: snapshot.as_of, payload }], 'kind,symbol,as_of');
      if (r.state !== 'OK') throw new Error(r.reason);
      counts.rescanned++;
    } catch (e) { counts.failed++; console.log(`    re-read failed: ${safe(e)}`); }
  }

  // 3. insider trades, oldest first so a correction can find what it corrects
  const since = dayBefore(now, config.insiderYears * 366);
  const forms4 = fresh.filter(f => of(config.insiderForms)(f) && f.filed >= since).sort((a, b) => a.accepted.localeCompare(b.accepted));
  if (forms4.length) {
    const stored = await readStored(store, 'insider_transactions', { symbol });
    const failedBefore = counts.failed;
    const finished = await each(forms4, async f => {
      const xml = String((await get(f.url, { timeout: 20000, responseType: 'text' })).data);
      const rows = insiderRows({ xml, symbol, cik, filing: f, stored });
      await write(store, 'insider_transactions', rows, 'hash');
      stored.push(...rows);
      counts.insiderRows += rows.length;
      await markSeen(f);
    });
    insidersComplete = finished && counts.failed === failedBefore;
  }

  // 4. fund holdings: the newest report only
  const report = filings.filter(of(config.fundForms)).sort((a, b) => b.accepted.localeCompare(a.accepted))[0];
  if (report && !seen.has(report.accession)) {
    await each([report], async f => {
      const rows = holdingRows({ xml: String((await get(f.url, { timeout: 60000, responseType: 'text' })).data), symbol, filing: f });
      await write(store, 'etf_holdings', rows, 'etf_symbol,as_of,name');
      counts.fundRows = rows.length;
      await markSeen(f);
    });
  }

  return { counts, complete, insidersComplete };
}

/** A fund inside a trust: only its newest holdings report. */
async function ingestFund({ symbol, fund, store, get, now }) {
  const report = (await listSeriesFilings(fund, get))[0];
  const counts = { fundRows: 0, filings: 0 };
  if (!report) return { counts, found: false };
  const seen = await readStored(store, 'source_documents', { symbol, source: 'sec' });
  if (!seen.some(d => d.accession === report.accession)) {
    const rows = holdingRows({ xml: String((await get(report.url, { timeout: 60000, responseType: 'text' })).data), symbol, filing: report });
    await write(store, 'etf_holdings', rows, 'etf_symbol,as_of,name');
    await write(store, 'source_documents', [{
      symbol, cik: fund.cik, source: 'sec', doc_type: report.form, accession: report.accession, url: report.url,
      public_at: report.accepted, retrieved_at: new Date(now).toISOString(), hash: `sec|${symbol}|${report.accession}`,
    }], 'hash');
    Object.assign(counts, { fundRows: rows.length, filings: 1 });
  }
  return { counts, found: true };
}

const fundOf = async symbol => (await loadFunds(secGet)).find(f => f.symbol === symbol) || null;

/** Records, per company, whether the stored history is whole. Readers must not score a partial insider history. */
async function saveStatus(store, symbol, payload, now) {
  const rows = await readStored(store, 'analytics_snapshots', { kind: 'sec_ingest_status', symbol });
  const latest = rows.sort((a, b) => Date.parse(b.as_of) - Date.parse(a.as_of))[0];
  if (latest && latest.payload.state === payload.state && latest.payload.insidersComplete === payload.insidersComplete) return;
  await write(store, 'analytics_snapshots', [{ kind: 'sec_ingest_status', symbol, as_of: new Date(now).toISOString(), payload }], 'kind,symbol,as_of');
}

async function run({ symbols, store, get = secGet, cikOf = getCik, seriesOf = fundOf, clock = Date.now, record = true }) {
  const started = clock();
  const outOfTime = () => clock() - started > config.maxRunMinutes * 60000;
  const job = record ? await store.startRun('sec-ingest') : null;
  const totals = { companies: symbols.length, done: 0, partial: 0, queued: 0, notAtSec: 0, failed: 0 };
  for (const [i, symbol] of symbols.entries()) {
    const label = `company ${i + 1}/${symbols.length}`;
    if (outOfTime()) { totals.queued++; continue; }
    try {
      const cik = await cikOf(symbol);
      if (!cik) {
        const fund = await seriesOf(symbol);
        const r = fund && await ingestFund({ symbol, fund, store, get, now: clock() });
        if (r?.found) { totals.done++; await saveStatus(store, symbol, { state: 'OK', insidersComplete: false, kind: 'fund' }, clock()); console.log(`  ${label}: ${JSON.stringify(r.counts)}`); }
        else { totals.notAtSec++; await saveStatus(store, symbol, { state: 'MISSING', insidersComplete: false }, clock()); }
        continue;
      }
      const r = await ingestCompany({ symbol, cik, store, get, now: clock(), outOfTime });
      await saveStatus(store, symbol, { state: r.complete ? 'OK' : 'INSUFFICIENT_HISTORY', insidersComplete: r.insidersComplete }, clock());
      totals[r.complete ? 'done' : 'partial']++;
      totals.failed += r.counts.failed ? 1 : 0;
      if (r.counts.failed) job?.require({ state: 'FAILED', reason: `${r.counts.failed} filing(s) failed` }, label);
      console.log(`  ${label}: ${JSON.stringify(r.counts)}${r.complete ? '' : ' (more next run)'}`);
    } catch (e) {
      totals.failed++;
      job?.require({ state: 'FAILED', reason: safe(e) }, label);
      console.log(`  ${label}: FAILED ${safe(e)}`);
    }
  }
  if (job) await job.finish();
  console.log(`SEC ingest: ${JSON.stringify(totals)}`);
  return totals;
}

/** A store that keeps everything in memory and writes nothing, for the trial run. */
function memoryStore() {
  const tables = {};
  const keep = (table, rows, onConflict) => {
    const key = r => onConflict.split(',').map(c => r[c]).join('|');
    const have = new Set((tables[table] ||= []).map(key));
    for (const r of rows) if (!have.has(key(r))) { tables[table].push(r); have.add(key(r)); }
  };
  return {
    tables,
    insert: async (table, rows, onConflict) => { keep(table, rows, onConflict); return { state: 'OK' }; },
    upsert: async (table, rows, onConflict) => {
      const key = r => onConflict.split(',').map(c => r[c]).join('|');
      tables[table] = [...(tables[table] || []).filter(old => !rows.some(r => key(r) === key(old))), ...rows];
      return { state: 'OK' };
    },
    query: async (table, { eq = {} } = {}) => {
      const data = (tables[table] || []).filter(r => Object.entries(eq).every(([k, v]) => r[k] === v));
      return data.length ? { state: 'OK', data } : { state: 'MISSING', data: null };
    },
  };
}

async function trackedSymbols() {
  const { createClient } = require('redis');
  const redis = createClient({ url: process.env.REDIS_URL });
  await redis.connect();
  try {
    const parse = async key => JSON.parse((await redis.get(key)) || '{}');
    const held = ((await parse('portfolio')).stocks || []).map(s => s.symbol);
    const watched = ((await parse('watchlist')).entries || []).map(s => s.symbol);
    return [...new Set([...held, ...watched].filter(Boolean).map(s => String(s).toUpperCase()))];
  } finally { await redis.quit(); }
}

function printSample(store) {
  const facts = (store.tables.financial_facts || []).filter(r => r.concept.startsWith('q:')).sort((a, b) => b.period_end.localeCompare(a.period_end));
  const docs = new Map((store.tables.source_documents || []).map(d => [d.accession, d.url]));
  const step = Math.max(1, Math.floor(facts.length / config.dryRunSample));
  console.log('\nCheck these against the filings (quarter, value, how it was built, filing):');
  facts.filter((_, i) => i % step === 0).slice(0, config.dryRunSample).forEach(r =>
    console.log(`  ${r.concept.padEnd(18)} ${r.period_start} to ${r.period_end}  ${r.value} ${r.unit} ${r.state}  [${r.reason}]  ${docs.get(r.accession) || r.accession}`));
}

/** The company for a trial run: the one asked for, otherwise the first in the SEC's own list. Nothing is typed into the code. */
async function trialSymbol(asked, load = loadMap) {
  const symbol = String(asked || '').trim().toUpperCase() || Object.keys(await load())[0];
  if (!symbol) throw new Error('the SEC company list came back empty');
  return symbol;
}

/** Trial of the fund path: walk the SEC's fund list until one has a holdings report. */
async function trialFund(get = secGet, load = loadFunds) {
  const store = memoryStore();
  for (const fund of (await load(get)).slice(0, config.trialFundTries)) {
    const r = await ingestFund({ symbol: fund.symbol, fund, store, get, now: Date.now() });
    if (!r.found) continue;
    console.log(`\nFund trial (${fund.symbol}): ${r.counts.fundRows} holdings read.`);
    return r.counts.fundRows > 0;
  }
  console.log(`\nFund trial FAILED: no holdings report among the first ${config.trialFundTries} funds`);
  return false;
}

async function main() {
  if (PARAMS.switches.systemHalt) return console.log('systemHalt is on: nothing fetched.');
  const dry = process.env.DRY_RUN === 'true';
  if (dry) {
    const symbol = await trialSymbol(process.env.SEC_TRIAL_SYMBOL);
    console.log(process.env.SEC_TRIAL_SYMBOL ? 'Trial on the company you chose.' : `Trial on the first company in the SEC list: ${symbol}`);
    const store = memoryStore();
    const totals = await run({ symbols: [symbol], store, record: false });
    printSample(store);
    console.log(`\nTrial only: nothing was written. Rows that would be saved: ${Object.entries(store.tables).map(([t, r]) => `${t} ${r.length}`).join(', ')}`);
    const fundOk = await trialFund();
    if (totals.failed || totals.notAtSec || !fundOk) process.exitCode = 1;
    return;
  }
  const store = createStore();
  const size = await store.usage();
  if (size.state === 'OK' && report(size.data).pauseLoading) {
    console.log(`Database nearly full: loading is paused. ${report(size.data).lines.join('; ')}`);
    process.exitCode = 1;
    return;
  }
  const totals = await run({ symbols: await trackedSymbols(), store });
  if (totals.failed) process.exitCode = 1;
}

if (require.main === module) main().catch(e => { console.error(`SEC ingest stopped: ${safe(e)}`); process.exit(1); });

module.exports = { run, ingestCompany, memoryStore, trialSymbol, trialFund };
