# Daily engine (plan stage 2), built on main at be206d3

## Changes
- Removed the SEC quarterly reader that compared year-to-date figures as quarters. Capex exception, earnings-quality and debt-maturity flags are MISSING until Stage 3 supplies discrete quarters. (Removing the earnings-quality flag also removes its ROIC cap.)
- Removed filing-narrative.js, the filing-tone call, and the AI press-release call. Earnings events now hold reported numbers only, and send event_type.
- ADD needs params.add.qualityObservations (63) dated quality scores. Each warning window reports OK or UNAVAILABLE (cascade_status).
- Daily returns only between neighbouring benchmark sessions; samples under 63 are flagged LIMITED_SAMPLE.
- systemHalt stops the daily run. CSV header corrected, RunId appended. News slot comes from the schedule. Workflow uses npm ci and reports a failed CSV push.

## Fixes after the first branch run
- Workflows run Node 22 (the locked Supabase packages require it). A test now checks this.
- Two different closes on one date are rejected. backend/package.json no longer lists filing-narrative.

## Contracts for other stages
- cascade_status {w1,w2,w3,w4,observations} is stored on each holding (Stage 8/9).
- earnings_event_{SYMBOL}.gemini = {eps_beat, revenue_beat, source:'numbers'}: legacy key name, no AI.
- filing_narrative_{SYMBOL} is no longer written; any stored copy is old (Stages 1, 8, 9).

## Shared files touched
src/shared/params.json (add.qualityObservations, cascade.w3Days, cascade.w4Days); backend/tests/wiring.test.js (one ADD fixture line); backend/package.json (one script removed); Node version in backup, evidence-report, formula-drift, maintenance and tests workflows.

## Part B
- layer1-gate.js decides whether a verdict is trustworthy. switches.strictInputs (default OFF) holds the rating, writes no history and shows INSUFFICIENT_DATA. While OFF, the run summary lists what would be held.
- Live now: negative equity scores 2 even with net cash; free cash flow keeps its sign (negative yield is real); SMA200, SMA50 and RSI need their full window.
- Fund weights, revenue blend, debt, trend, RSI, ETF expense and indicator lengths moved to params.layer1. 30,000 complete-data cases gave identical scores before and after (negative equity excluded).
- switches.eightKRules (OFF): 3.01 asks for review instead of forcing zero. thesis_review is stored for 3.01 and 4.02.
- New fields for Stages 8 and 9: score_gate {definitive, held, reasons, coverage}, thesis_review.
- Also changed, not owned by any stage: backend/lib/range-score.js (reads the same params).

## Shocks, history and remaining numbers
- shock.js now runs for every holding (SPY is fetched for params.shock.historyYears). Events go to shock_events; the holding carries `shock` {active, type, startDate, catalyst, applied, held}. Stage 1 reads this; it does not run the detector.
- switches.shockRules (OFF) adds: clipped returns for technicals, median-price cash-flow yield, carried news, and ADD/SPRING/TRIM/SELL/REDUCE held. A critical 8-K still sells.
- VIX and 10-year yield need the FRED_API_KEY secret. Without them, or before FRED publishes the day, those two triggers are reported as untested.
- price_history (split-adjusted closes), predictions (on each verdict change) and job_runs are written. A failed write marks the run INCOMPLETE in the run report; it does not hold back the signal.
- Insider, news and moat numbers are in params.layer1. 60,000 complete-data cases gave identical scores before and after.

## Still open
provider.js routing; exitRuleV2 (needs filed quarterly facts); analyst-revision, insider title-weight and FCF-yield display numbers still in code; FCF conversion 0.5 default; exactly-zero growth treated as absent; @formula tags and registry entries (left until integration, because docs/formulas is being edited elsewhere); shock thresholds not yet checked against the known past events.

## Found for Stage 9
The dashboard compares momentum_label with STRONG_UP/UP/DOWN/STRONG_DOWN; the engine writes STRONG/POSITIVE/NEUTRAL/NEGATIVE/WEAK.

## Unverified
Not run on GitHub or against real providers. The nightly scripts were run once each with fake providers.
