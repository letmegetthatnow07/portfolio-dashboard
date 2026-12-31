# Stage ownership and merge rules

| Stage | Owns | Needs first |
|---|---|---|
| 0 | tests, maintenance, migrate and backup workflows; supabase/migrations/; contracts.js, evidence-store.js, provider.js, shock.js; docs/formulas/; params.json and its loaders; package*.json; run-all.js, wiring.test.js | none |
| 1 | multibagger.js, multibagger-screen.js, mb-store.js, earnings-context.js, industry.js, their tests, config/thesis-rules.json | 0 |
| 2 | daily-update.js, news-update.js, quant-engine.js, returns.js, cascade-status.js, layer1-gate.js, shock-rules.js, history-writer.js, exit-rule.js, sec-figures.js, score-basis.js, listing-notice.js, share-check.js, share-check.yml, cashflow-check.js, cashflow-check.yml, data-audit.js, filed-facts.js, split-history.js, experiments.js, reinvestment.js, quota-http.js, shock-check.js, shock-check.yml, validateAndNormalize.js, advancedNewsAnalyzer.js, earnings-event.js, redis-check.js, daily-update.yml | 0 |
| 3 | backend/lib/sec/, ingest-sec.js, sec-ingest.yml | 0 |
| 4a, 4b | earnings transcripts | 0; 4b after 4a |
| 5 | backend/lib/analytics/, generate-correlation.js, analytics.yml | 0 |
| 6 | ombudsman/, ombudsman.yml, oracle.test.js | 0 |
| 7 | notify.js, monitor.yml | 0 |
| 8 | api/, vercel.json | 0 |
| 9 | src/ (not params.json) | 8 merged |
| 10 | integration; may patch any file for a proven defect; start from integration-open-items.md | all |

## Rules
1. A stage starts from the latest main, on its own branch.
2. Before merging, update the branch from main and wait for Tests to pass.
3. Merge each finished stage by pull request, one at a time. Do not save all merges for the end.
4. A change to a file the stage does not own is listed in its handoff note under "Shared files touched".
5. Never upload a file copied from an older ZIP than the branch: it silently replaces newer work.
6. Tests are cumulative. A test is never removed or weakened to make a merge pass.
7. Feature switches stay off until their acceptance tests pass.
8. A branch that stays open for long merges main into itself after each upload to main. This changes the branch only.
9. New code and test files are named for what they do, not for a stage number.
