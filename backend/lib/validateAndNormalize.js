'use strict';
/**
 * Data Validation & Normalization (legacy helper, corrected in Phase 0).
 * Missing is null, never a favourable default: no score of 5, no sentiment of 0, no percentage of 0.
 */
const logger = require('./logger');
const { num } = require('./shared/observation');

class DataValidator {
  validatePriceData(data) {
    if (!data || typeof data.price !== 'number' || !Number.isFinite(data.price)) { logger.warn(`Invalid price: ${data && data.price}`); return false; }
    if (data.price <= 0) { logger.warn(`Price must be positive: ${data.price}`); return false; }
    if (!data.timestamp) { logger.warn('Price missing timestamp'); return false; }
    if (data.change && Math.abs(data.change) > 50) logger.warn(`Large price change: ${data.change}% (flagged, not rejected: it may be genuine)`);
    if (data.volume != null && data.volume < 0) { logger.warn(`Invalid volume: ${data.volume}`); return false; }
    return true;
  }

  validateRatings(ratings) {
    if (!ratings) return false;
    const total = ['strong_buy', 'buy', 'hold', 'sell', 'strong_sell'].reduce((s, k) => s + (num(ratings[k]) || 0), 0);
    if (total === 0) { logger.warn('Ratings total is 0'); return false; }
    return true;
  }

  validateNews(articles) {
    if (!Array.isArray(articles)) return [];
    return articles.filter(a => a && a.headline && num(a.sentiment) != null && a.published_at);
  }

  validateGrade(grade) {
    return ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F'].includes(grade);
  }

  /** -1..+1, or null when the input is not a number (never 0). */
  normalizeSentiment(value) { const v = num(value); return v == null ? null : Math.max(-1, Math.min(1, v)); }
  /** 0..10, or null when the input is not a number (never 5). */
  normalizeScore(value) { const v = num(value); return v == null ? null : Math.max(0, Math.min(10, v)); }
  /** 0..100, or null when the input is not a number (never 0). */
  normalizePercentage(value) { const v = num(value); return v == null ? null : Math.max(0, Math.min(100, v)); }

  /** A field is present when it is not null/undefined. A real 0 counts as present. */
  validateRequiredFields(data, requiredFields) {
    const missing = requiredFields.filter(f => data == null || data[f] === null || data[f] === undefined);
    if (missing.length) { logger.warn(`Missing required fields: ${missing.join(', ')}`); return false; }
    return true;
  }
}

module.exports = new DataValidator();
