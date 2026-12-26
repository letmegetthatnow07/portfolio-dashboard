# The 28 open items, re-judged, and the order of work (25 Dec 2026)

Test applied: does it help find, hold and review long-term compounders, using correct data and no built-in bias?

## Decisions
| # | Item | Decision |
|---|---|---|
| 1 | "Last available" verdict with date | KEEP, with the dashboard work; expires like other stale results |
| 2 | Stale observations unavailable | IMPROVE: each source gets its own limit, counted in trading days |
| 3 | Average operating and free cash margins | IMPROVE: only against comparable companies, not today's one 15% scale |
| 4 | Count cash flow once | KEEP |
| 5 | Remove 2.5 capex bonus | IMPROVE: remove together with 3; first stop it reading the old, wrong quarterly figures |
| 6 | Burn depth and runway | KEEP, facts, only for cash-burning companies |
| 7 | Delete invented insider dollars | DONE in this batch |
| 8 | Filing date for when information was known | LATER: needed for backtests |
| 9 | Split adjustment from filed ratios | LATER |
| 10 | Better peer discovery | LATER: keep industry code and say "unknown"; no cleverer method without evidence |
| 11 | Data vintage and look-ahead | MERGE with 8 |
| 12 | One metric and period, 4 valid peers | KEEP, next; switch to filer cohorts in the same step |
| 13 | Absolute checks beside peer rank | KEEP, part of 18 |
| 14 | Validate fixed industry margin and ROIC ranges | DROP: 18 replaces the ranges, so validating them is wasted work |
| 15 | Separate quality, price, conditions | KEEP: show three readings first, rewrite scoring later |
| 16 | Quality unchanged by price or market | MERGE with 15, as a test |
| 17 | Market stress labelled a proxy; unknown shown | KEEP, small dashboard change |
| 18 | Remove universal gross-margin rules | KEEP, after peer comparisons are live |
| 19 | Foreign filers, ADR ratios, funds | IMPROVE: ADRs and foreign filers are in your goal; funds are shown "not scored" |
| 20 | Bank, insurer, REIT models | SKIP for now: "not applicable" is honest, and the plan already dropped these |
| 21 | Centralise remaining calibration | IMPROVE: judgement numbers only, not every constant |
| 22 | Name the two news-age stages | MERGE with 21 |
| 23 | Every parameter has a tested consumer | MERGE with 21 |
| 24 | Validate across sectors and sizes | KEEP, required before new scoring goes live; it cannot prove future returns |
| 25 | Restricted cash, maturities, payables, contracts | IMPROVE: maturities and payables first; the rest only where large |
| 26 | Capex intensity, incremental ROIC, multi-year dilution | KEEP, raise priority for incremental ROIC and dilution |
| 27 | Segments, concentration, backlog | IMPROVE: show the filing sentence and link; never pull numbers from prose with AI |
| 28 | Saved SEC cache and request counts | LATER: only if runs become slow |

Count: 10 keep, 7 improve, 4 merge, 4 later, 1 done, 1 skip, 1 drop.

## Work not on that list that matters as much
- Sell and trim warnings have almost never fired in stored history (plan Stage 2, rule exitRuleV2).
- Automatic "what would break this thesis" rules (Stage 1).
- The old quarterly SEC reader compares year-to-date figures as quarters (Stage 2/3).
- The press-release AI call still runs, though nothing should depend on it (Stage 2).
- Security (Part 4): public repository and APIs that accept changes without a login.

## Order
1. **Correct inputs:** old SEC reader, sector check (12), stale limits (2), remove the AI press-release call.
2. **Honest verdicts:** data-coverage rule, range rule live, cash flow once (4, 5).
3. **Fair comparisons:** cohorts live, gross-margin rules out (3, 13, 18), broad validation (24).
4. **Hold and review:** thesis rules, exit monitor, incremental ROIC and dilution (26), maturities (25).
5. **Show it:** three readings on the dashboard (15, 17, 1), alerts.
6. **Check outcomes:** performance tracking, then a slimmer independent checker.
