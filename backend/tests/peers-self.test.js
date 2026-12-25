'use strict';
/** No stock is ever compared with itself, on the nightly run or right after it is added on the dashboard. */
const fs = require('fs'), path = require('path');
const mb = require('../lib/multibagger');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
(async () => {
  const key = 'XLK', group = mb.constituentsFor(key), subject = group[0];          // whatever the list holds
  const ids = s => (s === 'TWIN' ? group[0] : s);                                   // TWIN = second share class
  let r = await mb.peersWithout(key, subject, ids);
  t(r.member === true && !r.others.includes(subject) && r.others.length === group.length - 1, 'member is left out', r);
  r = await mb.peersWithout(key, 'TWIN', ids);
  t(r.member === true && !r.others.includes(subject), 'another share class is left out too', r);
  t((await mb.peersWithout(key, group[1], ids)).others.includes(subject), 'it stays a peer for others');
  t((await mb.peersWithout(key, 'OUTSIDER', ids)).member === false, 'outsider');
  t((await mb.peersWithout(key, 'OUTSIDER', () => { throw new Error('down'); })).member === null, 'cannot check');

  const data = { [key]: { price: 'p', fund: 'WITH-SELF' } };
  const view = (symbol, fund, cikOf = ids) => mb.sectorViewFor({ data, fund, symbol, key, cikOf });
  t((await view(subject, { data: {} }))[key].fund === null, 'just added: unknown, never the self-including figure');
  t((await view(subject, { data: { [`${key}~${subject}`]: { asOf: new Date().toISOString(), assessment: 'WITHOUT' } } }))[key].fund === 'WITHOUT', 'own-excluded reading used');
  t((await view(subject, { data: { [`${key}~${subject}`]: { asOf: '2020-01-01', assessment: 'OLD' } } }))[key].fund === null, 'stale reading not used');
  t((await view('OUTSIDER', { data: {} }))[key].fund === 'WITH-SELF' && data[key].fund === 'WITH-SELF', 'others unchanged, store untouched');

  // every place that screens with sector data must go through this rule
  for (const f of ['api/portfolio/multibagger.js', 'api/portfolio/watchlist.js']) {
    const code = fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
    t(code.includes('sectorViewFor') && !/sectorHealth: sectorCache/.test(code), `${f} leaves the company out`);
  }
  console.log(fail ? `FAILED ${fail}` : `OK: ${pass} peers-self tests passed`);
  process.exit(fail ? 1 : 0);
})();
