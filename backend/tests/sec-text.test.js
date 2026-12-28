'use strict';
/** Going-concern wording: US GAAP and IFRS, kept apart from conditional risk wording. */
const { textFlags, rulesId } = require('../lib/sec/text-rules');
const { classifyGoingConcern } = require('../lib/thesis');
const config = require('../lib/sec/sec-config.json');
let pass = 0, fail = 0;
const t = (ok, name, x) => { ok ? pass++ : (fail++, console.log('FAIL', name, JSON.stringify(x) ?? '')); };
const rules = s => textFlags(s, config).map(f => f.rule);
const stated = s => rules(s).join() === 'goingConcern';
const apart = s => rules(s).join() === 'goingConcernConditional';

// US GAAP (ASC 205-40)
for (const s of [
  'These conditions raise substantial doubt about the Company’s ability to continue as a going concern.',
  'We may not be able to fund operations for twelve months, which raises substantial doubt about our ability to continue as a going concern.',
  'If we are unable to obtain financing we will curtail operations, and these factors raise substantial doubt about our ability to continue as a going concern.',
  'Substantial doubt exists about our ability to continue as a going concern within one year after the date the statements would be issued.',
  'Management concluded there is no substantial doubt about the Company’s ability to continue as a going concern.',
]) t(stated(s), `US GAAP kept: ${s.slice(0, 50)}`, rules(s));

// IFRS (IAS 1)
for (const s of [
  'These events indicate that a material uncertainty exists that may cast significant doubt on the Group’s ability to continue as a going concern.',
  'There is a material uncertainty related to conditions that may cast significant doubt on the entity’s ability to continue as a going concern.',
  'The conditions described indicate the existence of a material uncertainty about going concern.',
  'These matters may cast significant doubt upon the Company’s ability to continue as a going concern.',
]) t(stated(s), `IFRS kept: ${s.slice(0, 50)}`, rules(s));

// conditional risk wording: kept, but not under the name the thesis rules act on
for (const s of [
  'If we fail to raise capital, there could be substantial doubt about our ability to continue as a going concern.',
  'Continued losses could raise substantial doubt about our ability to continue as a going concern.',
  'Such events may result in a material uncertainty about our ability to continue as a going concern.',
]) t(apart(s), `conditional set apart: ${s.slice(0, 50)}`, rules(s));

t(rules('The financial statements are prepared on a going concern basis.').length === 0, 'the accounting basis alone is not a flag');
t(rules('We could identify a material weakness.').length === 0, 'other rules still skip hypothetical wording');
const many = `${'We assess substantial doubt about going concern each quarter. '.repeat(9)}These conditions raise substantial doubt about going concern.`;
t(textFlags(many, config)[0].sentence.startsWith('These conditions'), 'a definite statement is never pushed out by the cap');
t(classifyGoingConcern('These conditions raise substantial doubt about our ability to continue as a going concern.') === 'BROKEN', 'thesis rule still reads US wording');
t(classifyGoingConcern('A material uncertainty exists that may cast significant doubt on going concern.') !== 'NO_DOUBT', 'IFRS wording is never read as no doubt');
t(rulesId(config) !== rulesId({ ...config, hypothetical: 'x' }), 'changed rules are detected');

console.log(fail ? `FAILED ${fail}` : `OK: ${pass} sec-text tests passed`);
process.exit(fail ? 1 : 0);
