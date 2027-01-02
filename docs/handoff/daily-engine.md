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

## Last additions
- Growth: the 1-year and 5-year fallback field is gone; a real 0% 3-year growth is used as a value. While strictInputs is off, a company with no 3-year figure is still rated on 1-year growth and listed in the run summary.
- Unknown cash conversion still uses 0.5 inside the number, but the gate requires the same verdict at any value.
- Ratings, insider weights and windows, dilution, sharp-drop, tax-gate, 8-K and warning-window numbers are in params.json. 60,000 complete-data cases gave identical scores.
- switches.providerQuota (OFF): Finnhub, FMP, Polygon and FRED calls of the daily, news and earnings jobs are counted by provider.js.
- switches.exitRuleV2 (OFF): records one business score per filing (needs financial_facts from the filings stage) and flags two weak filings in a row. The 5-year backtest is not done.
- shock-check.yml replays docs/handoff/shock-check-events.json, read-only.

## Filed quarters (after the filings stage merged)
- lib/sec-figures.js reads the q: and b: rows of financial_facts. cashflow.js is no longer called (not deleted).
- Capex exception, earnings-quality and debt-maturity flags are live again from those rows; no rows means nothing fires. The quarters have not yet been sampled against filings by a person.
- switches.secCashFlow uses the last four stored quarters (USD only).
- Debt maturity is current debt over current plus non-current debt at the same date.
- Not used yet: insider rows from filings (needs the insidersComplete check and the amendment rule), filing_flags.
- golden/engines.json and formulas/registry.json were not changed. range-score.js (no stage owner) was.

## Acceptance still needed before each switch goes on
- strictInputs: read the held list from real runs.
- shockRules: read the shock check table.
- providerQuota: confirm reserve_calls works in the live database, and route multibagger-screen.js too, so the daily caps count every caller.
- exitRuleV2: filings data, then the backtest.
- eightKRules: review on a real 3.01 case or fixture.

## Switch evidence (28 December 2026)
- switch-checks.yml reports: limiter on the live database, provider fields (counts only), stored filed quarters.
- shock-check.js also shows the nearby move, the move needed and the earnings date.
- eightKRules: item 3.01 also covers voluntary exchange transfers (real filings: Etsy 2025, Fastly 2025, Culp 2026); with the switch off these force a zero score. Fixture added. Enabling it is the owner's decision.
- exitRuleV2 back-test is not built. providerQuota still needs multibagger-screen.js counted (screener stage).

## After the first real run (29 December 2026)
- The provider sends no free cash flow and no share change. Filed quarters are the source for both (cash flow behind switches.secCashFlow; share change live, unknown when the jump looks like a split).
- "Data %" in the strict-rule table now counts what is missing inside the fundamentals part.
- score_basis on each holding: when a company's inputs change basis, warning windows and ADD start again from that date. Old rows are kept.
- Shock: ALAB's 17.7% and 20.0% moves were below 4 times its usual daily swing (22.6% and 28.1% needed). Thresholds unchanged.

## Replay, filing notices, splits (29 December 2026)
- shock-check: retries on 429, one price history per ticker, 8-K and item 2.02 dates from EDGAR (no headlines: the live engine passes none), one run at a time.
- Item 3.01 text is read and classed trouble / voluntary / unclear (params.layer1.LISTING_NOTICE), stored as event_8k_notice. With eightKRules on: trouble stays critical, voluntary is ignored, unclear is reviewed. This replaces the plan's "3.01 always reviews".
- Share change is checked against the split history before it raises a flag. ADR ratios do not affect a percentage change in ordinary shares.
- switch-checks counts back-to-back quarters with operating cash flow, capex and revenue.
- A five-year point-in-time exit back-test needs more than the five filed years now collected; not built.

## Share counts (29 December 2026)
Source order:
1. Change over a year: SEC raw tag rows (dei:EntityCommonStockSharesOutstanding, us-gaap:CommonStockSharesOutstanding), each tag against itself; more than params shareTagAgreePoints apart = unknown. Disputed and quarantined rows are excluded. The merged b:sharesOutstanding series is not used here.
2. Splits: Polygon, always checked; unavailable = unknown.
3. Current count (shares_outstanding_m): Finnhub Profile 2 (millions), only within profileShareAgreePct of the newest filed count.
4. Finnhub 52WeekShareChange and the metric share fields are not read.
shares_yoy_pct and dilution_flag (holding record) come from one percentage. The database has no share-change column.
Verified coverage (runs shared by the owner, 29-30 December 2026):
- switch-checks, 49 tracked names: current filed count 34, year-on-year change 28 (before the split check), Profile 2 sent 47, agrees with the filing 32.
- share-check, 12 public companies: 9 read and agreed with Profile 2 (AAPL, MSFT, JPM, XOM, KO, COST, UBER, NFLX, NOW). NFLX 10-for-1 and NOW 5-for-1 splits removed correctly (-3.09%, -0.19%). META, TSM and ASML: no usable filed count, so unknown.
- Hand reconciliation of share counts against SEC: the owner confirmed they match (30 December 2026).
- Complete back-to-back quarters (operating cash flow, capex, revenue): 4 or more for 30 of 49 names, 12 or more for 21, 16 or more for 16.
Limitations: multi-class companies may file no company-wide count; foreign filers report yearly, so counts go stale between reports; companyfacts has no dimensional facts; changes over 40% net of splits are unknown; stock dividends not listed as splits read as dilution.

## Trial accuracy and data audit (30 December 2026)
- The nightly run of 30 December succeeded; "Data %" read 82-91 for companies without cash flow.
- Range trial uses the live score's weights (with-insider when filed insider data exists) and needs fcfMarginKnown === true.
- Share counts: two tags on one date more than params shareCountAgreePct apart = unknown.
- switch-checks: names by source (holdings, watchlist, screener results), split-adjusted share coverage, trailing-year status by cause.
- cashflow-check.yml: latest full year against the annual filing for five public companies. secCashFlow stays OFF until the owner has compared them.
- Gate table shows core data % and the other missing inputs. data_quality snapshots per holding (private); counts only on the run page.
- Open privacy point: existing run summaries and score_history.csv in this public repository show holdings.

## How the parts connect (checked 30 December 2026)
tests/handoffs.test.js locks: price key and basis shared with analytics; predictions read by outcomes (payload.to); holding fields read by the screener; only the daily engine detects shocks. model_version is daily-engine|paramsVersion|switches on (commit is in the payload).

## Reconciliation and fixes (30 December 2026)
- Newest full year matched company results: KO 7.408 / 2.112, RIVN -0.779 / 1.710, AMZN 139.514 / 131.819, SMCI -6.810 / 0.162 (bn, operating cash flow / capex).
- Trailing year usable for 28 of 49 tracked names (stale 2, capex or revenue missing 7, quarters missing 2, none stored 10).
- switch-checks had no POLYGON_API_KEY, so all 28 split checks failed while the run was green. Fixed; a failed split check now fails the run.

## Before secCashFlow is switched on
- cashflow-check also compares the trailing year from reported periods with the four stored quarters; tickers can be typed into Run workflow.
- The nightly comparison has a second table: fundamentals part, cash-flow yield, price adjustment, stock-pay penalty, capex exception.

## Shadow comparisons and split history (31 December 2026)
- See integration-open-items.md items 27 to 36. No live score changes: 40,000 cases identical with the default rules.
- calculateScore takes an optional rule set (last argument) so the shadow uses the same code as the live score.

## Sign-off state against the plan (1 January 2027, main at ee7a07f, 57 suites pass)
| Plan item (daily engine) | State |
|---|---|
| 1 No invented values; 80% coverage for a verdict | PARTLY: built; neutral values stay in the number and verdicts are only held with switches.strictInputs on |
| 2 Revenue growth 3-year only | PARTLY: 1-year is still used when 3-year is absent, until strictInputs is on |
| 3 to 5 Indicator windows, returns and beta, ADD history, warning windows | DONE |
| 6 Free cash flow | PARTLY: signs and unknowns fixed; the provider sends none, filed figures are behind secCashFlow (off); conversion still defaults to 0.5 |
| 7 Debt, negative equity; 9 quarterly flags from filed quarters; 10 AI removed | DONE |
| 8 Insiders | PARTLY: invented dollars removed; the live feed returns 429; filed Form 4 behind filedInsiders (off) |
| 11 Workflow and provider calls | DONE; the shared quota is behind providerQuota (off) |
| 12 Price history, predictions, job runs | DONE |
| Switches exitRuleV2, eightKRules, shockRules | Built, off. The five-year exit back-test is NOT done |
| Formula registry entries and tags for the new rules | NOT DONE (tell the owner before changing docs/formulas) |

Open in recommendations.md and belonging to the daily engine, not built: insider sale materiality; fixed weights when a
feed fails; critical filing kept apart from the score; averaged margins without the zero cliff; last-available verdict
with date; remaining calibration numbers (news age, earnings, insider windows); filing date as the known-from date.

## Left for integration
@formula tags and registry entries for the new rules; momentum and volatility display numbers in quant-engine.js.

## Found for Stage 9
The dashboard compares momentum_label with STRONG_UP/UP/DOWN/STRONG_DOWN; the engine writes STRONG/POSITIVE/NEUTRAL/NEGATIVE/WEAK.

## Unverified
Not run on GitHub or against real providers. The nightly scripts were run once each with fake providers.
