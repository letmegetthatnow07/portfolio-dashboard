'use strict';
/** How full each database is. An unknown size stays unknown; it is never reported as 0. */
const config = require('./config.json');

function level(bytes, database) {
  if (!Number.isFinite(bytes)) return { database, share: null, warn: null };
  const share = bytes / config.limitBytes[database];
  return { database, share, warn: [...config.warnAt].reverse().find(w => share >= w) || null };
}

/** usage = { home: 'supabase'|'neon', supabase: bytes|null, neon: bytes|null } */
function report(usage) {
  const levels = ['supabase', 'neon'].map(d => level(usage[d], d));
  const home = levels.find(l => l.database === usage.home);
  return {
    lines: levels.map(l => l.share === null ? `${l.database}: size unknown` : `${l.database}: ${(l.share * 100).toFixed(1)}% full${l.warn ? ` (WARNING: past ${l.warn * 100}%)` : ''}`),
    pauseLoading: home.share !== null && home.share >= config.pauseLoadingAt,
    critical: levels.some(l => l.share !== null && l.share >= config.failAt),
  };
}

module.exports = { level, report };
