'use strict';
const { evaluateThesis, salesEvidence, classifyGoingConcern } = require('../lib/thesis');
const { S, mb } = require('./helpers');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const AS = '2026-12-27';
const ends = ['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31', '2025-09-30', '2025-06-30', '2025-03-31', '2024-12-31', '2024-09-30', '2024-06-30'];
const q = (concept, values, unit = 'USD') => values.map((value, i) => ({ concept, value, unit, state: 'OK', period_end: ends[i], public_at: `${ends[i]}T00:00:00Z` }));
const flat = v => Array(10).fill(v);
const healthy = over => {
  const d = { revenue: [110, 110, 110, 110, 100, 100, 100, 100, 100, 100], gross: flat(60), /* margin, percent */ ocf: flat(20), capex: flat(5), op: flat(30), int: flat(1), ...over };
  return [...q('q:revenue', d.revenue), ...q('q:grossProfit', d.gross.map((m, i) => m * d.revenue[i] / 100)), ...q('q:ocf', d.ocf), ...q('q:capex', d.capex),
    ...q('q:operatingIncome', d.op), ...q('q:interestExpense', d.int),
    { concept: 'CommonStockSharesOutstanding', value: d.sharesNow || 101, unit: 'shares', state: 'OK', period_end: ends[0], public_at: ends[0] },
    { concept: 'CommonStockSharesOutstanding', value: 100, unit: 'shares', state: 'OK', period_end: ends[4], public_at: ends[4] }];
};
const screen = { qualityGate: { state: 'PASS' }, thesis: { brokenReasons: [] } };
const covered = { splits: [], statuses: [{ as_of: '2026-11-05T00:00:00Z', payload: { state: 'OK' } }], snapshots: [{ as_of: '2026-11-05T00:00:00Z', payload: { form: '10-Q', accession: 'a', url: 'u', flags: [] } }] };
const get = (over, s = screen) => evaluateThesis(healthy(over), s, AS, covered);
const of = (r, id) => r.rules.find(x => x.id === id).state;

t(get({}).state === 'INTACT', 'healthy', get({}));
let r = get({ gross: [50, 50, ...Array(8).fill(60)] });
t(of(r, 'gross_margin') === 'BROKEN' && r.state === 'BROKEN', 'margin down 10 points for two quarters', r);
t(of(get({ gross: [50, ...Array(9).fill(60)] }), 'gross_margin') === 'WATCH', 'one quarter: watch');
t(of(get({ gross: [56, 56, ...Array(8).fill(60)] }), 'gross_margin') === 'INTACT', 'under five points: intact');
t(of(get({ ocf: [1, 1, 1, 1, 20, 20, 20, 20, 20, 20] }), 'free_cash_turned_negative') === 'BROKEN', 'free cash turned negative');
t(of(get({ sharesNow: 106 }), 'share_count') === 'BROKEN' && of(get({ sharesNow: 400 }), 'share_count') === 'UNVERIFIED', 'dilution, but not a split');
// weak cover: the balance sheet decides, and missing debt is never zero
const bsheet = (name, value) => ({ concept: `b:${name}`, value, unit: 'USD', state: 'OK', period_end: ends[0], public_at: ends[0] });
const cover = (...sheet) => evaluateThesis([...healthy({ int: flat(20) }), ...sheet], screen, AS, covered).rules.find(x => x.id === 'interest_cover');
t(cover(bsheet('cash', 100), bsheet('debtCurrent', 10), bsheet('debtNoncurrent', 20)).state === 'WATCH', 'verified net cash: watch');
t(cover(bsheet('cash', 100), bsheet('debtNoncurrent', 20), bsheet('liabilitiesCurrent', 60)).state === 'WATCH', 'cash covers current liabilities and long-term debt');
t(cover(bsheet('cash', 100), bsheet('debtNoncurrent', 200)).state === 'BROKEN', 'net debt: broken');
t(cover(bsheet('cash', 100), bsheet('debtNoncurrent', 20)).state === 'UNVERIFIED' && cover().state === 'UNVERIFIED', 'debt not fully known: unverified');
t(/1\.5x/.test(cover(bsheet('cash', 100), bsheet('debtCurrent', 10), bsheet('debtNoncurrent', 20)).detail), 'the weak figure stays visible');
// cash-flow notes change no state
const note = over => get(over).rules.find(x => x.id === 'free_cash_turned_negative');
t(note({ ocf: flat(1) }).state === 'INTACT' && /negative in both years/.test(note({ ocf: flat(1) }).detail), 'persistent burn is noted');
t(/year earlier/.test(note({ ocf: [10, 10, 10, 10, 20, 20, 20, 20, 20, 20] }).detail), 'falling margin is noted', note({ ocf: [10, 10, 10, 10, 20, 20, 20, 20, 20, 20] }));
const late = evaluateThesis(healthy({}), screen, AS, { statuses: [{ as_of: '2026-11-01', payload: { state: 'INSUFFICIENT_HISTORY' } }, { as_of: '2027-01-15', payload: { state: 'OK' } }], snapshots: covered.snapshots });
t(late.rules.find(x => x.id === 'going_concern').state === 'UNVERIFIED', 'a later ingest status is not visible yet');
r = evaluateThesis([], screen, AS);
t(r.state === 'UNVERIFIED' && !r.rules.some(x => x.id !== 'quality_gate' && x.id !== 'screen_breaks' && x.state === 'INTACT'), 'no facts is never intact', r);
t(get({}, { qualityGate: { state: 'PASS' }, thesis: { brokenReasons: ['SECTOR_BROKEN'] } }).state === 'BROKEN', 'screen break carries through');
t(evaluateThesis(healthy({}), screen, '2024-07-01').rules[0].state === 'INSUFFICIENT_HISTORY', 'facts published later are invisible');
// revenue floor: 8%, two quarters against the same quarter a year earlier
const sales = (a, b) => ({ revenue: [a, b, 100, 100, 100, 100, 100, 100, 100, 100] });
t(of(get(sales(107, 107)), 'revenue_growth') === 'BROKEN', 'two quarters under 8%');
t(of(get(sales(107, 120)), 'revenue_growth') === 'WATCH' && of(get(sales(108, 108)), 'revenue_growth') === 'INTACT', 'one quarter: watch; 8% is enough');
t(of(get({ revenue: [50, 50, 50, 50, 0, 0, 0, 0, 0, 0] }), 'revenue_growth') === 'UNVERIFIED', 'zero a year earlier: no growth figure');
t(of(get({ revenue: flat(0).map((v, i) => (i < 2 ? 0 : 100)) }), 'revenue_growth') === 'BROKEN', 'sales disappeared');
t(of(evaluateThesis(q('q:revenue', [5, 4]), screen, AS), 'revenue_growth') === 'INSUFFICIENT_HISTORY', 'first commercial sales: too early');
const gap = healthy(sales(120, 120)).filter(x => !(x.concept === 'q:revenue' && x.period_end === ends[1]));
t(of(evaluateThesis(gap, screen, AS), 'revenue_growth') === 'INSUFFICIENT_HISTORY', 'missing quarter');
const restated = [...healthy(sales(120, 120)), { concept: 'q:revenue', value: 90, unit: 'USD', state: 'OK', period_end: ends[0], public_at: '2026-12-01T00:00:00Z' }];
t(of(evaluateThesis(restated, screen, AS), 'revenue_growth') === 'WATCH' && of(evaluateThesis(restated, screen, '2026-11-01'), 'revenue_growth') === 'INTACT', 'a restatement counts only once it is public');
const halves = ['2026-06-30', '2025-12-31', '2025-06-30'].map(e => ({ concept: 'q:revenue', value: 100, unit: 'EUR', state: 'OK', period_end: e, public_at: e }));
t(of(evaluateThesis(halves, screen, AS), 'revenue_growth') === 'INSUFFICIENT_HISTORY', 'half-year foreign filer');
const skew = healthy({}).filter(x => !(x.concept === 'q:interestExpense' && x.period_end === ends[2]));
t(of(evaluateThesis(skew, screen, AS), 'interest_cover') === 'UNVERIFIED', 'interest and profit periods must match');

// what the filings say about sales
t(salesEvidence(q('q:revenue', [5]), AS).state === 'REPORTED' && salesEvidence(q('q:ocf', [-5, -5]), AS).state === 'NONE' && salesEvidence([], AS).state === 'UNKNOWN', 'reported, none, unknown');
t(salesEvidence(q('q:revenue', [0, 9]), AS).state === 'ENDED', 'sales stopped');
const noSales = prev => S({ held: false, source: 'watchlist', q: null, prev, est: mb.parseEstimates([]), m: Object.fromEntries(Object.keys(require('./helpers').metric()).filter(k => !/pe|ps/i.test(k) || /shares/i.test(k)).map(k => [k, /revenue/i.test(k) ? null : require('./helpers').metric()[k]]).concat(['peTTM', 'peBasicExclExtraTTM', 'peExclExtraTTM', 'peNormalizedAnnual', 'psTTM', 'psAnnual', 'revenueGrowthTTMYoy', 'revenueGrowthQuarterlyYoy', 'revenueGrowth3Y', 'revenueGrowth5Y', 'revenuePerShareTTM', 'revenuePerShareAnnual'].map(k => [k, null]))) });
let a = noSales(null), b = noSales(a), c = noSales(b);
t(a.noDataCode === 'PRE_REVENUE' && !b.stale && !c.stale && c.noDataCode === 'PRE_REVENUE', 'a pre-revenue company never turns stale on its own earlier result', [a.noDataCode, b.stale, b.reasons?.[0]]);

const oldStyle = { status: 'FAIL', verdict: 'UNPROVEN_PROFITABILITY', score: null, stale: true, staleSince: new Date().toISOString() };
const cleared = noSales(oldStyle);
t(!cleared.stale && cleared.noDataCode === 'PRE_REVENUE', 'an older unscored result does not count as past sales', [cleared.stale, cleared.noDataCode]);
// going concern
const doubt = 'These conditions raise substantial doubt about our ability to continue as a going concern.';
t(classifyGoingConcern(doubt) === 'BROKEN', 'unrelieved doubt');
t(classifyGoingConcern("Management's plans have alleviated the substantial doubt about our ability to continue as a going concern.") === 'WATCH', 'alleviated');
t(classifyGoingConcern('The substantial doubt about going concern is not alleviated by these plans.') === 'BROKEN', 'not alleviated');
t(classifyGoingConcern('There is substantial doubt about going concern and management intends to take steps to alleviate it.') === 'UNVERIFIED', 'planned relief is ambiguous');
t(classifyGoingConcern('We concluded there is no substantial doubt about our ability to continue as a going concern.') === 'NO_DOUBT', 'negated');
t(classifyGoingConcern('We assess substantial doubt and going concern each quarter.') === 'UNVERIFIED', 'ambiguous');
const snap = (form, flags, as_of = '2026-11-05T00:00:00Z') => ({ as_of, payload: { form, accession: '0001-26-1', url: 'https://www.sec.gov/x', flags } });
const flag = sentence => [{ rule: 'goingConcern', sentence }];
const gc = (snapshots, state = 'OK') => evaluateThesis(healthy({}), screen, AS, { statuses: [{ as_of: '2026-11-05T00:00:00Z', payload: { state } }], snapshots }).rules.find(x => x.id === 'going_concern');
let g = gc([snap('10-Q', flag(doubt))]);
t(g.state === 'BROKEN' && g.evidence[0].sentence === doubt && g.evidence[0].accession === '0001-26-1' && g.evidence[0].url, 'sentence and filing kept', g);
t(gc([snap('10-Q', [])]).state === 'NOT_FOUND' && evaluateThesis(healthy({}), screen, AS, covered).state === 'INTACT', 'nothing found is noted, not proof');
t(gc([snap('10-Q', [])], 'INSUFFICIENT_HISTORY').state === 'UNVERIFIED' && gc([]).state === 'UNVERIFIED' && gc([snap('8-K', [])]).state === 'UNVERIFIED', 'incomplete coverage');
t(gc([snap('20-F', [])]).state === 'NOT_FOUND', 'a 20-F is read like any annual report');
t(gc([snap('40-F', [])]).state === 'UNVERIFIED' && gc([snap('6-K', [], '2026-12-01'), snap('20-F', [], '2026-04-01')]).state === 'UNVERIFIED', 'attachments not read: silence proves nothing');
t(gc([snap('40-F', flag(doubt))]).state === 'BROKEN', 'a warning found in a 40-F still counts');
t(gc([snap('10-Q', [{ rule: 'goingConcernConditional', sentence: doubt }])]).state === 'NOT_FOUND', 'conditional wording is ignored');
const ifrs = [
  ['These events indicate that a material uncertainty exists that may cast significant doubt on the group\'s ability to continue as a going concern.', 'BROKEN'],
  ['A material uncertainty exists which may cast significant doubt on the Company\'s ability to continue as a going concern.', 'BROKEN'],
  ['There are material uncertainties that may cast significant doubt on going concern.', 'BROKEN'],
  ['There are no material uncertainties that may cast significant doubt on the ability to continue as a going concern.', 'NO_DOUBT'],
  ['Management is not aware of any material uncertainties related to going concern.', 'NO_DOUBT'],
  ['These conditions do not cast significant doubt on the going concern assumption.', 'NO_DOUBT'],
  ['The directors assess whether a material uncertainty exists in relation to going concern.', 'UNVERIFIED'],
  ['There is no assurance of funding, which indicates a material uncertainty about going concern.', 'BROKEN'],
];
for (const [sentence, want] of ifrs) t(classifyGoingConcern(sentence) === want, `IFRS ${want}: ${sentence.slice(0, 50)}`, classifyGoingConcern(sentence));
t(gc([snap('10-K', flag(doubt), '2026-03-01'), snap('10-Q', [], '2026-11-05')]).state === 'NOT_FOUND', 'a newer report replaces an older warning');

const eur = healthy({}).map(x => (x.concept === 'q:capex' || x.concept === 'q:interestExpense' ? { ...x, unit: 'EUR' } : x));
const mixed = evaluateThesis(eur, screen, AS, covered).rules;
t(mixed.find(x => x.id === 'free_cash_turned_negative').state === 'INSUFFICIENT_HISTORY' && mixed.find(x => x.id === 'interest_cover').state === 'UNVERIFIED', 'two currencies are never combined');
const share = (over, splits, rows = healthy(over)) => evaluateThesis(rows, screen, AS, { ...covered, splits }).rules.find(x => x.id === 'share_count');
t(share({ sharesNow: 125 }, [{ split_from: 4, split_to: 5 }]).state === 'INTACT', 'a 5-for-4 split is not dilution');
t(share({ sharesNow: 125 }, []).state === 'BROKEN' && share({}, null).state === 'UNVERIFIED', 'no split: dilution; splits unknown: unverified');
const mixedTags = healthy({}).map(x => (x.concept === 'CommonStockSharesOutstanding' && x.period_end === ends[4] ? { ...x, concept: 'EntityCommonStockSharesOutstanding' } : x));
t(share({}, [], mixedTags).state === 'UNVERIFIED', 'two kinds of share count are never compared');
// a quarantined row must not be able to change a thesis
(async () => {
  const good = healthy({}).map((r, i) => ({ ...r, hash: `h${i}` }));
  const bad = { concept: 'q:revenue', value: 1, unit: 'USD', state: 'OK', period_end: ends[0], public_at: '2026-12-01T00:00:00Z', hash: 'bad' };
  const store = held => ({ query: async table => (table === 'financial_facts' ? { state: 'OK', data: [...good, bad] } : { state: held.length ? 'OK' : 'MISSING', data: held }) });
  const { readFiledFacts } = require('../lib/filed-facts');
  const read = async held => evaluateThesis((await readFiledFacts(store(held), 'X')).data, screen, AS, covered).state;
  // one bad quarter gives WATCH (BROKEN needs two); once quarantined it has no effect
  t(await read([]) === 'WATCH' && await read([{ record_ref: 'bad' }]) === 'INTACT', 'quarantined row is ignored');
  t(/readFiledFacts\(evidence, symbol\)/.test(require('fs').readFileSync(require('path').join(__dirname, '../scripts/multibagger-screen.js'), 'utf8')), 'the screener reads through it');
  finish();
})();
function finish() {
console.log(fail ? `FAILED ${fail}` : `OK: ${pass} thesis tests passed`);
process.exit(fail ? 1 : 0);
}
