'use strict';
const logger = require('./logger');
const R = require('./shared/returns');
const { PARAMS } = require('./shared/params');

/**
 * QUANT ENGINE — Regime Analysis & Signal Cascade
 *
 * Array convention throughout: index 0 = OLDEST, index N-1 = MOST RECENT (today).
 * All history arrays must follow this convention before being passed in.
 *
 * Enhancements over original:
 *   - calculateBeta: uses most recent 63 days, not first 63 days
 *   - evaluateSpring: quality threshold lowered from 8.0 to 7.5 (fewer false negatives)
 *   - evaluateAdd: needs a full params.add.qualityObservations history; a shorter one never adds
 *   - evaluateFractalDecay: IDIOSYNCRATIC_DECAY now correctly escalates to TRIM_25/SELL
 *   - new: computeVolatility — annualised 21-day realised volatility for risk context
 *   - new: evaluateMomentum — price momentum relative to 50d and 200d MAs
 */
class QuantEngine {

  // ─── 1. ROLLING BETA (63-day) ──────────────────────────────────────────────
  // stockHistory / spyHistory: arrays of { c: closePrice } sorted OLDEST→NEWEST
  // Uses the MOST RECENT 63 days of whatever history is passed in.
  calculateBeta(stockHistory, spyHistory) {
    // Date-aligned, shared with every other script. Returns null (never 1.0) when there is not enough overlap.
    return R.calculateBetaDetailed(stockHistory, spyHistory).beta;
  }

  /** Same as calculateBeta but with the reason (state, n, flags) so callers can store coverage. */
  calculateBetaDetailed(stockHistory, spyHistory) {
    return R.calculateBetaDetailed(stockHistory, spyHistory);
  }

  // ─── 2. EXCESS RETURN & REGIME CLASSIFICATION ──────────────────────────────
  calculateExcessReturn(actualReturnPct, beta, spyReturnPct) {
    return R.excessReturn(actualReturnPct, beta, spyReturnPct);   // null when any input is missing (never 0)
  }

  classifyRegime(excessReturnPct) {
    if (typeof excessReturnPct !== 'number' || !Number.isFinite(excessReturnPct)) return 'INSUFFICIENT_DATA';
    if (excessReturnPct > PARAMS.regime.marketNoiseAbove) return 'MARKET_NOISE';
    if (excessReturnPct > PARAMS.regime.watchAbove) return 'WATCH';
    return 'IDIOSYNCRATIC_DECAY';
  }

  // ─── 3. FRACTAL DECAY CASCADE (W1 → W4) ───────────────────────────────────
  // history arrays: [{ fund_score: number }] sorted OLDEST→NEWEST
  //
  // Window lengths come from params.cascade and are the same for every company.

  // W1: Score is DECLINING within the provided window (delta, not absolute level).
  // Window size is params.cascade.w1Days.
  // Fires when the average of the LAST 3 entries is 0.5+ points below the FIRST 3.
  _w1Trigger(arr7) {
    if (!arr7 || arr7.length < 3) return false; // need at least 3 points to evaluate slope
    const len    = arr7.length;
    // For any window size: compare last 3 vs first 3 (or fewer if window < 6)
    const recentCount = Math.min(PARAMS.cascade.w1SamplePoints, Math.floor(len / 2));
    const olderCount  = recentCount;
    const recent = arr7.slice(-recentCount).reduce((s, d) => s + d.fund_score, 0) / recentCount;
    const older  = arr7.slice(0, olderCount).reduce((s, d) => s + d.fund_score, 0) / olderCount;
    return (recent - older) < -PARAMS.cascade.w1DeclinePoints;
  }

  // W2: ≥ 2 of 3 equal-size blocks within the provided window triggered W1.
  // Window size is params.cascade.w2Days.
  // Blocks are always one-third of the window size so the structure scales correctly.
  _w2Trigger(arr21) {
    if (!arr21 || arr21.length < 9) return false; // need at least 3 blocks of 3
    const blockSize = Math.floor(arr21.length / 3);
    const b1 = this._w1Trigger(arr21.slice(0,           blockSize));
    const b2 = this._w1Trigger(arr21.slice(blockSize,   blockSize * 2));
    const b3 = this._w1Trigger(arr21.slice(blockSize * 2));
    return [b1, b2, b3].filter(Boolean).length >= PARAMS.cascade.w2BlocksNeeded;
  }

  // W3: ≥ 2 of 3 equal blocks of the w3 window triggered W2. UNAVAILABLE (false) until the window is complete.
  _w3Trigger(arr) {
    const len = PARAMS.cascade.w3Days, block = len / 3;
    if (!arr || arr.length < len) return false;
    return [0, 1, 2].filter(i => this._w2Trigger(arr.slice(i * block, (i + 1) * block))).length >= PARAMS.cascade.w3BlocksNeeded;
  }

  // W4: ≥ 3 of 4 equal blocks of the w4 window triggered W3
  _w4Trigger(arr) {
    const len = PARAMS.cascade.w4Days, block = len / 4;
    if (!arr || arr.length < len) return false;
    return [0, 1, 2, 3].filter(i => this._w3Trigger(arr.slice(i * block, (i + 1) * block))).length >= PARAMS.cascade.w4BlocksNeeded;
  }

  evaluateFractalDecay(history252d, regime, moatWindows = {}) {
    // Market noise overrides cascade — hold regardless of window signals
    if (regime === 'INSUFFICIENT_DATA') return 'INSUFFICIENT_DATA';
    if (regime === 'MARKET_NOISE') return 'HOLD_NOISE';

    const w1Days = moatWindows.w1 || PARAMS.cascade.w1Days;
    const w2Days = moatWindows.w2 || PARAMS.cascade.w2Days;

    // Need sufficient history for W1 at minimum
    if (!history252d || history252d.length < w1Days) return 'INSUFFICIENT_DATA';

    const len = history252d.length;

        const w1 = len >= w1Days ? this._w1Trigger(history252d.slice(-w1Days)) : false;
    const w2 = len >= w2Days ? this._w2Trigger(history252d.slice(-w2Days)) : false;
    const w3 = this._w3Trigger(history252d.slice(-PARAMS.cascade.w3Days));
    const w4 = this._w4Trigger(history252d.slice(-PARAMS.cascade.w4Days));

    // Escalation ladder — only trigger if regime also confirms deterioration
    if (w4 && regime === 'IDIOSYNCRATIC_DECAY') return 'SELL';
    if (w3 && regime === 'IDIOSYNCRATIC_DECAY') return 'TRIM_25';
    if (w3 && regime === 'WATCH')               return 'WATCH';
    if (w2 && regime === 'IDIOSYNCRATIC_DECAY') return 'WATCH';
    if (w1 && regime === 'IDIOSYNCRATIC_DECAY') return 'WATCH';

    // Regime shows decay but cascade hasn't confirmed — stay cautious
    if (regime === 'IDIOSYNCRATIC_DECAY') return 'WATCH';

    return 'HOLD';
  }

  // Quarterly cash-flow, earnings-quality and debt-maturity flags are not computed here any more: the old reader compared
  // year-to-date filing figures as if they were quarters. They return when Stage 3 supplies discrete quarters.

  // ─── 5. SPRING SIGNAL ─────────────────────────────────────────────────────
  // Requires 3 consecutive days: RSI < 40, price > 3-day-ago anchor, above-avg volume.
  // Quality threshold lowered from 8.0 to 7.5 — the original 8.0 was too restrictive,
  // filtering out excellent businesses with minor FCF or D/E imperfections.
  evaluateSpring(history20d, qualityScore, excessReturn7d) {
    if (!history20d || history20d.length < 20) return false;
    if (!(qualityScore > PARAMS.spring.minQuality)) return false;
    if (typeof excessReturn7d !== 'number' || !Number.isFinite(excessReturn7d) || excessReturn7d < PARAMS.spring.minExcess7d) return false;  // a dip of up to 8% is what a spring IS; deeper is a falling knife

    const N = PARAMS.spring.days;
    const avgVol20d = history20d.reduce((sum, d) => sum + (d.v || 0), 0) / 20;
    if (!(avgVol20d > 0)) return false;               // no volume data: the volume leg cannot be confirmed, so no spring
    const anchor    = history20d[20 - 1 - N];          // N trading days before today

    for (let i = 20 - N; i <= 19; i++) {
      const day   = history20d[i];
      const rsiOk   = typeof day.rsi === 'number' && day.rsi < PARAMS.spring.rsiBelow;
      const priceOk = day.c > anchor.c;
      const volOk   = typeof day.v === 'number' && day.v > avgVol20d;
      if (!(rsiOk && priceOk && volOk)) return false;
    }

    return true;
  }

  // ─── 6. ADD SIGNAL ────────────────────────────────────────────────────────
  // Needs a full history of dated quality scores. A short history is INSUFFICIENT and never produces an ADD.
  evaluateAdd(quality63d, excessReturnPct, currentRsi, currentWeight) {
    const need = PARAMS.add.qualityObservations;
    // one observation per date; rows without a real score do not count
    const seen = new Set();
    const rows = (quality63d || []).filter((d, i) => Number.isFinite(d?.fund_score) && !seen.has(d.date ?? i) && seen.add(d.date ?? i));
    if (rows.length < need) return false;

    const qualityStart = rows[rows.length - need].fund_score;
    const qualityNow   = rows[rows.length - 1].fund_score;
    // Two conditions for quality improvement:
    //   1. Directional: score is trending up over 63 days
    //   2. Absolute floor: current quality > 6.0 regardless of direction
    // The absolute floor prevents formula changes (e.g. hypergrowth mode deployment)
    // from generating false ADD signals during the ~63-day contamination window.
    // CRWD at fundScore=5.1 (hypergrowth) → fails 6.0 floor → ADD suppressed.
    // GEV at fundScore=9.6 → passes → ADD correctly fires.
    const qualityImproving = qualityNow > qualityStart && qualityNow > PARAMS.add.minQualityFloor;

    // Core conditions
    const alphaCrushing  = typeof excessReturnPct === 'number' && excessReturnPct > PARAMS.add.minExcess21d;  // measures excess return (alpha), not beta
    const notOverbought  = typeof currentRsi === 'number' && currentRsi < PARAMS.add.maxRsi;
    const underMaxWeight = currentWeight < PARAMS.add.maxWeight;

    return qualityImproving && alphaCrushing && notOverbought && underMaxWeight;
  }

  // ─── 7. REALISED VOLATILITY (new) ─────────────────────────────────────────
  // Annualised 21-day realised volatility (standard deviation of daily log returns).
  // Returns null if insufficient data.
  // Used for risk context — not a decision driver, displayed alongside beta.
  computeVolatility(historyAsc) {
    if (!historyAsc || historyAsc.length < 22) return null;
    const slice = historyAsc.slice(-22);
    const logReturns = [];
    for (let i = 1; i < slice.length; i++) {
      if (slice[i].c > 0 && slice[i-1].c > 0) {
        logReturns.push(Math.log(slice[i].c / slice[i-1].c));
      }
    }
    if (logReturns.length < 5) return null;
    const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
    // Sample variance with Bessel's correction (N-1) — industry standard for vol estimation
    const variance = logReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / (logReturns.length - 1);
    const annualised = Math.sqrt(variance * 252) * 100; // as percentage
    return parseFloat(annualised.toFixed(1));
  }

  // ─── 8. MOMENTUM SIGNAL (new) ─────────────────────────────────────────────
  // Three-tier momentum check: price vs 50d MA, 50d vs 200d MA (golden/death cross),
  // and rate-of-change over 21 days.
  // Returns: 'STRONG' | 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'WEAK'
  // Informational only — use alongside regime signal, not as a standalone trigger.
  evaluateMomentum(historyAsc) {
    if (!historyAsc || historyAsc.length < 21) return 'NEUTRAL';

    const price = historyAsc[historyAsc.length - 1].c;

    // 50-day MA (use available if < 50 days)
    const period50 = Math.min(50, historyAsc.length);
    const ma50 = historyAsc.slice(-period50).reduce((s, d) => s + d.c, 0) / period50;

    // 200-day MA (only if enough data)
    let ma200 = null;
    if (historyAsc.length >= 200) {
      ma200 = historyAsc.slice(-200).reduce((s, d) => s + d.c, 0) / 200;
    }

    // 21-day rate of change
    const roc21 = historyAsc.length >= 22
      ? ((price - historyAsc[historyAsc.length - 22].c) / historyAsc[historyAsc.length - 22].c) * 100
      : 0;

    const aboveMa50  = price > ma50;
    const goldenCross = ma200 ? (ma50 > ma200) : null; // null = unknown

    // Classification
    if (aboveMa50 && goldenCross === true  && roc21 > 5)   return 'STRONG';
    if (aboveMa50 && goldenCross !== false && roc21 > 0)   return 'POSITIVE';
    if (!aboveMa50 && goldenCross === false && roc21 < -5) return 'WEAK';
    if (!aboveMa50 && roc21 < 0)                           return 'NEGATIVE';
    return 'NEUTRAL';
  }
}

module.exports = new QuantEngine();
