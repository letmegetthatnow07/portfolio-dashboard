'use strict';
/**
 * Daily: stores the latest earnings-call transcripts of current operating holdings (text goes to Neon).
 * The log is public: counts only, never a company. A trial saves ONE company for real and reads it back to check it.
 */
const fs = require('fs'), path = require('path');
const crypto = require('crypto');
const { PARAMS } = require('../lib/shared/params');
const { createProvider, redact } = require('../lib/provider');
const { createStore } = require('../lib/evidence-store');
const { report } = require('../lib/research/limits');
const { createClient } = require('../lib/earnings-transcripts/client');
const { createSameCompany } = require('../lib/earnings-transcripts/identity');
const { approval } = require('../lib/earnings-transcripts/benchmark');
const { ingestCompany, readTranscripts, versionHash, Denied } = require('../lib/earnings-transcripts/ingest');
const { neonAdapter } = require('../lib/research/neon');
const config = require('../lib/earnings-transcripts/ingest-config.json');
const { operatingSymbols } = require('./benchmark-transcripts');

const DECISION = path.join(__dirname, '../../docs/handoff/transcript-decision.json');
const safe = e => redact(e.message).replace(/https?:\/\/\S+/g, '[link]');

/** Would a PROCEED recorded under these rules still count under the current ones? */
const sameRules = (rules, now) => approval({ decision: 'PROCEED', rules, checkedAt: new Date(now).toISOString() }, { now }).approved;

/**
 * Switched on by a recent PROCEED, and tied to the exact part A rules it passed: it stays on without monthly
 * re-runs, but stops if the judging code or settings change until a new PROCEED exists.
 */
async function switchedOn(store, decision, now = Date.now()) {
  const flag = await store.getFlag('transcripts_store');
  if (flag.state === 'FAILED') throw new Error(`flags: ${flag.reason}`);
  const value = flag.data?.value;
  if (value === 'off') return { on: false, reason: 'switched off' };
  if (value?.state === 'on' && sameRules(value.rules, now)) return { on: true };
  const ok = approval(decision, { now });
  if (!ok.approved) return { on: false, reason: value ? 'part A rules changed: a new PROCEED is needed' : ok.reason };
  const set = await store.setFlag('transcripts_store', { state: 'on', rules: decision.rules }, 'ingest-transcripts');
  if (set.state !== 'OK') throw new Error(`switch: ${set.reason}`);
  return { on: true };
}

/** Reads back what was saved: turn counts and the text fingerprint must match, or the trial fails. */
async function verify(store, symbol) {
  const saved = await readTranscripts(store, symbol);
  const result = { calls: saved.length, turns: 0, withSpeakerNumber: 0, withTimings: 0, withChangeDate: 0, problems: 0 };
  for (const v of saved) {
    result.turns += v.turns.length;
    result.withSpeakerNumber += v.turns.filter(t => t.speaker_index !== null).length;
    result.withTimings += v.turns.filter(t => t.start_seconds !== null).length;
    if (v.details?.transcriptUpdatedAt) result.withChangeDate++;
    if (!v.details || v.turns.length !== v.details.turns || versionHash(symbol, v.accession, v.turns) !== v.hash) result.problems++;
  }
  return result;
}

async function run({ symbols, client, store, sameCompany, now = Date.now(), log = console.log }) {
  const total = { companies: symbols.length, stored: 0, unchanged: 0, unavailable: 0, rejected: 0, deferred: 0, turns: 0, failed: 0 };
  for (const [i, symbol] of symbols.entries()) {
    try {
      const c = await ingestCompany({ symbol, client, store, sameCompany, now });
      for (const k of Object.keys(c)) if (typeof c[k] === 'number') total[k] += c[k];   // 'why' is text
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

/** A new order each day, so when the daily limit runs out it is not always the same companies that miss. */
function dailyOrder(symbols, now = Date.now()) {
  const day = Math.floor(now / 86400000);
  const key = s => crypto.createHash('sha256').update(`${day}|${s}`).digest('hex');
  return [...symbols].sort((a, b) => key(a).localeCompare(key(b)));
}

/** Every call was put off and none was checked: the run did nothing and must not look successful. */
const didNothing = total => total.deferred > 0 && !total.stored && !total.unchanged;

async function holdings() {
  const { createClient: redisClient } = require('redis');
  const redis = redisClient({ url: process.env.REDIS_URL });
  await redis.connect();
  try { return operatingSymbols(JSON.parse((await redis.get('portfolio')) || '{}')); }
  finally { await redis.quit(); }
}

async function main() {
  if (PARAMS.switches.systemHalt) return console.log('systemHalt is on: nothing fetched.');
  const trial = process.env.TRIAL === 'true';
  const store = createStore();
  const home = await store.getFlag('research_store');
  if (home.data?.value !== 'neon') throw new Error('research data is not on Neon yet: transcripts are stored only there');
  const size = await store.usage();
  if (size.state === 'OK' && report(size.data).pauseLoading) throw new Error('database nearly full: loading is paused');
  const decision = fs.existsSync(DECISION) ? JSON.parse(fs.readFileSync(DECISION, 'utf8')) : null;
  if (trial) {                                                  // the trial never switches daily storage on
    const ok = approval(decision);
    if (!ok.approved) throw new Error(`trial needs a current PROCEED: ${ok.reason}`);
  } else {
    const gate = await switchedOn(store, decision);
    if (!gate.on) throw new Error(`transcript storage is not switched on: ${gate.reason}`);
  }
  const neon = neonAdapter();
  if (!neon) throw new Error('NEON_DATABASE_URL is not set');
  await neon.ensureSchema();                                    // adds any new column before writing

  const client = createClient({ provider: createProvider({ reserve: store.reserve }), apiKey: process.env.EQUIBLES_API_KEY });
  const all = await holdings();
  if (!all.length) throw new Error('no operating holdings found');
  const symbols = trial ? all.slice(0, config.trialCompanies) : dailyOrder(all);
  const total = await run({ symbols, client, store, sameCompany: createSameCompany() });
  if (total.failed || didNothing(total)) process.exitCode = 1;
  if (!trial) return;
  for (const symbol of symbols) {
    const check = await verify(store, symbol);
    console.log(`Read back: ${JSON.stringify(check)}`);
    if (!check.calls || check.problems || total.deferred) { console.log('TRIAL FAILED'); process.exitCode = 1; }
    else console.log('TRIAL PASSED: saved and read back correctly.');
  }
}

if (require.main === module) main().catch(e => { console.error(`Transcript ingest stopped: ${safe(e)}`); process.exit(1); });

module.exports = { run, switchedOn, verify, dailyOrder, didNothing };
