# Stage 3, part A: SEC filings and facts (built on main at be206d3)

## Changes (all new files; no existing file was edited)
- backend/lib/sec/: sec-config.json, quarters.js, facts.js, filings.js, text-rules.js, insiders.js, nport.js
- backend/scripts/ingest-sec.js, .github/workflows/sec-ingest.yml
- backend/tests/sec-quarters.test.js, sec-ingest.test.js
- cashflow.js, evidence.js, form4.js and peers.js are unchanged (the daily engine and evidence report use them).

## Contract for other stages (read through the Stage 0 store; import nothing from Stage 3)
- financial_facts, concept 'q:<name>': discrete quarters. Names: revenue, ocf, capex, netIncome, sbc, grossProfit,
  costOfRevenue, operatingIncome, interestExpense.
  getEvidenceDigest key example: "q:ocf|QUARTER|USD". For the same quarter a year earlier, query the concept with
  public_at <= asOf and match period_end by date.
- concept 'b:<name>': balances (cash, shortInvestments, receivables, inventory, assetsCurrent, liabilitiesCurrent,
  debtCurrent, debtNoncurrent, equity, sharesOutstanding). Digest key example: "b:cash|INSTANT|USD".
- Always check state: DISPUTED rows are stored and must not reach a verdict. No row means MISSING.
- Rows are append-only. A restatement is a second row with a later public_at.
- analytics_snapshots kind 'filing_flags' (8-K items, sentences, changed risk paragraphs; state UNVERIFIED, never scored).
- analytics_snapshots kind 'sec_ingest_status': insidersComplete must be true before insider totals are used.

## Needed from another stage
- evidence-store.getInsiderSummary (Stage 0) sums originals and their 4/A corrections. Nothing calls it yet.
  Whoever first uses it must apply the currentRows rule first (see insiders.currentInsiderRows). Stage 10 or a small
  approved Stage 0 fix.
- docs/formulas/registry.json: register the quarter rebuild and the ingested fields (Stage 10, to avoid a merge clash).

## Choices that differ from the plan
- SEC calls use shared/sec.js (2 a second) and not reserve_calls(): provider.js cannot fetch HTML or XML, and a
  one-second counter window would add a database row per active second.
- All holdings and watchlist names are checked every 3 hours; no earnings-calendar narrowing.
- Settings are in lib/sec/sec-config.json, so params.json (edited by Stage 2) is not touched.

## Not built
Holdings for funds that are one series inside a multi-fund trust (they show as not found); segment and company-specific
XBRL tags; risk-paragraph comparison for 20-F; the 80% database-size stop; raw file storage.

## Unverified
Never run against the real SEC, Supabase or Redis. Tested only on made-up data. Acceptance still open: check 20 sampled
quarters against filings (the trial run prints them).
