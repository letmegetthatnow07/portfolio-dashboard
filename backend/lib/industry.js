'use strict';
/**
 * INDUSTRY LAYER for the multibagger screen.
 *
 * Phase 0 change: CLASSIFY BEFORE YOU SCORE, and never invent a classification.
 *   classifyDetailed() returns { key, state, confidence, labels, candidates }
 *     SPECIALIZED_MODEL        one specialised model matched (HIGH when two labels agree)
 *     GENERAL_VERIFIED         labels exist and clearly describe an ordinary operating business
 *     MIXED_MODEL              labels point to different specialised models: shown, never trusted blindly
 *     CLASSIFICATION_UNVERIFIED no labels, or labels too generic to choose a model (key = UNCLASSIFIED)
 *     MODEL_NOT_APPLICABLE     identified, but outside what this model can judge (banks, insurers, REITs...)
 *   classifyIndustry() keeps its old signature and returns the key. A blank or generic label is no longer "GENERAL".
 *
 * THREE LAYERS (unchanged)
 *   A. Universal tests (multibagger.js).  B. Industry fundamentals (this file).  C. Sector regime (multibagger.js + PEER_GROUPS).
 * Ranges are only changed where economics are structurally different. Headline hurdles are NOT loosened per industry.
 */

// First match wins, so order is specific -> generic. Tested against Finnhub, FMP, SEC SIC and portfolio labels.
const RULES = [
  [/\bbank|thrift|savings institution|mortgage finance/i, 'BANKS'],
  [/insur|reinsur/i, 'INSURANCE'],
  [/asset manag|capital markets|brokerage|investment bank|digital asset|crypto/i, 'ASSET_MGMT'],
  [/payment|financial data|stock exchange|financial exchange|transaction processing/i, 'PAYMENTS_EXCHANGES'],
  [/reit|real estate/i, 'REITS'],
  [/biotech/i, 'BIOTECH'],
  [/medical (device|instrument|equipment|suppl)|diagnostic|life sciences tool|health ?care equipment/i, 'MEDTECH'],
  [/health ?care (plan|provider|facilit|service)|medical care|managed health|hospital/i, 'HEALTH_SERVICES'],
  [/pharma|drug manufactur/i, 'PHARMA'],
  [/aerospace|defen[cs]e/i, 'DEFENSE'],
  [/semiconductor/i, 'SEMIS'],
  [/software|internet content|information technology service|it services|cyber|data processing|cloud/i, 'SOFTWARE'],
  [/utilit|independent power|renewable electricity/i, 'UTILITIES'],
  [/gold|silver|copper|uranium|lithium|rare earth|metals|mining|steel|aluminum|coal|precious/i, 'MINING'],
  [/\boil\b|gas e&p|petroleum|midstream|energy equipment|consumable fuels|drilling/i, 'OIL_GAS'],
];

// Labels that clearly describe an ordinary operating business with no specialised model. Anything else is UNVERIFIED.
const KNOWN_GENERAL = /industrial|machinery|construction|engineering|building|transport|airline|marine|trucking|railroad|logistics|auto |automotive|auto parts|retail|restaurant|apparel|footwear|leisure|hotel|casino|consumer|household|personal products|packaged|food|beverage|tobacco|agricultur|telecom|communication services|media|entertainment|publishing|advertising|chemical|packaging|paper|forest|textile|education|staffing|commercial services|waste|environmental|travel|e-?commerce|homebuild|furnish|electrical equip|electrical component|electronic/i;

const DEFAULTS = { label: 'General', scope: 'IN', gmRange: [0.30, 0.70], roicRange: [0.08, 0.30], roicFloor: 0.10, cyclical: false, commodity: false, leverageModel: 'STANDARD' };
const OUT = (label, why) => ({ ...DEFAULTS, label, scope: 'OUT', outReason: why });

const PROFILES = {
  GENERAL: { ...DEFAULTS },
  UNCLASSIFIED: { ...DEFAULTS, label: 'Unclassified' },
  BANKS: OUT('Banks', 'Banks are outside this model: their economics are ROE, tangible book, credit losses and CET1 capital, not ROIC or free cash flow, and those inputs are not in the data feed. No verdict is given rather than a misleading one.'),
  INSURANCE: OUT('Insurance', 'Insurers are outside this model: they are judged on combined ratio, reserve adequacy, float and ROE, which are not in the data feed. No verdict is given rather than a misleading one.'),
  ASSET_MGMT: OUT('Asset managers, brokers, crypto-financials', 'Asset managers, brokers and crypto-financial firms are outside this model: AUM, net flows, fee margins and trading-revenue quality are not in the data feed, and reported revenue swings with markets. No verdict is given rather than a misleading one.'),
  REITS: OUT('REITs', 'REITs are valued on FFO/AFFO and NAV, which this model does not have. No verdict is given rather than a misleading one.'),
  PAYMENTS_EXCHANGES: { ...DEFAULTS, label: 'Payment networks and exchanges' },
  SOFTWARE: { ...DEFAULTS, label: 'Software and internet' },
  SEMIS: { ...DEFAULTS, label: 'Semiconductors', cyclical: true },
  BIOTECH: { ...DEFAULTS, label: 'Biotechnology' },
  PHARMA: { ...DEFAULTS, label: 'Pharmaceuticals' },
  MEDTECH: { ...DEFAULTS, label: 'Medical technology' },
  HEALTH_SERVICES: { ...DEFAULTS, label: 'Healthcare services', gmRange: [0.10, 0.30] },
  DEFENSE: { ...DEFAULTS, label: 'Aerospace and defence', gmRange: [0.12, 0.30] },
  UTILITIES: { ...DEFAULTS, label: 'Utilities', gmRange: [0.20, 0.50], roicRange: [0.04, 0.10], roicFloor: 0.05, leverageModel: 'REGULATED' },
  MINING: { ...DEFAULTS, label: 'Mining and metals', gmRange: [0.15, 0.45], roicRange: [0.05, 0.18], roicFloor: 0.06, cyclical: true, commodity: true },
  OIL_GAS: { ...DEFAULTS, label: 'Oil and gas', gmRange: [0.15, 0.40], roicRange: [0.05, 0.18], roicFloor: 0.06, cyclical: true, commodity: true },
};

// Layer C: sharper comparison sets than the broad ETF. `etf` stays the price leg and the fallback.
// These are REPRESENTATIVE SAMPLES, not the whole sector.
const PEER_GROUPS = {
  SOFTWARE: { etf: 'XLK', peers: ['MSFT', 'ORCL', 'CRM', 'ADBE', 'NOW'] },
  PHARMA: { etf: 'XLV', peers: ['LLY', 'JNJ', 'MRK', 'ABBV', 'PFE'] },
  MEDTECH: { etf: 'XLV', peers: ['MDT', 'SYK', 'BSX', 'ISRG', 'ABT'] },
  HEALTH_SERVICES: { etf: 'XLV', peers: ['UNH', 'ELV', 'CI', 'HCA', 'CVS'] },
  PAYMENTS_EXCHANGES: { etf: 'XLF', peers: ['V', 'MA', 'PYPL', 'ICE', 'CME'] },
  MINING: { etf: 'XLB', peers: ['FCX', 'SCCO', 'NEM', 'RIO', 'BHP'] },
};

const usableLabels = labels => labels.filter(l => typeof l === 'string' && l.trim());

function classifyDetailed(...labels) {
  const ls = usableLabels(labels);
  if (!ls.length) return { key: 'UNCLASSIFIED', state: 'CLASSIFICATION_UNVERIFIED', confidence: 'NONE', labels: [], candidates: [] };
  const matched = RULES.filter(([rx]) => ls.some(l => rx.test(l)));
  if (matched.length) {
    const keys = [...new Set(matched.map(m => m[1]))];
    const key = keys[0];
    const agreeing = ls.filter(l => RULES.some(([rx, k]) => k === key && rx.test(l))).length;
    // Labels that point to DIFFERENT specialised models are a conflict worth showing, not a silent pick.
    const perLabelKeys = new Set(ls.map(l => (RULES.find(([rx]) => rx.test(l)) || [])[1]).filter(Boolean));
    if (perLabelKeys.size > 1) return { key, state: 'MIXED_MODEL', confidence: 'LOW', labels: ls, candidates: [...perLabelKeys] };
    const out = PROFILES[key] && PROFILES[key].scope === 'OUT';
    return { key, state: out ? 'MODEL_NOT_APPLICABLE' : 'SPECIALIZED_MODEL', confidence: agreeing >= 2 ? 'HIGH' : 'MEDIUM', labels: ls, candidates: keys };
  }
  if (ls.some(l => KNOWN_GENERAL.test(l))) return { key: 'GENERAL', state: 'GENERAL_VERIFIED', confidence: 'MEDIUM', labels: ls, candidates: ['GENERAL'] };
  return { key: 'UNCLASSIFIED', state: 'CLASSIFICATION_UNVERIFIED', confidence: 'NONE', labels: ls, candidates: [] };
}

/** Old signature, returns the key. UNCLASSIFIED means "we could not tell", which is different from GENERAL. */
const classifyIndustry = (...labels) => classifyDetailed(...labels).key;

const profileOf = key => PROFILES[key] || PROFILES.UNCLASSIFIED;
const groupKey = industryKey => (PEER_GROUPS[industryKey] ? industryKey : null);
const priceEtfFor = key => (PEER_GROUPS[key] ? PEER_GROUPS[key].etf : key);
const constituentsFor = (key, etfConstituents = {}) => (PEER_GROUPS[key] ? PEER_GROUPS[key].peers : etfConstituents[key] || []);
const isCyclicalKey = (key, cyclicalEtfs = new Set()) => cyclicalEtfs.has(priceEtfFor(key)) || (PROFILES[key] ? PROFILES[key].cyclical : false);

const clamp01 = x => Math.max(0, Math.min(1, x));
const lin = (x, lo, hi) => (x == null || !isFinite(x) ? null : clamp01((x - lo) / (hi - lo)) * 100);

/** Layer B measures computable from the feed. Missing evidence is flagged, never invented. */
/** Industries that HAVE an extra scored measure. For every other one it is not applicable (not "missing"). */
const MEASURED = Object.freeze(['SOFTWARE', 'UTILITIES', 'PAYMENTS_EXCHANGES', 'HEALTH_SERVICES']);

function industryChecks(key, d = {}) {
  const flags = [];
  let part = null;
  const { revG, fcfM, opm, icovEff } = d;
  switch (key) {
    case 'SOFTWARE':
      if (revG != null && fcfM != null) {
        const r40 = (revG + fcfM) * 100;
        part = lin(r40, 10, 50);
        if (r40 >= 40) flags.push({ code: 'RULE_OF_40', level: 'green', text: `Rule of 40 is ${r40.toFixed(0)} (revenue growth plus free-cash-flow margin): growth and cash generation both check out.` });
        else if (r40 < 20) flags.push({ code: 'RULE_OF_40', level: 'amber', text: `Rule of 40 is only ${r40.toFixed(0)} (revenue growth plus free-cash-flow margin). Recurring-revenue retention (ARR, net revenue retention) is not in the data feed to confirm quality.` });
      }
      break;
    case 'UTILITIES':
      if (icovEff != null) part = lin(icovEff === Infinity ? 6 : icovEff, 1.5, 4);
      flags.push({ code: 'RATE_BASE_UNVERIFIED', level: 'amber', text: 'Utility economics (rate-base growth, allowed return, funding plan) are not in the data feed. Judged on interest cover and returns only.' });
      break;
    case 'PAYMENTS_EXCHANGES':
      if (opm != null) part = lin(opm, 0.25, 0.50);
      break;
    case 'HEALTH_SERVICES':
      if (opm != null) part = lin(opm, 0.04, 0.12);
      break;
    case 'DEFENSE':
      flags.push({ code: 'BACKLOG_UNVERIFIED', level: 'amber', text: 'Backlog, funded orders and book-to-bill are not in the data feed. Growth is judged on analyst estimates only, which can understate contracted visibility.' });
      break;
    case 'MINING':
    case 'OIL_GAS':
      flags.push({ code: 'COMMODITY_PRICE_DRIVEN', level: 'amber', text: 'Revenue growth in this industry mostly follows commodity prices, not durable demand. Growth is haircut 40%; cost curve and reserve life are not in the data feed.' });
      break;
    case 'BIOTECH':
      flags.push({ code: 'PIPELINE_UNVERIFIED', level: 'amber', text: 'Pipeline stage, trial odds and cash runway are not in the data feed. Only commercial revenue and earnings can be judged.' });
      break;
    case 'UNCLASSIFIED':
      flags.push({ code: 'CLASSIFICATION_UNVERIFIED', level: 'amber', text: 'The business could not be classified from the available labels, so no industry model was applied. A new MULTIBAGGER verdict is blocked until the classification is verified.' });
      break;
    default:
  }
  return { part, flags, applies: MEASURED.includes(key) };
}

module.exports = { RULES, PROFILES, PEER_GROUPS, KNOWN_GENERAL, classifyDetailed, classifyIndustry, profileOf, groupKey, priceEtfFor, constituentsFor, isCyclicalKey, industryChecks };
