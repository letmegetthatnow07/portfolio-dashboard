'use strict';
/** Hand-calculated fixtures: Q1=100, 6M=250, 9M=450, year=700 -> quarters 100, 150, 200, 250. */
const { quarterHistory, priorYearQuarter } = require('../lib/sec/quarters');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const tol = { disputeTolerance: 0.005 };
const f = (start, end, val, publicAt, accession = publicAt) => ({ start, end, val, publicAt, accession });
const q1 = f('2025-01-01', '2025-03-31', 100, '2025-05-01');
const h1 = f('2025-01-01', '2025-06-30', 250, '2025-08-01');
const m9 = f('2025-01-01', '2025-09-30', 450, '2025-11-01');
const fy = f('2025-01-01', '2025-12-31', 700, '2026-02-20');
const hist = facts => quarterHistory([{ tag: 'x', facts }], tol);
const values = rows => rows.map(r => r.value).join(',');

t(values(hist([q1, h1, m9, fy])) === '100,150,200,250', 'four quarters', hist([q1, h1, m9, fy]));
t(hist([q1, h1, m9, fy])[3].publicAt === '2026-02-20', 'Q4 is known only when the annual report is public');
t(hist([q1, h1, m9, fy])[1].start === '2025-04-01', 'derived quarter starts the day after the earlier period');
t(values(hist([q1, m9, fy])) === '100,250', 'no 6-month figure: Q2 and Q3 are absent, not guessed', hist([q1, m9, fy]));
t(values(hist([q1, f('2025-01-01', '2025-06-30', 40, '2025-08-01')])) === '100,-60', 'a negative quarter stays negative');
t(values(hist([f('2025-01-01', '2025-03-31', 0, '2025-05-01')])) === '0', 'zero is a real value');

const restated = hist([q1, h1, f('2025-01-01', '2025-06-30', 260, '2026-03-01')]);
t(values(restated) === '100,150,160' && restated[2].publicAt === '2026-03-01', 'a restatement is a new row, the old one stays', restated);

const clash = hist([q1, h1, f('2025-04-01', '2025-06-30', 170, '2025-08-01')]);
t(clash.find(r => r.end === '2025-06-30').disputed === true, 'reported and subtracted quarter disagree: disputed');
t(hist([f('2024-10-01', '2025-03-31', 5, '2025-05-01')]).length === 0, 'a lone 6-month figure gives no quarter');

const list = hist([f('2024-01-01', '2024-03-31', 80, '2024-05-01'), q1]);
t(priorYearQuarter(list, list[1], 20)?.value === 80, 'same quarter last year, by date');
t(priorYearQuarter(list, list[0], 20) === null, 'no earlier year: null');

console.log(fail ? `FAILED ${fail}` : `OK: ${pass} sec-quarters tests passed`);
process.exit(fail ? 1 : 0);
