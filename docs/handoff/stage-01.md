# Stage 1, part 2 (built on main at be206d3)

## This part: data coverage (plan Stage 1, item 2)
- A missing score part keeps its weight. `score` counts it as 0 (proven), `scoreHigh` as 100.
- Coverage below params.gates.definitive.minCoverage, or missing growth, ROIC or valuation: no new pass.
- If only the incomplete score stands between PASS and FAIL: verdict INSUFFICIENT_DATA; an existing pass is kept, without adding.
- A broken thesis or failed quality gate still acts: that is evidence, not a gap.
- Missing analyst or insider score is no longer read as 5.

## Effect
Any company with a missing part now scores lower than before (the sample company: 80 to 75).

## Shared files touched
docs/formulas/ (Stage 0): IND-CHECK v2, new MB-COVERAGE. backend/tests/golden/engines.json: four Layer 2 sample scores re-recorded for this rule.

## Part 3 (methodology changes, approved)
- Sentiment (analyst and insider scores, weight 5) removed from the Layer 2 score. The other weights normalise. The Layer 1 signal can still pause buying.
- Sector growth uses same-quarter year-on-year revenue only.
- A sector break needs three readings with different inputs, stored no more than 35 days apart.
- BEAR_CASE_LIMIT flag (formula unchanged); boundary tests for the bear case and growth solver.
- Screener shows the score range and missing inputs (src/components/MultibaggerViews.jsx, a Stage 9 file).

## Stage 1 still open
Sector metric and 4 peers, persistence on new data only, ADR conversion, bear-case boundary, solver tests, single clock, share-change source, thesis rules, shock handling, profile cache.

## Part 4 (no shared files)
- One clock: screen() and the sector assessment take asOf; the nightly run passes one time to all.
- switches.shockRules (OFF): an open shock on a holding blocks new buying. Not yet done: median-price inputs and carrying the sector price leg. Watchlist names carry no shock mark.
- Second-provider industry labels are reused for 30 days (Redis industry_labels). Price-linked fields are never cached.
- Share-change source (item 10) is in daily-update.js (Stage 2 file): the Finnhub field is still unconfirmed.

## Part 5
- Every stored time and cache age in a screening run uses the one run clock.
- Industry labels: reused only if under 30 days old, dated sensibly, from FMP and the first provider's industry is unchanged. Kept in Redis (a refetchable cache).
- TRIAL: the run summary shows an automatic comparison (same SEC industry code, company excluded, at least 4). It reads lib/sec/peers.js (not edited). No verdict uses it. The live gate keeps its lists and 3-company minimum.
- Gap: sector-break history lives only in Redis (sector_fundamentals); storage-decisions.md gives it no permanent home.

## Part 6
- TRIAL: lib/thesis.js with config/thesis-rules.json. Reads financial_facts through evidence-store; writes analytics_snapshots kind 'thesis' (not the theses table yet). No verdict reads it.
- Not defined: a revenue-growth floor per business type. Not wired: going concern / non-reliance text.
- Owner's decision: the two fixed comparison lists stay.
- Shared files: docs/formulas/registry.json and registry.md (MB-THESIS, approved).

## Part 7
- Thesis rules v2: revenue under 8% year on year, one quarter WATCH, two BROKEN (review only). Separate from REV_FLOOR_MB (10%). Interest cover needs all four periods to match. Still a trial.
- Fixed: a pre-revenue company went stale because its own earlier result was taken as proof of past sales. Stored SEC facts now confirm or contradict "no sales".
- A held stock on the watchlist is screened once; the holding's result is used.
- Exit from trial: stored facts reconciled against a sample of filings.
- Shared files: docs/formulas/registry.json and .md (MB-THESIS v2, new MB-SALES).

## Part 8
- Fixed: the thesis trial reused the name `store`, so every screen run failed when saving history. tests/screener-run.test.js now runs the whole screener.
- Fixed: an unscored earlier result no longer counts as proof of past sales.
- Shock (switch OFF): while open, price ratios use the 20-session median price; a market-wide shock carries the sector price reading.

## Part 9
- Thesis rules v3: going concern from stored filing_flags (newest periodic report onward), with sentence and filing link. Trial.
- For Stage 3: sec-config/text-rules need IFRS wording ("material uncertainty", "significant doubt"), and the if/may/could/would filter drops real disclosures, so "nothing found" is not proof.
- Shock (switch OFF): market value uses the median price; a market-wide shock reaches watchlist and dashboard checks via sector_health._marketShock and freezes the sector price reading.
- History: unsaved rows kept in Redis history_pending and retried; holdings are not also recorded as watchlist events.
- Shared files: registry.json and .md (MB-THESIS v3, new MB-GOINGCONCERN).

## Part 10
- Non-USD reporters: forward P/E is no longer derived from a USD price and local-currency EPS. FX conversion and ADR ratios are still not built (no verified source), so buying stays blocked.
- Shock trial: with the switch off, each run shows what the rules would have changed for holdings with a recorded shock (analytics_snapshots kind 'shock_trial').
- For Stage 2: the 52WeekShareChange field in daily-update.js is still unconfirmed against a real response.

## Part 11
- Thesis: going concern now reads IFRS wording, including negations; goingConcernConditional is ignored. A 40-F or 6-K since the last annual report with no hit is UNVERIFIED.
- Currency trial: config/fx.json (FRED series) and a run-summary table. Converts forward P/E only when FMP says the US line is not an ADR. No verdict reads it; register the calculation in docs/formulas before it is ever used.
- ADR ratios: no verified source. ADRs stay blocked.
- Not done, raised by Stage 2: route multibagger-screen.js through provider.js so provider caps count it.

## Part 12
- FX trial: rate age limit 14 days (weekly series); the reason now names the date of a too-old rate.
- Quality gate message shows two decimals (4.99 was printed as "5.0 is below 5.0").
- For Stage 3: capex list lacks PaymentsToAcquireOtherPropertyPlantAndEquipment (LLY: free cash could not be checked). Use it only when the usual fields are absent.
- Waiting for the owner: interest cover below 3 while cash and short-term investments exceed all debt -> WATCH instead of BROKEN.

## Part 13
- Quality gate reads the unrounded score (score_breakdown.fund). A low score built on missing fundamentals is UNVERIFIED, not FAIL; a high score is unchanged while strictInputs is off.
- Interest cover under 3: WATCH with proven net cash, BROKEN with net debt, otherwise UNVERIFIED.
- Cash-flow margin and persistent burn are noted without a new threshold. Ingest status is read as of the run date.
- Shared files: registry (MB-THESIS v4, L2-GATE bumped).
- For Stage 3: add PaymentsToAcquireOtherPropertyPlantAndEquipment LAST in sec-config.json's capex list, so it is used only when the usual fields are absent.

## Share counts: note from the daily engine (29 December 2026)
Added at the owner's request; nothing in this stage's code was changed.
- The daily engine's source order and limits are in daily-engine.md, "Share counts". Finnhub 52WeekShareChange was sent for 0 of 47 companies.
- lib/thesis.js shareRule reads b:sharesOutstanding, which the ingest fills from whichever of the two SEC tags comes first for each date, so a change can compare a cover-page count with a balance-sheet count.
- Its split guard is params splitJump (50%). A smaller split (5-for-4 is 25%, 4-for-3 is 33%) passes it and reads as BROKEN. Checking the split history (sec-figures.js sharesNetOfSplits) would fix both.
- Measured on 49 tracked names: a filed year-on-year share change exists for 28; current filed count for 34.

## Part 14: sign-off state (30 December 2026)
Plan items (13): 9 done, 2 built but awaiting evidence, 1 partial, 1 outside Stage 1.
| Item | State |
|---|---|
| AI removal; coverage; price-ready; break persistence; bear and solver tests; one clock; label cache | Done |
| Sector test | Done: one measure, company excluded, 4 valid peers, missing earnings never breaks. Lists keep five names (owner's decision) |
| Thesis rules | Built, trial. Not yet reconciled with filings |
| Shock handling | Built, switch off. No historical replay of screener verdicts |
| Foreign companies | Partial: ADR ratios have no verified source; currency conversion is a trial |
| Share-change field | In daily-update.js (Stage 2): Finnhub field unconfirmed |

Stage 2's open items handled here: 14/20 (one share rule), 15 (screener no longer reads filing_narrative keys), 17 (screener calls go through quota-http via lib/screen-transport.js, paced to the params cap), 19 (filed-facts reader).

Not counted yet: SEC calls (own throttle) and dashboard API calls (Stage 8).
Switches: all unchanged. Before this stage is signed off: thesis reconciliation, a before/after screen table, and one full run with providerQuota on.
Needs the owner: exit P/E values 15, 1.2, 14, 35 are written in multibagger.js (fairExitPE); moving them to params.json is a shared-file change. switches.sectorPriceTwoReadings has no implementation.
Workflow timing (not Stage 1 files): scheduled runs start 3 to 7 hours late. A daily run delayed past midnight New York is skipped as incomplete. analytics.yml relies on clock order (open item 24).

## Part 15: 31 December 2026
- Checked against main f99de0d: all 57 suites pass.
- replay-shock and screener-run tests no longer assume any switch is off.
- Switch flips: wiring.test.js line "every new switch ships off" (Stage 0 file) still fails when any switch is on. Proposed, owner's approval needed: an ACCEPTED list there, edited in the same pull request as the switch.
- Open item 31 (growth-spending reading against peers) is new work after Stage 1, not part of the plan's Stage 1.
