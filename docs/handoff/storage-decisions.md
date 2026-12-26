# Storage and Stock Memory: decisions

26 December 2026. Every build chat reads this with `stages.md`. Nothing here is built yet.

## Where data lives (each kind of data has ONE home)
| Home | Holds |
| --- | --- |
| Supabase (source of truth) | Portfolio, screener, stock registry, ever-held protection, user decisions, verdict history (`multibagger_results`, `predictions`, `prediction_outcomes`), daily scores and prices |
| Neon (research data) | `financial_facts`, `insider_transactions`, `source_documents`, `etf_holdings`, transcript text and turns |
| Cloudflare R2 | Not used yet. Optional archive later, never a live database |

Redis stays the live cache. Today it also holds the live portfolio and watchlist; Stage 8 makes Supabase authoritative.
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
- Only an explicit removal record can queue a job. An empty or unreadable list deletes nothing.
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
| Neon tables, store routing, registry and queue tables, cleanup worker, size guard, Neon backup, seeding the registry | A separate `storage` branch. Merge before Stage 4b |
| Transcripts: write through `evidence-store.js` only; do not edit that file | Stage 4 |
| Track later price performance of every evaluated name, including removed ones | Stage 5 |
| Storage and failed-cleanup alerts | Stage 7 |
| Registry writes on add and remove, queue entry, no hard delete of holdings, Supabase authoritative | Stage 8 |
| "Previously evaluated" reminder, storage panel | Stage 9 |
| Formula registry entries, insider amendment double count, sample checks against filings | Stage 10 |

Segment-level XBRL figures: not planned unless a rule needs them.

## Known gaps today
- Removing a holding erases it (`api/portfolio/delete/[id].js`). Until Stage 8, record sales outside the app.
- There is no record of holdings sold before now.
- Nothing is deleted from any database until Stage 8 writes removal records.
