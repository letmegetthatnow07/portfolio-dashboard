'use strict';
/** The shock replay: rate-limit retries, one history per ticker, and EDGAR dates. */
const { getRetrying, once, filingDatesFrom } = require('../scripts/shock-check');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };

const d = filingDatesFrom({ form: ['8-K', '10-Q', '8-K'], filingDate: ['2026-05-07', '2026-05-07', '2026-06-01'], items: ['2.02,9.01', '', '5.02'] });
t(d.filings.length === 2 && d.reports.join() === '2026-05-07', '8-K dates, and results releases from item 2.02', d);

(async () => {
  const limited = Object.assign(new Error('limited'), { response: { status: 429, headers: {} } });
  let calls = 0; const waits = [];
  const ok = await getRetrying('u', {}, { get: async () => { if (++calls < 3) throw limited; return 'data'; }, sleep: async ms => waits.push(ms) });
  t(ok === 'data' && calls === 3 && waits[1] > waits[0], 'a 429 is retried with longer waits', waits);
  let other = 0;
  await getRetrying('u', {}, { get: async () => { other++; throw new Error('404'); }, sleep: async () => {} }).catch(() => {});
  t(other === 1, 'other errors are not retried');
  let loads = 0; const load = once(async k => { loads++; return k; });
  await Promise.all([load('A'), load('A'), load('B')]);
  t(loads === 2, 'each ticker is fetched once');
  console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} shock-replay tests passed`);
  process.exit(fail ? 1 : 0);
})();
