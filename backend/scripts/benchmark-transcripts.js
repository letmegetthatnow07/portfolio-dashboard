'use strict';
/** Runs the transcript benchmark over the current operating holdings. Writes docs/handoff/transcript-decision.json. */
const fs = require('fs'), path = require('path');
const { PARAMS } = require('../lib/shared/params');
const { isFundLikeRecord, isBlockedRecord } = require('../lib/shared/instrument');
const { createProvider, redact } = require('../lib/provider');
const { createStore } = require('../lib/evidence-store');
const { createClient } = require('../lib/earnings-transcripts/client');
const { createSameCompany } = require('../lib/earnings-transcripts/identity');
const { runBenchmark, unfinished } = require('../lib/earnings-transcripts/benchmark');

const REPORT = path.join(__dirname, '../../docs/handoff/transcript-decision.json');

/** Holdings left out because their type is not verified yet: shown, so a newly added stock is never dropped silently. */
const unverifiedCount = portfolio => (portfolio.stocks || []).filter(s => s.symbol && !isFundLikeRecord(s) && isBlockedRecord(s)).length;

const operatingSymbols = portfolio => [...new Set((portfolio.stocks || [])
  .filter(s => s.symbol && !isFundLikeRecord(s) && !isBlockedRecord(s))
  .map(s => String(s.symbol).toUpperCase()))];

/** A run that could read nothing (daily limit, outage) learned nothing, so it must not erase an earlier PROCEED. */
const toSave = (previous, report) =>
  report.counts.deferred === report.counts.quarters && previous?.decision === 'PROCEED' ? previous : report;

async function holdings() {
  const { createClient: redisClient } = require('redis');
  const redis = redisClient({ url: process.env.REDIS_URL });
  await redis.connect();
  try {
    const portfolio = JSON.parse((await redis.get('portfolio')) || '{}');
    return { symbols: operatingSymbols(portfolio), skipped: unverifiedCount(portfolio) };
  }
  finally { await redis.quit(); }
}

function summary(r) {
  return [`Transcript benchmark: ${r.decision}`, `Requests to Equibles this run: ${r.requests}`, `Companies: ${r.companyCount}`, `Holdings skipped (type not verified): ${r.skippedUnverified}`, `Share retrieved or explained: ${r.share}`,
    ...Object.entries(r.counts).map(([k, v]) => `${k}: ${v}`),
    ...r.reasons.map(x => `Why: ${x}`),
    ...[...new Set(r.companies.flatMap(c => c.outcomes).filter(o => o.reason).map(o => `${o.outcome}: ${o.reason}`))]].join('\n');
}

async function main() {
  if (PARAMS.switches.systemHalt) return console.log('systemHalt is on: nothing fetched.');
  const previous = fs.existsSync(REPORT) ? JSON.parse(fs.readFileSync(REPORT, 'utf8')) : null;
  const save = r => fs.writeFileSync(REPORT, `${JSON.stringify(r, null, 2)}\n`);
  save(unfinished(previous));
  if (!process.env.REDIS_URL) throw new Error('REDIS_URL is not set');
  const store = createStore();
  const client = createClient({ provider: createProvider({ reserve: store.reserve }), apiKey: process.env.EQUIBLES_API_KEY });
  const { symbols, skipped } = await holdings();
  if (!symbols.length) throw new Error('no operating holdings found');
  const report = { ...await runBenchmark({ symbols, client, secret: process.env.EQUIBLES_API_KEY, previous, sameCompany: createSameCompany() }), requests: client.requests(), skippedUnverified: skipped };
  save(toSave(previous, report));
  console.log(summary(report));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary(report)}\n\`\`\`\n`);
  // nothing at all could be read: show a red run rather than a quiet PENDING
  if (report.counts.deferred === report.counts.quarters) process.exitCode = 1;
}

if (require.main === module) main().catch(e => { console.error(`Transcript benchmark stopped: ${redact(e.message).replace(/https?:\/\/\S+/g, '[link]')}`); process.exit(1); });

module.exports = { operatingSymbols, unverifiedCount, summary, toSave };
