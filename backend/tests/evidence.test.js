'use strict';
const E = require('../lib/sec/evidence');
const { report, symbolsToCheck, coverage } = require('../scripts/evidence-report');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

t(E.applicability('6022') === 'NOT_APPLICABLE' && E.applicability('6798') === 'NOT_APPLICABLE' && E.applicability('3674') === 'APPLICABLE' && E.applicability(null) === 'UNKNOWN', 'company type');

const q = (end, val, filed = end) => ({ start: new Date(Date.parse(end) - 90 * 86400000).toISOString().slice(0, 10), end, val, filed });
const ends = ['2024-12-31', '2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'];
const shares = ends.map(e => q(e, 1000));
const gaapShares = { WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [...shares.slice(0, 7), q('2026-09-30', 1050)] } } };
t(Math.abs(E.dilution(gaapShares).change - 0.05) < 1e-9, 'dilution against the same quarter a year earlier', E.dilution(gaapShares));
const hist = E.shareHistory({ WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares } } });
const sale = (date, n, plan = false) => ({ form: '4', rows: [{ owner: 'a', code: 'S', date, shares: n, price: 10, plan }] });
let w = E.insiderWindows([sale('2026-11-01', 20), sale('2026-03-01', 10), sale('2025-09-01', 5), sale('2025-03-01', 5), sale('2026-11-02', 500, true)], hist, '2026-12-25');
t(w.state === 'OK' && w.latestIsHighest === true && w.timesPreviousHigh === 2 && w.windows[0].noPlan === 20 && w.windows[0].planned === 500 && w.windows[0].pct === null, 'highest of four; planned apart; no percentage without a real share count', w);
w = E.insiderWindows([sale('2026-11-01', 8), sale('2026-03-01', 10)], hist, '2026-12-25');
t(w.latestIsHighest === false, 'not above every earlier window');
w = E.insiderWindows([sale('2026-11-01', 20)], hist, '2026-12-25', [{ end: '2026-09-30', val: 2000 }]);
t(w.windows[0].pct === 0.01 && w.windows[0].sellers === 1, 'percentage uses shares outstanding, not the EPS average', w.windows[0]);
w = E.insiderWindows([], hist, '2026-12-25');
t(w.state === 'OK' && w.latestIsHighest === false, 'checked, nothing sold');
t(E.insiderWindows([], hist.slice(-2), '2026-12-25').state === 'UNKNOWN', 'short history: unknown');
t(E.insiderWindows([], E.shareHistory({ WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [...shares.slice(0, 7), q('2026-09-30', 4000)] } } }), '2026-12-25').state === 'UNKNOWN', 'split: unknown');

const d = (start, end, val) => ({ start, end, val, filed: end });
const usd = (fy, cur, prev) => ({ units: { USD: [d('2025-01-01', '2025-12-31', fy), d('2025-01-01', '2025-09-30', prev), d('2026-01-01', '2026-09-30', cur)] } });
const gm = E.grossMargin({ Revenues: usd(1000, 900, 700), CostOfRevenue: usd(600, 450, 420) });
t(Math.abs(gm.value - (1200 - 630) / 1200) < 1e-9, 'trailing gross margin', gm);

t(symbolsToCheck(' lly, goog ', '').join() === 'LLY,GOOG' && symbolsToCheck('', 'Date,Symbol\n2026-12-23,OLD\n2026-12-24,A\n2026-12-24,B').join() === 'A,B', 'symbol selection');

(async () => {
  const bank = await report('BNK', '2026-12-25', { cikOf: async () => '0000000001', get: async u => ({ data: u.includes('submissions') ? { sic: '6022', sicDescription: 'State commercial banks' } : {} }) });
  t(bank.includes('NOT_APPLICABLE') && !bank.includes('Cash'), 'a bank is not forced through the formulas', bank);
  const facts = { facts: { 'us-gaap': { ...gaapShares, Revenues: usd(1000, 900, 700), NetCashProvidedByUsedInOperatingActivities: usd(400, 360, 280), PaymentsToAcquirePropertyPlantAndEquipment: usd(100, 120, 70) } } };
  const out = await report('OK', '2026-12-25', { cikOf: async () => '0000000002', get: async u => {
    if (u.includes('companyfacts')) return { data: facts };
    return { data: { sic: '3674', filings: { recent: { form: [], filingDate: [], accessionNumber: [], primaryDocument: [] }, files: [] } } };
  } });
  t(out.includes('free USD 0.00bn') && out.includes('Insiders: 0 filings') && out.includes('APPLICABLE'), 'end to end', out);
  const down = await report('X', '2026-12-25', { cikOf: async () => '0000000003', get: async () => { const e = new Error('x'); e.response = { status: 403 }; throw e; } });
  t(down.includes('SEC answered 403'), 'a refusal is reported, not hidden');
    const inst = (end, val) => ({ end, val, filed: end });
  const bs = E.resilience({ CashAndCashEquivalentsAtCarryingValue: { units: { USD: [inst('2026-09-30', 50)] } }, InventoryNet: { units: { USD: [inst('2025-09-30', 100), inst('2026-09-30', 150)] } } }, '2026-12-25');
  t(bs.cash.val === 50 && bs.debtLong === null && bs.inventoryChange === 0.5 && bs.interestCover === null, 'not reported is not zero', bs);
  const sum = coverage([['A', '### A\n- No SEC company number'], ['B', '### B\n- Cash flow: x']]);
  t(sum.includes('| Cash flow not usable | 1 | B |') && sum.includes('| Examined | 2 |'), 'coverage summary', sum);
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} evidence tests passed`);
  process.exit(fail ? 1 : 0);
})();
