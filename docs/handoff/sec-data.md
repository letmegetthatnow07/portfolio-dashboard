# SEC filings and facts (plan stage 3). Merged and running on main. Updated 29 December 2026

## Files
- backend/lib/sec/: sec-config.json, quarters.js, facts.js, filings.js, text-rules.js, insiders.js, nport.js, funds.js
- backend/scripts/ingest-sec.js, .github/workflows/sec-ingest.yml
- backend/tests/sec-quarters.test.js, sec-ingest.test.js, sec-text.test.js, sec-capex.test.js
- Older helpers, unchanged: cashflow.js, evidence.js, form4.js, peers.js.

## Running
Every 3 hours on weekdays, after the storage upkeep step: all holdings and watchlist names. A run stops after
maxRunMinutes and resumes. A filing counts as seen only after everything from it was saved. The log is public and
names no company. A trial (nothing saved) runs on request or on a push to the `storage` branch.

## Where the data is
financial_facts, insider_transactions, source_documents and etf_holdings are on NEON (see storage-decisions.md).
analytics_snapshots is on Supabase. Read and write through backend/lib/evidence-store.js only.

## Contract
- 'q:<name>' discrete quarters: revenue, ocf, capex, netIncome, sbc, grossProfit, costOfRevenue, operatingIncome,
  interestExpense. 'b:<name>' balances: cash, shortInvestments, receivables, inventory, assetsCurrent,
  liabilitiesCurrent, debtCurrent, debtNoncurrent, equity, sharesOutstanding.
- Always check state: DISPUTED rows must not reach a verdict. No row means MISSING.
- Append-only. A quarter can have several rows (restatement or rounding): use the latest public_at for each
  period_end. Never add up all rows.
- capex: PaymentsToAcquireOtherPropertyPlantAndEquipment is used only where no usual tag reports any overlapping
  period; the row's reason names the tag.
- analytics_snapshots: 'filing_flags' (8-K items, sentences, changed risk paragraphs; UNVERIFIED),
  'sec_ingest_status' (insidersComplete must be true before insider totals are used), 'sec_facts_rules'.
- Going concern: US GAAP and IFRS wording is kept under rule 'goingConcern'. Wording where the doubt itself is
  conditional is kept under 'goingConcernConditional', which no rule acts on.
- When the tag lists or phrase rules change, loaded companies and filings are read again by themselves.
- Readers today: sec-figures.js, thesis.js, multibagger-screen.js, evidence-report.js, the daily engine.

## Choices that differ from the plan
- SEC calls use shared/sec.js (2 a second), not reserve_calls(): provider.js cannot fetch HTML or XML.
- All names are checked every 3 hours; no earnings-calendar narrowing.
- Settings are in lib/sec/sec-config.json, not params.json.

## Checked on real data
- History load: 48 of 49 names; the other does not file with the SEC. A second run added nothing.
- 8 sampled quarter lines for one large filer matched its filings. One company's capex through the fallback tag
  matched its reported 2025 total. Fund holdings were read from a real report.

## Open
- The daily engine still fetches Form 4 itself (form4.fetchInsiderForm4) instead of reading insider_transactions,
  so two insider views can differ. Integration (stage 10).
- evidence-store.getInsiderSummary adds originals and their 4/A corrections. Nothing calls it. Apply
  insiders.currentInsiderRows before first use (stage 10).
- Formula registry: register the quarter rebuild itself (stage 10).
- 40-F and 6-K financial statements in attachments are not opened, so no going-concern flag there does not mean no
  concern.
- Segment and company-specific XBRL tags are not captured. Names that do not file with the SEC stay MISSING.
- Most sampled quarters on the watched names have not been checked by a person against filings.

Open items are tracked with what to do in integration-open-items.md.
