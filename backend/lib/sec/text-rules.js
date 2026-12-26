'use strict';
/**
 * Fixed phrase rules over filing text. Pure. Every hit is the exact sentence, for a person to read.
 * These are pointers, not verdicts: nothing may score them.
 */
const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–' };

function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|ix:header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|tr|li|h[1-6])>|<br[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex, n) => String.fromCodePoint(parseInt(n, hex ? 16 : 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n');
}

const sentences = text => text.split(/(?<=[.!?])\s+(?=[A-Z“"(])|\n/).map(s => s.trim()).filter(Boolean);

function textFlags(text, config) {
  const all = sentences(text), hypothetical = new RegExp(config.hypothetical, 'i'), out = [];
  for (const [rule, pattern] of Object.entries(config.textRules)) {
    const re = new RegExp(pattern, 'i');
    all.filter(s => re.test(s) && !hypothetical.test(s)).slice(0, config.maxSentencesPerRule)
      .forEach(s => out.push({ rule, sentence: s.slice(0, config.maxSentenceChars) }));
  }
  return out;
}

/** The risk-factor section of an annual report: the longest start-to-stop stretch (which skips the contents page). */
function riskParagraphs(text, config, form) {
  const section = config.riskSections[form];
  if (!section) return [];
  let best = '';
  for (const match of text.matchAll(new RegExp(section.start, 'gi'))) {
    const rest = text.slice(match.index + match[0].length), stop = rest.search(new RegExp(section.stop, 'i'));
    if (stop > best.length) best = rest.slice(0, stop);
  }
  return best.split('\n').map(p => p.trim()).filter(p => p.length >= config.riskParagraphMinChars);
}

/** Paragraphs in the newer report that were not in the earlier one (digits and case ignored). */
function changedParagraphs(current, previous, config) {
  const key = p => p.toLowerCase().replace(/[^a-z]+/g, '');
  const old = new Set(previous.map(key));
  if (!old.size) return null;                                            // nothing to compare with is not "no change"
  return current.filter(p => !old.has(key(p))).slice(0, config.maxRiskParagraphs);
}

module.exports = { htmlToText, sentences, textFlags, riskParagraphs, changedParagraphs };
