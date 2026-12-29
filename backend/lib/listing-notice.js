'use strict';
/**
 * Item 3.01 covers both trouble (a listing standard is not met) and a voluntary move to another exchange.
 * Reads the filing text with the phrase lists in params.layer1.LISTING_NOTICE: 'trouble', 'voluntary' or 'unclear'.
 * Anything mixed, already cured or unreadable is 'unclear' and goes to review.
 */
const { PARAMS } = require('./shared/params');

// The item's printed title itself says "Delisting", "Failure to Satisfy" and "Transfer of Listing": it proves nothing.
const TITLE = /notice of delisting or failure to satisfy (a )?continued listing rule or standard;?( transfer of listing)?\.?/gi;

const plain = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&#160;|&nbsp;|&#xa0;/gi, ' ').replace(/&#8217;|&rsquo;/g, "'").replace(/\s+/g, ' ');

/** The text under the Item 3.01 heading, or the whole filing when there is no heading. */
function section(text) {
  const parts = [];
  for (const m of text.matchAll(/item\s*3\.01/gi)) {
    const rest = text.slice(m.index + m[0].length), next = rest.search(/item\s*(?!3\.01)\d\.\d{2}/i);
    parts.push(next < 0 ? rest : rest.slice(0, next));
  }
  const longest = parts.sort((a, b) => b.length - a.length)[0];
  return longest && longest.trim().length > 200 ? longest : text;
}

function classifyListingNotice(filing) {
  const L = PARAMS.layer1.LISTING_NOTICE;
  const body = section(plain(filing)).replace(TITLE, ' ');
  const has = list => list.some(p => new RegExp(p, 'i').test(body));
  const trouble = has(L.trouble), voluntary = has(L.voluntary), cured = has(L.cured);
  if (trouble && !voluntary && !cured) return 'trouble';
  if (voluntary && !trouble && !cured) return 'voluntary';
  return 'unclear';
}

/** What each answer does to the event, only used when switches.eightKRules is on. */
function applyNotice(event, kind) {
  if (kind === 'trouble') return { event, review: true };                               // stays critical
  if (kind === 'voluntary') return { event: { ...event, hint: 'info', label: 'EXCHANGE TRANSFER', scoreAdj: 0 }, review: false };
  return { event: { ...event, hint: 'negative' }, review: true };
}

module.exports = { classifyListingNotice, applyNotice };
