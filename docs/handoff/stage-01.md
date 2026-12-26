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

## Open decision
Watchlist names never have analyst or insider scores, so they always lack that 5%. Proposal: remove that part from the Layer 2 score.

## Stage 1 still open
Sector metric and 4 peers, persistence on new data only, ADR conversion, bear-case boundary, solver tests, single clock, share-change source, thesis rules, shock handling, profile cache.
