'use strict';
/** Price series helpers. Bars are {date, close}, split-adjusted as of the day they were fetched. */
const { DAY, daysBetween } = require('./stats');

const addDays = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
function addMonths(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
const sortBars = bars => [...bars].filter(b => b.close > 0).sort((a, b) => (a.date < b.date ? -1 : 1));

/** Last bar on or before a date, no older than maxAgeDays. */
function barOnOrBefore(bars, date, maxAgeDays = Infinity) {
  let lo = 0, hi = bars.length - 1, hit = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].date <= date) { hit = bars[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return hit && daysBetween(hit.date, date) <= maxAgeDays ? hit : null;
}
const barOnOrAfter = (bars, date, maxAgeDays) => { const b = bars.find(x => x.date >= date); return b && daysBetween(date, b.date) <= maxAgeDays ? b : null; };

/** How many of today's shares one share held on `date` has become. splits: [{date, ratio}] */
const splitFactor = (splits, date) => (splits || []).filter(s => s.date > date).reduce((f, s) => f * s.ratio, 1);

/** Daily total returns (price plus dividends) between neighbouring sessions of the calendar only. */
function dailyReturns(bars, dividends, calendar) {
  const session = new Map(calendar.map((d, i) => [d, i])), out = new Map();
  const paid = new Map();
  for (const d of dividends || []) paid.set(d.date, (paid.get(d.date) || 0) + d.amount);
  for (let i = 1; i < bars.length; i++) {
    const a = session.get(bars[i - 1].date), b = session.get(bars[i].date);
    if (a === undefined || b !== a + 1) continue;
    out.set(bars[i].date, (bars[i].close + (paid.get(bars[i].date) || 0)) / bars[i - 1].close - 1);
  }
  return out;
}

module.exports = { addDays, addMonths, sortBars, barOnOrBefore, barOnOrAfter, splitFactor, dailyReturns };
