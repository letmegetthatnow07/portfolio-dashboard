'use strict';
/**
 * Daily: stores the latest earnings-call transcripts of current operating holdings (text goes to Neon).
 * The log is public: counts only, never a company. A trial reads the service and saves no transcript.
 */
const fs = require('fs'), path = require('path');
const { PARAMS } = require('../lib/shared/params');
const { createProvider, redact } = require('../lib/provider');
const { createStore } = require('../lib/evidence-store');
const { report } = require('../lib/research/limits');
const { createClient } = require('../lib/earnings-transcripts/client');
const { createSameCompany } = require('../lib/earnings-transcripts/identity');
const { approval } = require('../lib/earnings-transcripts/benchmark');
const { ingestCompany, Denied } = require('../lib/earnings-transcripts/ingest');
const config = require('../lib/earnings-transcripts/ingest-config.json');
const { operatingSymbols } = require('./benchmark-transcripts');
const { memoryStore } = require('./ingest-sec');

const DECISION = path.join(__dirname, '../../docs/handoff/transcript-decision.json');
const safe = e => redact(e.message).replace(/https?:\/\/\S+/g, '[link]');

/**
 * Switched on once by a recent PROCEED; after that the flag stands (part A judges the service, and every
 * stored record is still checked), so nobody has to re-run the benchmark every month.
 */
async function switchedOn(store, decision, now = Date.now()) {
  const flag = await store.getFlag('transcripts_store');
  if (flag.state === 'FAILED') throw new Error(`flags: ${flag.reason}`);
  if (flag.data?.value === 'on') return { on: true };
  if (flag.data?.value === 'off') return { on: false, reason: 'switched off' };
  const ok = approval(decision, { now });
  if (!ok.approved) return { on: false, reason: ok.reason };
  const set = await store.setFlag('transcripts_store', 'on', 'ingest-transcripts');
  if (set.state !== 'OK') throw new Error(`switch: ${set.reason}`);
  return { on: true };
}

async function run({ symbols, client, store, sameCompany, now = Date.now(), log = console.log }) {
  const total = { companies: symbols.length, stored: 0, unchanged: 0, unavailable: 0, rejected: 0, deferred: 0, turns: 0, failed: 0 };
  for (const [i, symbol] of symbols.entries()) {
    try {
      const c = await ingestCompany({ symbol, client, store, sameCompany, now });
      for (const k of Object.keys(c)) total[k] += c[k];
      log(`  company ${i + 1}/${symbols.length}: ${JSON.stringify(c)}`);
    } catch (e) {
      if (e instanceof Denied) throw new Error(`Equibles refused the key (${e.message})`);
      total.failed++;
      log(`  company ${i + 1}/${symbols.length}: FAILED ${safe(e)}`);
    }
  }
  log(`Transcripts: ${JSON.stringify(total)}`);
  return total;
}

async function holdings() {
  const { createClient: redisClient } = require('redis');
  const redis = redisClient({ url: process.env.REDIS_URL });
  await redis.connect();
  try { return operatingSymbols(JSON.parse((await redis.get('portfolio')) || '{}')); }
  finally { await redis.quit(); }
}

async function main() {
  if (PARAMS.switches.systemHalt) return console.log('systemHalt is on: nothing fetched.');
  const trial = process.env.DRY_RUN === 'true';
  const real = createStore();
  const client = createClient({ provider: createProvider({ reserve: real.reserve }), apiKey: process.env.EQUIBLES_API_KEY });
  let store = real;
  if (trial) store = memoryStore();
  else {
    const home = await real.getFlag('research_store');
    if (home.data?.value !== 'neon') throw new Error('research data is not on Neon yet: transcripts are stored only there');
    const size = await real.usage();
    if (size.state === 'OK' && report(size.data).pauseLoading) throw new Error('database nearly full: loading is paused');
    const gate = await switchedOn(real, fs.existsSync(DECISION) ? JSON.parse(fs.readFileSync(DECISION, 'utf8')) : null);
    if (!gate.on) return console.log(`Transcript storage is not switched on: ${gate.reason}`);
  }
  const all = await holdings();
  if (!all.length) throw new Error('no operating holdings found');
  const total = await run({ symbols: trial ? all.slice(0, config.trialCompanies) : all, client, store, sameCompany: createSameCompany() });
  if (trial) console.log('Trial only: no transcript was saved.');
  if (total.failed || (trial && !total.stored)) process.exitCode = 1;
}

if (require.main === module) main().catch(e => { console.error(`Transcript ingest stopped: ${safe(e)}`); process.exit(1); });

module.exports = { run, switchedOn };
