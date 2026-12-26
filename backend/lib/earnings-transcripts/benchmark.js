'use strict';
/**
 * Are transcripts good enough to store? Reads the latest quarters of each company and writes a decision.
 * Stores no transcript text. The report is committed to a public repository, so it holds no company name,
 * date or quarter: companies are keyed by a one-way code only the holder of the API key can reproduce.
 */
const crypto = require('crypto');
const config = require('./transcript-config.json');
const C = require('./completeness');

const DAY = 86400000;
const companyId = (symbol, secret) => crypto.createHmac('sha256', secret).update(symbol).digest('hex').slice(0, 16);
/** Progress is reused only under the same rules. */
const rulesHash = settings => crypto.createHash('sha256').update(JSON.stringify(settings)).digest('hex').slice(0, 12);

class Denied extends Error {}
const fill = (outcome, reason, settings) => Array.from({ length: settings.quartersPerCompany }, () => ({ outcome, reason }));

async function checkCompany({ symbol, client, now, settings }) {
  const list = await client.listEvents(symbol);
  if (list.state === 'DENIED') throw new Denied(list.reason);
  if (list.state === 'DEFERRED') return fill('DEFERRED', list.reason, settings);
  if (list.state === 'NOT_FOUND') return fill('MISSING', 'company_not_found', settings);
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
    else outcomes.push(C.checkTranscript({ symbol, slot, read }));
  }
  return outcomes;
}

/** PROCEED, REJECT or PENDING (not everything has been read yet). */
function decide(companies, settings = config) {
  const all = companies.flatMap(c => c.outcomes);
  const count = name => all.filter(o => o.outcome === name).length;
  const counts = { quarters: all.length, retrieved: count('RETRIEVED'), explained: count('EXPLAINED'), missing: count('MISSING'),
    mismatch: count('MISMATCH'), pageMissing: count('PAGE_MISSING'), deferred: count('DEFERRED') };
  const share = all.length ? +((counts.retrieved + counts.explained) / all.length).toFixed(4) : null;
  const reasons = [];
  if (counts.mismatch) reasons.push(`${counts.mismatch} company or period mismatch(es)`);
  if (counts.pageMissing) reasons.push(`${counts.pageMissing} record(s) missing a page or text`);
  let decision = 'REJECT';
  if (!reasons.length) {
    if (!all.length || counts.deferred) { decision = 'PENDING'; reasons.push(`${counts.deferred} quarter(s) still to read`); }
    else if (!counts.retrieved) reasons.push('no transcript at all was retrieved');
    else if ((counts.retrieved + counts.explained) / all.length < settings.passShare) reasons.push(`retrieved or explained ${share} is below ${settings.passShare}`);
    else decision = 'PROCEED';
  }
  return { decision, share, counts, reasons };
}

async function runBenchmark({ symbols, client, secret, previous = null, now = Date.now(), settings = config }) {
  const rules = rulesHash(settings);
  const fresh = previous && previous.rules === rules && previous.decision === 'PENDING' && now - Date.parse(previous.startedAt) <= settings.progressMaxAgeDays * DAY;
  const done = new Map(fresh ? previous.companies.filter(c => c.outcomes.every(o => o.outcome !== 'DEFERRED')).map(c => [c.id, c]) : []);
  const queue = symbols.map(symbol => ({ symbol, id: companyId(symbol, secret) })).sort((a, b) => a.id.localeCompare(b.id));
  const companies = [];
  for (const { symbol, id } of queue) companies.push(done.get(id) || { id, outcomes: await checkCompany({ symbol, client, now, settings }) });
  return { ...decide(companies, settings), rules, startedAt: fresh ? previous.startedAt : new Date(now).toISOString(),
    checkedAt: new Date(now).toISOString(), companyCount: companies.length, companies };
}

module.exports = { runBenchmark, decide, checkCompany, companyId, Denied };
