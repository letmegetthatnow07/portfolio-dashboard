'use strict';
const { cashFlowTTM } = require('../lib/sec/cashflow');
const { parseForm4, aggregate } = require('../lib/sec/form4');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const e = (start, end, val, filed = end) => ({ start, end, val, filed });
// full year 2025, then 9 months of 2026 and of 2025 (plus a single quarter that must be ignored)
const series = (fy, cur, prev) => ({ units: { USD: [e('2025-01-01', '2025-12-31', fy), e('2025-01-01', '2025-09-30', prev),
  e('2026-01-01', '2026-09-30', cur), e('2026-07-01', '2026-09-30', 999999)] } });
const facts = gaap => ({ facts: { 'us-gaap': gaap } });
const good = { NetCashProvidedByUsedInOperatingActivities: series(400, 360, 280), PaymentsToAcquireProductiveAssets: series(100, 120, 70), Revenues: series(1000, 900, 700) };
let r = cashFlowTTM(facts(good), '2026-12-23');
t(r.state === 'OK' && r.ocf === 480 && r.capex === 150 && r.fcf === 330 && r.revenue === 1200, 'TTM by dates: 400 + 360 - 280', r);
r = cashFlowTTM(facts({ ...good, NetCashProvidedByUsedInOperatingActivities: series(-400, -360, -280) }), '2026-12-23');
t(r.state === 'OK' && r.fcf === -630, 'negative cash flow stays negative', r);
const { PaymentsToAcquireProductiveAssets, ...noCapex } = good;
t(cashFlowTTM(facts(noCapex), '2026-12-23').state === 'MISSING', 'missing capex is not zero');
t(cashFlowTTM(facts(good), '2027-09-01').state === 'STALE', 'old filings are stale');
t(cashFlowTTM({ facts: {} }, '2026-12-23').state === 'MISSING', 'no US-GAAP facts');

const tx = (code, date, shares, price) => `<nonDerivativeTransaction><transactionDate><value>${date}</value></transactionDate><transactionCoding><transactionCode>${code}</transactionCode></transactionCoding><transactionAmounts><transactionShares><value>${shares}</value></transactionShares><transactionPricePerShare><value>${price}</value></transactionPricePerShare></transactionAmounts></nonDerivativeTransaction>`;
const doc = (body, extra = '') => `<ownershipDocument>${extra}<rptOwnerCik>1</rptOwnerCik><officerTitle>CEO</officerTitle>${body}</ownershipDocument>`;
const rows = parseForm4(doc(tx('P', '2026-12-10', 100, 50) + tx('A', '2026-12-10', 5, 0) + tx('S', '2026-11-01', 10, 60)));
r = aggregate([{ form: '4', rows }], '2026-12-23');
t(r.bought === 15000 && r.rawBought === 5000 && r.sold === 600 && r.cluster30d === 1, 'P and S only, CEO weighted', r);
r = aggregate([{ form: '4', rows: parseForm4(doc(tx('S', '2026-11-01', 10, 60), '<aff10b5One>1</aff10b5One>')) }], '2026-12-23');
t(r.sold === 300, '10b5-1 sale counts half', r);
r = aggregate([], '2026-12-23');
t(r.state === 'OK' && r.bought === 0 && r.sold === 0, 'checked and found nothing is a real result', r);
t(aggregate([{ form: '4', rows: parseForm4(doc(tx('P', '2026-12-10', 100, ''))) }], '2026-12-23').state === 'FAILED', 'no price is never $1');
r = aggregate([{ form: '4', rows: parseForm4(doc(tx('P', '2026-12-10', 100, 50))) }, { form: '4/A', rows: parseForm4(doc(tx('P', '2026-12-10', 80, 50))) }], '2026-12-23');
t(r.rawBought === 4000, 'a correction replaces the original', r);
r = cashFlowTTM(facts({ ...noCapex, PaymentsToAcquireSomethingElse: series(100, 120, 70) }), '2026-12-23');
t(r.state === 'MISSING' && r.reason.includes('PaymentsToAcquireSomethingElse (to 2026-09-30)'), 'unmapped field is named, not used', r);
// Alphabet's own figures (Q3 2026 release, $ millions): 12 months = 179,551 - 159,804 = 19,747
const g = (fy, cur, prev) => series(fy, cur, prev);
r = cashFlowTTM(facts({ NetCashProvidedByUsedInOperatingActivities: g(164713, 127149, 112311), PaymentsToAcquirePropertyPlantAndEquipment: g(91447, 131953, 63596), Revenues: g(402836, 357269, 289007) }), '2026-12-23');
t(r.state === 'OK' && r.ocf === 179551 && r.capex === 159804 && r.fcf === 19747, 'matches Alphabet published trailing figures', r);
r = aggregate([{ form: '4', rows: parseForm4(doc(tx('S', '2026-11-01', 10, 60), '<aff10b5One>1</aff10b5One>')) }], '2026-12-23');
t(r.plannedRows === 1 && r.plannedUSD === 600 && r.soldUSD === 600, 'planned sales are reported at full value', r);
// fallback capital-spending field: any company, only when the usual ones do not cover the period
r = cashFlowTTM(facts({ ...noCapex, PaymentsToAcquireOtherPropertyPlantAndEquipment: series(100, 120, 70) }), '2026-12-23');
t(r.state === 'OK' && r.capex === 150 && r.capexFallback === true && r.capexYtd === 120, 'fallback used and declared', r);
r = cashFlowTTM(facts({ ...good, PaymentsToAcquireOtherPropertyPlantAndEquipment: series(1, 1, 1) }), '2026-12-23');
t(r.capex === 150 && r.capexFallback === false, 'usual field wins over the fallback', r);
r = parseForm4(doc(tx('S', '2026-11-01', 10, 60), '<isTenPercentOwner>1</isTenPercentOwner>'));
t(r[0].holderOnly === true, '10% holder is not management', r);
t(parseForm4(doc(tx('S', '2026-11-01', 10, 60), '<isTenPercentOwner>1</isTenPercentOwner><isDirector>true</isDirector>'))[0].holderOnly === false, 'a director who owns 10% is management');
const two = parseForm4(doc(tx('S', '2026-11-01', 10, 60) + tx('S', '2026-11-01', 10, 60)));
t(aggregate([{ form: '4', rows: two }], '2026-12-23').sold === 1200, 'two identical lots in one filing are two lots');
t(aggregate([{ form: '4', rows: two }, { form: '4', rows: two }], '2026-12-23').sold === 1200, 'the same filing twice counts once');
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} sec-trial tests passed`);
process.exit(fail ? 1 : 0);
