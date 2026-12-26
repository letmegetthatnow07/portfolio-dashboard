# Stage 2, part A (built on main at be206d3)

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

## Not built (part B)
Missing-input rules and coverage gate, 3-year growth only, SMA/RSI/52-week minimums, FCF/debt states, remaining numbers in daily-update.js moved to params.json, price_history and predictions, provider.js routing, shock handling, exitRuleV2, eightKRules, @formula tags, AI-perturbation test.

## Found for Stage 9
The dashboard compares momentum_label with STRONG_UP/UP/DOWN/STRONG_DOWN; the engine writes STRONG/POSITIVE/NEUTRAL/NEGATIVE/WEAK.

## Unverified
Not run on GitHub or against real providers. The nightly scripts were run once each with fake providers.
