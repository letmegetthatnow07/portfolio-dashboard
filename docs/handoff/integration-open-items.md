# Open items for integration (plan stage 10). Read this first. Updated 29 December 2026

Each item says what is wrong, what to do and how to know it is done. Found by reading the code on main; not every
effect has been observed in live results. Also read "Left for integration" in daily-engine.md, the list in
analytics.md and storage-decisions.md.

## One fact, one source (can show different numbers today)
1. Insiders. daily-update.js fetches Form 4 itself (lib/sec/form4 fetchInsiderForm4); Stage 3 stores
   insider_transactions. Do: the daily engine reads the stored rows through evidence-store.js, applies
   insiders.currentInsiderRows (4/A corrections) and uses totals only when sec_ingest_status.insidersComplete.
   Fix evidence-store.getInsiderSummary the same way. Done when: one fetch path, a fixture with an amendment, and a
   before/after table of insider scores.
2. Cash flow. evidence-report.js uses lib/sec/cashflow.js on companyfacts; the engine uses sec-figures.js on 'q:'
   rows. Do: the report reads the same rows. Done when: both show the same figure for the same quarter.
3. Cash-flow switch. switches.secCashFlow is off, so live scores do not use SEC figures. Do: show before/after and
   ask the owner before turning it on. Never turn it on without approval.
4. Peer figures. lib/sec/peers.js reads SEC directly for gross margin and growth. Do: check that a tracked
   company's own figure there equals the one from its 'q:' rows.

## Missing or partial
5. 40-F and 6-K financial statements sit in attachments that are not opened: no going-concern flag there does not
   mean no concern. Do: read the attachments, or show these names as not checked.
6. Formula registry: register the SEC quarter rebuild.
7. Sample quarters of tracked names against filings (only 8 lines of one large filer and one capex total so far).
8. Transcripts: the results-filing link is a date match (verified: false); providerReleaseId could confirm it.
   Company-published origin is not known. Prepared remarks and questions are not split. A text restored to an
   earlier version keeps showing the middle one.
9. SEC calls do not go through reserve_calls().
10. Nothing watches Neon compute hours or monthly transfer on either database (confirm whether Stage 7 covers it).
    The nightly Supabase dump counts towards transfer.

## Rules for other stages (check they were kept)
11. Stages 8 and 9 must not serve transcript text while the site and APIs need no login.
12. Stage 8: write the stock registry on every add, remove and screen; no hard delete of holdings.
13. Done (29 December): "Data 100%" beside missing cash flow. Coverage now counts gaps inside fundamentals; other gaps have their own column.

## Checked, no conflict found
- Every workflow step that reads the research tables has NEON_DATABASE_URL; no API route reads them yet.
- Stock cleanup deletes SEC rows only; transcripts, verdict history and prices stay.

## Added 30 December 2026 (daily engine)
14. Share counts: lib/thesis.js reads the merged b:sharesOutstanding series and only guards splits over 50%. sec-figures.js compares one tag with itself and checks split history. Do: one shared rule. Done when: a 5-for-4 split fixture leaves the thesis INTACT.
15. multibagger-screen.js and api/portfolio/multibagger.js still read filing_narrative_* keys, which nothing has written since that script was removed. Do: stop reading them.
16. switches.shockRules changes both the daily engine and the screener's sector price reading: show both effects before turning it on.
17. The screener does not use quota-http.js, so provider caps do not count its calls.
18. This repository is public and the run summaries and score_history.csv show holdings.

## Recommendations reviewed 30 December 2026: done now and left for later
Done: provider key and failed-run status in switch-checks and share-check; lib/filed-facts.js (quarantine-aware reader);
tests/end-to-end.test.js; hand check of the newest full year against company results for KO, RIVN, AMZN and SMCI
(operating cash flow and capex matched; ASML has no stored quarters and reads as missing).

19. Screener (stage 1) reads financial_facts without removing quarantined rows. Do: use lib/filed-facts.js in
    multibagger-screen.js. Done when: a quarantined row cannot change a thesis in a fixture.
20. Share change (stage 1): see item 14. Do: thesis.js uses shareHistory and sharesNetOfSplits from sec-figures.js.
21. Insiders: see item 1. It changes scores: show before and after and ask the owner first.
22. Cash flow: see item 2. Only evidence-report.js still uses cashflow.js; the file stays until that report moves.
23. Provider calls: see items 9 and 17. Screener and SEC calls are not counted. Turn providerQuota on only after both.
24. Order of jobs relies on clock times (SEC ingest every 3 hours, end of day 22:00, analytics 23:30 UTC) and GitHub can
    start late. Do: analytics starts from the pipeline's completion (workflow_run), and the daily run reports the age of
    the last SEC ingest. Done when: a late run cannot make analytics read yesterday's scores as today's.
25. Dashboard (stage 9): one source per fact. Show the stored score, coverage, gate reasons, cash-flow and share status;
    never recompute them in the page.

## Update 31 December 2026
- Items 14, 19 and 20 are done by the screener upload (fc628e2): thesis.js uses sec-figures.js for share change and the
  screener reads filed rows through lib/filed-facts.js.
- That upload's quarantine test expected BROKEN from one bad quarter (the rule gives WATCH). It failed the test step, so
  the nightly run of 30 December (pipeline run 937) wrote no scores. Fixed in thesis.test.js.


## Nightly run of 30 December (manual, 31 December 08:36 IST) and reconciliation
- Rows saved as 2026-12-30: no missing day.
- Trailing year, reported periods against stored quarters: operating cash flow and capex agree for CRWD, RKLB, LLY, GOOG,
  ALAB, NVT and NVDA. LLY capex was checked by hand: 7.841 + 8.437 - 5.294 = 10.984 (USD bn).
26. Live insider feed (sec-api) returned nothing for all 7 companies, so ratings use the no-insider profile. Cause not
    confirmed (see "Insider feed unavailable" in the run log). Filed Form 4 rows exist for all 7: see item 21.
27. Thesis trial could not check share_count for 5 holdings; the report does not show why. Suspected: split requests
    sent back to back are refused. Do (screener): space the calls and print the reason.
28. secCashFlow review: capex exception raises the cash-flow sub-score but does not soften the yield adjustment or the
    stock-pay penalty (GOOG fundamentals 8.29 -> 4.49). A rule change needs the owner's approval.

## Update 31 December 2026 (evening): recommendations on cash flow, evidence and coverage
Done: 27 (shared lib/split-history.js with Retry-After, bounded retries, cache and reasons; used by the daily engine and the
screener; thesis shows why share_count was not checked). Weighted and required input coverage shown separately.
Shadow only: five-column one-change comparison (lib/experiments.js); revised cash-flow rules in params REVISED_CASHFLOW;
growth-spending reading (lib/reinvestment.js, snapshots kind 'reinvestment'). Item 26 cause confirmed: sec-api returns 429.
switches.filedInsiders (OFF) makes filed Form 4 the insider source (items 13, 21); the score basis records it.

Still to do:
29. One source-resolution contract used by live, shadow, gate and dashboard (stages 9 and 10). Add confidence
    (source, age, completeness) and not-applicable inputs by business model.
30. Filings stage: store R&D, depreciation and acquisition cash flows, so maintenance and growth spending can be told apart.
31. Growth-spending reading: compare with same-industry peers using the screener's existing peer rules (stage 1), and
    add rate, credit and cycle context from its sector-health work. No second peer or macro engine.
32. Stage 4: extract management's capital-spending guidance, demand, capacity and timelines as quoted, dated evidence.
33. Stage 5: point-in-time, walk-forward test of the revised rules and the growth-spending reading over a broad universe,
    including delisted names. Nothing here is validated against later returns yet.
34. Valuation for fast growers and sector-specific alternatives to one cash-flow yield table.
35. Registry entries for the new formulas (tell the owner before changing docs/formulas).
36. filedInsiders uses the daily Form 4 reader, not the stored insider_transactions rows; reconcile the two (item 1).

## Update 1 January 2027
- Nightly run of 31 December succeeded; split check worked (NO_SPLITS 5, OK 1, SEC_CONFLICT 1).
- Growth-spending reading corrected (see recommendations.md). R&D, D&A, acquisition, goodwill, intangible, lease and two
  debt tags added to sec-config; the ingest re-reads companies when the tag lists change. Check them against filings.
37. filedInsiders: every company loses about 0.45 because any large-company sale exceeds the fixed dollar limit. Do: size
    sales against market value and the company's own history before switching on. Done when: a routine pre-planned sale
    at a very large company does not score like heavy selling.
38. Ombudsman stage: use edgartools (MIT) for custom tags and segment data in the second reading; Arelle only if needed.

