# Storage and Stock Memory: decisions

26 December 2026. Every build chat reads this with `stages.md`. Storage, registry, cleanup and size guard are built; see 'Who builds what' for the rest.

## Where data lives (each kind of data has ONE home)
| Home | Holds |
| --- | --- |
| Supabase (source of truth for the record) | Portfolio history, screener history, stock registry, ever-held protection, user decisions, verdict history (`multibagger_results`, `predictions`, `prediction_outcomes`), daily scores and prices |
| Neon (research data) | `financial_facts`, `insider_transactions`, `source_documents`, `etf_holdings`, transcript text and turns |
| Cloudflare R2 | Not used yet. Optional archive later, never a live database |

One owner per fact: Redis is authoritative for CURRENT membership (what is held or watched now). Supabase is
authoritative for HISTORY and protection (what has ever been). The registry is filled from Redis, never the reverse.
Which database holds the research tables is set by the `research_store` flag, never guessed.
All reads and writes of the Neon tables go through `backend/lib/evidence-store.js`.

## Stock Memory
- One registry row per security: permanent id, ticker, past tickers, company name, CIK, first seen, last added,
  last removed, status (ACTIVE or REMOVED), `ever_held`, times submitted.
- Every submitted add or screen is remembered. Typing alone is not.
- The engine's verdict and the user's removal are separate facts. A removal reason is optional.
- A new evaluation adds a history row. It never overwrites an old one.
- A previously evaluated name shows its last verdict, score, date and removal reason, with view or re-add.

## Removal and deletion
- Removing takes the name off the screener at once. Verdict history is kept for good.
- A cleanup job is queued with a 30-day delay (setting). Re-adding cancels it.
- Only Neon rows that can be downloaded again are deleted: facts, insider trades, filing records, fund holdings.
  Transcripts are kept (they may not be available again).
- Never deleted: anything `ever_held`, current or past. Past holdings that are not recorded are marked by hand.
- A removal is detected by comparing the registry with the live lists. A missing or empty list, or most of the list
  vanishing at once, removes nothing. The 30-day delay and a second check protect against a passing fault.
- The worker rechecks status before deleting, logs what it deleted and retries safely.

## Limits and monitoring
- Watch database size on both (Supabase 500 MB, Neon 1 GB), Neon compute hours, and monthly transfer on both.
- Size warnings at 70%, 85% and 95%. SEC loading pauses at 85% (replaces the plan's single 80% stop).
- Forecast capacity from measured growth per stock.

## Backups
The existing nightly Supabase backup stays. Neon is added as a weekly backup.

## Who builds what
| Work | Owner |
| --- | --- |
| Neon tables, store routing, registry schema, periodic reconciliation, historical protection, cleanup, size guard, Neon backup | Storage (built) |
| Transcripts: write through `evidence-store.js` only; do not edit that file. Each version is a `source_documents` row; every turn carries its `document_hash`, and the turn `hash` includes it | Stage 4 |
| Track later price performance of every evaluated name, including removed ones | Stage 5 |
| Storage and failed-cleanup alerts | Stage 7 |
| Write the registry directly on every successful add, remove and screen (counts, company name, CIK, past tickers, reason); no hard delete of holdings | Stage 8 |
| "Previously evaluated" reminder, storage panel | Stage 9 |
| Formula registry entries, insider amendment double count, sample checks against filings | Stage 10 |

Segment-level XBRL figures: not planned unless a rule needs them.

## Known gaps today
- Removing a holding erases it (`api/portfolio/delete/[id].js`). Until Stage 8, record sales outside the app.
- There is no record of holdings sold before now.
- The registry counts an add only between two maintenance runs; a stock added and removed within hours is missed.
- Supabase keeps its old copy of the research rows until it is cleared by hand after the move is confirmed.
- A removal of 3 or more names that is also over half the list is held back and reported; nothing is deleted.
