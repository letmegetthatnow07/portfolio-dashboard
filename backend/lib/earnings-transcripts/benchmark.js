'use strict';
/**
 * Are transcripts good enough to store? Reads the latest quarters of each company and writes a decision.
 * Stores no transcript text. The report is committed to a public repository, so it holds no company name,
 * date or quarter: companies are keyed by a one-way code only the holder of the API key can reproduce.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./transcript-config.json');
const C = require('./completeness');

const DAY = 86400000;
const companyId = (symbol, secret) => crypto.createHmac('sha256', secret).update(symbol).digest('hex').slice(0, 16);
/** Changes with any setting or any line of the code that judges, so an older result stops counting. */
const CODE = ['client.js', 'completeness.js', 'benchmark.js', 'identity.js'].map(f => fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/\r\n/g, '\n')).join('');
const rulesHash = settings => crypto.createHash('sha256').update(JSON.stringify(settings)).update(CODE).digest('hex').slice(0, 12);

class Denied extends Error {}
const fill = (outcome, reason, settings) => Array.from({ length: settings.quartersPerCompany }, () => ({ outcome, reason }));

/** A transcript under another ticker is accepted only when it is shown to be the same company. */
async function judge({ symbol, slot, read, sameCompany }) {
  const otherTickers = new Set();
  for (const ticker of new Set(read.heads.map(h => h.ticker))) {
    if (C.sameTicker(ticker, symbol)) continue;
    const same = await sameCompany(symbol, ticker);
    if (same === null) return { outcome: 'DEFERRED', reason: 'company_identity_unavailable' };
    if (same) otherTickers.add(ticker);
  }
  return C.checkTranscript({ symbol, slot, read, otherTickers });
}

async function checkCompany({ symbol, client, now, settings, sameCompany }) {
  const list = await client.listEvents(symbol);
  if (list.state === 'DENIED') throw new Denied(list.reason);
  if (list.state === 'DEFERRED') return fill('DEFERRED', list.reason, settings);
  if (list.state === 'NOT_FOUND') return fill('MISSING', 'company_not_found', settings);
  if (list.state === 'INCOMPLETE') return fill('PAGE_MISSING', list.reason, settings);
  if (list.listingNotice) return fill('MISMATCH', 'listing_notice', settings);

  const slots = C.pickQuarters(list.events, now, settings);
  const disordered = new Set(C.outOfOrder(slots));
  const outcomes = [];
  for (const [i, slot] of slots.entries()) {
    if (disordered.has(i)) { outcomes.push({ outcome: 'MISMATCH', reason: 'period_order' }); continue; }
    const known = C.withoutReading(slot, settings);
    if (known) { outcomes.push(known); continue; }
    const read = await client.transcript(symbol, Math.floor(slot.index / 4), (slot.index % 4) + 1);
    if (read.state === 'DENIED') throw new Denied(read.reason);
    if (read.state === 'DEFERRED') outcomes.push({ outcome: 'DEFERRED', reason: read.reason });
    else if (read.state === 'NOT_FOUND') outcomes.push({ outcome: 'MISSING', reason: 'transcript_not_found' });
    else outcomes.push(await judge({ symbol, slot, read, sameCompany }));
  }
  return outcomes;
}

/** PROCEED, REJECT or PENDING (not everything has been read yet). */
function decide(companies, settings = config) {
  const all = companies.flatMap(c => c.outcomes);
  const count = name => all.filter(o => o.outcome === name).length;
  const counts = { quarters: all.length, retrieved: count('RETRIEVED'), explained: count('EXPLAINED'),
    presentationOnly: count('PRESENTATION_ONLY'), missing: count('MISSING'),
    mismatch: count('MISMATCH'), pageMissing: count('PAGE_MISSING'), deferred: count('DEFERRED') };
  const good = counts.retrieved + counts.explained + counts.presentationOnly;
  const share = all.length ? +(good / all.length).toFixed(4) : null;
  const reasons = [];
  if (counts.mismatch) reasons.push(`${counts.mismatch} company or period mismatch(es)`);
  if (counts.pageMissing) reasons.push(`${counts.pageMissing} record(s) missing a page or text`);
  let decision = 'REJECT';
  if (!reasons.length) {
    if (!all.length || counts.deferred) { decision = 'PENDING'; reasons.push(`${counts.deferred} quarter(s) still to read`); }
    else if (!counts.retrieved) reasons.push('no transcript at all was retrieved');
    else if (good / all.length < settings.passShare) reasons.push(`retrieved or explained ${share} is below ${settings.passShare}`);
    else decision = 'PROCEED';
  }
  return { decision, share, counts, reasons };
}

async function runBenchmark({ symbols, client, secret, previous = null, now = Date.now(), settings = config, sameCompany = async () => false }) {
  const rules = rulesHash(settings);
  const fresh = previous && previous.rules === rules && previous.decision === 'PENDING' && now - Date.parse(previous.startedAt) <= settings.progressMaxAgeDays * DAY;
  const done = new Map(fresh ? previous.companies.filter(c => c.outcomes.every(o => o.outcome !== 'DEFERRED')).map(c => [c.id, c]) : []);
  const queue = symbols.map(symbol => ({ symbol, id: companyId(symbol, secret) })).sort((a, b) => a.id.localeCompare(b.id));
  const companies = [];
  for (const { symbol, id } of queue) companies.push(done.get(id) || { id, outcomes: await checkCompany({ symbol, client, now, settings, sameCompany }) });
  return { ...decide(companies, settings), rules, startedAt: fresh ? previous.startedAt : new Date(now).toISOString(),
    checkedAt: new Date(now).toISOString(), companyCount: companies.length, companies };
}

/** Written before a run starts: if it dies, an earlier PROCEED must not stay on file. Saved progress is kept. */
function unfinished(previous, now = Date.now()) {
  if (previous?.decision === 'PENDING') return previous;
  return { decision: 'PENDING', reasons: ['the last run did not finish'], rules: null, checkedAt: new Date(now).toISOString(), companies: [] };
}

/** The gate for storing transcripts: a PROCEED that is recent, from these rules, and covers today's holdings. */
function approval(report, { symbols, secret, now = Date.now(), settings = config }) {
  const no = reason => ({ approved: false, reason });
  if (report?.decision !== 'PROCEED') return no('no_proceed_decision');
  if (report.rules !== rulesHash(settings)) return no('rules_or_code_changed');
  const age = now - Date.parse(report.checkedAt);
  if (!(age >= 0 && age <= settings.approvalMaxAgeDays * DAY)) return no('too_old');
  const tested = new Set(report.companies.map(c => c.id));
  const covered = symbols.filter(s => tested.has(companyId(s, secret))).length;
  if (!symbols.length || covered / symbols.length < settings.passShare) return no('holdings_changed');
  return { approved: true, reason: null };
}

module.exports = { runBenchmark, unfinished, approval, decide, checkCompany, companyId, Denied };
