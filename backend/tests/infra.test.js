'use strict';
// node backend/tests/infra.test.js   (market calendar, SEC client, industry classification)  No network.
const cal = require('../lib/market-calendar');
const sec = require('../lib/shared/sec');
const ind = require('../lib/industry');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, x ?? '')); };
const quiet = () => {};
(async () => {
  const S = (o) => cal.sessionStatus({ log: quiet, force: false, ...o });
  const at = (iso) => Date.parse(iso);
  const none = async () => [];
  t((await S({ now: at('2026-12-16T22:00:00Z'), fetchUpcoming: none })).state === 'OPEN', 'normal weekday after close = OPEN');
  t((await S({ now: at('2026-12-16T15:00:00Z'), fetchUpcoming: none })).state === 'SESSION_NOT_COMPLETE', 'weekday 10:00 ET = SESSION_NOT_COMPLETE');
  t((await S({ now: at('2026-12-19T22:00:00Z'), fetchUpcoming: none })).state === 'CLOSED', 'Saturday = CLOSED');
  t((await S({ now: at('2026-12-25T22:00:00Z'), fetchUpcoming: async () => [{ date: '2026-12-25', status: 'closed', exchange: 'NYSE', name: 'Christmas' }] })).state === 'CLOSED', 'listed holiday = CLOSED');
  const early = await S({ now: at('2026-11-27T19:00:00Z'), fetchUpcoming: async () => [{ date: '2026-11-27', status: 'early-close', exchange: 'NYSE' }] });
  t(early.state === 'EARLY_CLOSE', 'early close day, 14:00 ET (after 13:05) = EARLY_CLOSE (complete)', early.state);
  const early2 = await S({ now: at('2026-11-27T17:30:00Z'), fetchUpcoming: async () => [{ date: '2026-11-27', status: 'early-close', exchange: 'NYSE' }] });
  t(early2.state === 'SESSION_NOT_COMPLETE', 'early close at 12:30 ET is not complete');
  const fail1 = await S({ now: at('2026-12-16T22:00:00Z'), fetchUpcoming: async () => { throw new Error('boom apiKey=SECRET123'); } });
  t(fail1.state === 'CALENDAR_UNKNOWN' && !/SECRET123/.test(JSON.stringify(fail1)), 'provider failure = CALENDAR_UNKNOWN, key redacted');
  t((await S({ now: at('2026-12-19T22:00:00Z'), force: true })).state === 'OPEN', 'FORCE_RUN is always OPEN');
  t(cal.sessionDate(at('2026-12-17T01:00:00Z')) === '2026-12-16', 'session date is New York, not UTC');
  t(cal.sessionDate(at('2026-07-01T03:30:00Z')) === '2026-06-30', 'session date correct in summer time too');
  const memo = {}; const rc = { get: async k => memo[k] ?? null, set: async (k, v) => { memo[k] = v; } };
  let calls = 0; const cnt = async () => { calls++; return []; };
  await S({ now: at('2026-12-16T22:00:00Z'), fetchUpcoming: cnt, redisClient: rc }); await S({ now: at('2026-12-16T22:00:00Z'), fetchUpcoming: cnt, redisClient: rc });
  t(calls === 1, 'holiday lookup is cached per date');

  sec._reset();
  const old = process.env.SEC_CONTACT_EMAIL;
  delete process.env.SEC_CONTACT_EMAIL;
  t(/contact-not-configured/.test(sec.userAgent()), 'missing contact is visible in the User-Agent');
  process.env.SEC_CONTACT_EMAIL = 'me@example.com';
  t(/contact-not-configured/.test(sec.userAgent()), 'placeholder example.com contact is rejected');
  process.env.SEC_CONTACT_EMAIL = 'jake@realdomain.org';
  t(sec.userAgent().includes('jake@realdomain.org'), 'real contact is used');
  let dl = 0; const fetcher = async () => { dl++; return { 0: { ticker: 'crwd', cik_str: 1535527 }, 1: { ticker: 'LLY', cik_str: 59478 } }; };
  t(await sec.getCik('CRWD', { fetcher }) === '0001535527' && await sec.getCik('lly', { fetcher }) === '0000059478', 'ticker->CIK, padded, case-insensitive');
  t(dl === 1, 'ticker map downloaded once per process');
  t(await sec.getCik('NOPE', { fetcher }) === null, 'unknown ticker = null');
  sec._reset(); const stored = {};
  const redis = { get: async k => stored[k] ?? null, set: async (k, v) => { stored[k] = v; } };
  await sec.getCik('LLY', { fetcher, redis }); sec._reset(); dl = 0;
  t(await sec.getCik('LLY', { fetcher, redis }) === '0000059478' && dl === 0, 'second process reads the Redis copy, no download');
  sec._reset();
  let threw = false; try { await sec.getCik('LLY', { fetcher: async () => { throw new Error('down'); } }); } catch (_) { threw = true; }
  t(threw, 'a failed map download throws (callers decide), not an empty map');
  if (old === undefined) delete process.env.SEC_CONTACT_EMAIL; else process.env.SEC_CONTACT_EMAIL = old;

  const C = (...l) => ind.classifyDetailed(...l);
  t(C('Banks - Regional').state === 'MODEL_NOT_APPLICABLE' && C('Banks - Regional').key === 'BANKS', 'banks are outside the model');
  t(C('Insurance - Life').key === 'INSURANCE' && C('Insurance - Life').state === 'MODEL_NOT_APPLICABLE', 'insurers are outside the model');
  t(C('REIT - Industrial').key === 'REITS' && C('REIT - Industrial').state === 'MODEL_NOT_APPLICABLE', 'REITs are outside the model');
  t(C('Asset Management').key === 'ASSET_MGMT' && C('Capital Markets', 'Financial Services').key === 'ASSET_MGMT', 'asset managers/brokers are outside the model');
  t(C('Software - Application', 'Technology').key === 'SOFTWARE' && C('Software - Application', 'Technology').confidence !== 'NONE', 'software classified');
  t(C('Semiconductors', 'Software').state === 'MIXED_MODEL', 'conflicting specialised labels = MIXED_MODEL, not a silent pick');
  t(C().state === 'CLASSIFICATION_UNVERIFIED' && C('Technology').state === 'CLASSIFICATION_UNVERIFIED', 'no label / too generic = UNVERIFIED');
  t(C('Specialty Industrial Machinery').state === 'GENERAL_VERIFIED', 'ordinary operating business = GENERAL_VERIFIED');
  t(ind.classifyIndustry('Semiconductors') === 'SEMIS' && ind.profileOf('SEMIS').cyclical === true, 'classifyIndustry keeps its old signature');
  t(ind.profileOf('NOT_A_KEY').label === 'Unclassified', 'unknown key never throws');
  t(ind.industryChecks('SOFTWARE', { revG: 0.3, fcfM: 0.2 }).part > 90 && ind.industryChecks('GENERAL', {}).part === null, 'industry checks: scored for software, absent for general');

  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} infra tests passed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
