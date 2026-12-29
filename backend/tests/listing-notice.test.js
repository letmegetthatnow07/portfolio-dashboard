'use strict';
/**
 * Item 3.01 on short passages from real filings (sec.gov), trimmed:
 *  Culp 8-K, 23 Feb 2026 (accession 0001193125-26-062497): voluntary NYSE to Nasdaq move.
 *  NexGel and Versus Systems 8-Ks, 2026: Nasdaq minimum bid price deficiency.
 *  Cloudastructure 8-K, 17 Aug 2026: deficiency and cure reported together.
 */
const { classifyListingNotice, applyNotice } = require('../lib/listing-notice');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const head = 'Item 3.01. Notice of Delisting or Failure to Satisfy a Continued Listing Rule or Standard; Transfer of Listing. ';

const culp = '<p>Transfer of Stock Exchange Listing to Nasdaq</p><p>intention to voluntarily withdraw the listing of the Company&#8217;s common stock and transfer the listing to Nasdaq</p>';
const nexgel = head + 'the Company received a deficiency letter from the Nasdaq Listing Qualifications Department; the closing bid price has been below the minimum $1.00 per share required.';
const versus = head + 'Nasdaq issued a deficiency letter: the closing bid price has been below the minimum $1.00 per share. To regain compliance the price must recover. The deficiency letter has no immediate effect.';
const cured = head + 'Nasdaq notified the Company that it was not in compliance with the minimum bid price requirement. Accordingly, the Company has regained compliance with Nasdaq Listing Rule 5550(a)(2), and this matter is closed. ' + 'x'.repeat(60);

t(classifyListingNotice(culp) === 'voluntary', 'exchange move');
t(classifyListingNotice(head + culp + 'y'.repeat(100)) === 'voluntary', 'the item title alone does not count as trouble');
t(classifyListingNotice(nexgel) === 'trouble' && classifyListingNotice(versus) === 'trouble', 'deficiency letters', [classifyListingNotice(nexgel), classifyListingNotice(versus)]);
t(classifyListingNotice(cured) === 'unclear', 'deficiency already cured: review');
t(classifyListingNotice('') === 'unclear' && classifyListingNotice(head + 'The Company will voluntarily delist and deregister its shares.' + 'z'.repeat(200)) === 'unclear', 'unreadable or going dark: review');

const event = { item: '3.01', hint: 'critical', label: 'DELISTING NOTICE', scoreAdj: -5 };
const out = k => applyNotice(event, k);
t(out('trouble').event.hint === 'critical' && out('trouble').review, 'trouble stays critical');
t(out('voluntary').event.hint === 'info' && out('voluntary').event.scoreAdj === 0 && !out('voluntary').review, 'a voluntary move costs nothing');
t(out('unclear').event.hint === 'negative' && out('unclear').review, 'unclear is reviewed, not sold');
console.log(fail ? `FAILED ${fail} of ${pass + fail}` : `OK: ${pass} listing-notice tests passed`);
process.exit(fail ? 1 : 0);
