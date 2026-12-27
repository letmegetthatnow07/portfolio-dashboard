# Analytics: returns, risk and later performance

## What was built
- `backend/lib/analytics/`: ledger, returns (XIRR, time-weighted, same money in SPY and QQQ, USD and INR), risk,
  concentration with fund look-through, stress, tax timing, later performance of every evaluated name. Job: `run.js`.
- `.github/workflows/analytics.yml`: weekdays 23:30 UTC; manual run; a push to branch `analytics` is a read-only trial.
- `generate-correlation.js`: same saved keys and verdict codes. Rules moved to `lib/analytics/correlation.js`, numbers to
  `lib/analytics/config.json`. A missing alpha or quality is left out (was 0); a row with beta 1 and excess 0 (old failure
  default) is left out; returns must be one session apart when a stored calendar covers them; regime rows are paged;
  "recommendation" wording removed from the reason text. On complete data the output matches the old script.

## Saved data (for the read API)
| Where | Kind | Holds |
| --- | --- | --- |
| analytics_snapshots | `performance` | historyState, from, state, reason, usd/inr {xirr, twr, cagr}, benchmarks, realised, taxTiming, grossOfWithholding |
| analytics_snapshots | `risk` | back-cast of current weights, concentration, stress, unpriced |
| analytics_snapshots | `tracking` (one a week) | names[]: sinceFirst, sinceLast, sinceRemoval; summary[] by verdict and horizon |
| prediction_outcomes | - | matured predictions (6, 12, 36, 60 months) |
| analytics_snapshots | `outcome:<type>:<source>:<months>` | matured screens, daily signals, removals |
| analytics_snapshots | `evaluation_entry:*`, `ledger_opening`, `market_data` | working records |

Returns are fractions (0.1 = 10%). A null is unknown, never 0.

## Meanings the record-trade form must follow
- Price and amounts in USD. `DIVIDEND`, `WITHHOLDING`, `FEE` use `amount`. `TRANSFER` uses a signed `quantity` and a price.
- `SPLIT` rows are ignored: splits come from the provider. `DEPOSIT`/`WITHDRAWAL` are ignored: cash is not tracked.
- `MERGER`/`SPIN_OFF` mark performance UNVERIFIED (not built).
- A correction is a new row with `corrects_id`.

## Needed from other stages
- Stage 8: read routes for the kinds above; record-trade route.
- Stage 9: views. Relabel "Recommend" in CorrelationHeatmap.jsx (the plan asks for no recommend wording; the codes were
  kept so the current screen still works). The same file shows a null alpha as 0 in "alpha edge".
- Stage 10: registry entries for the analytics formulas; a test that merger/spin-off handling exists if ever needed.

## Shared files touched
New test files only: `backend/tests/analytics-math.test.js`, `analytics-ledger.test.js`, `analytics-outcomes.test.js`,
`correlation-rules.test.js`. No existing file of another stage was changed. Imports only: evidence-store, provider,
params, returns, industry, instrument, market-calendar.

## Not verified
- Never run against live Redis, Supabase, Polygon or FRED. The trial run is the first check, including whether the free
  Polygon plan returns splits and dividends.
- Holdings changed in the dashboard without a recorded trade make performance UNVERIFIED (by design) until trades can be
  recorded, or the manual run's "reset_opening" box starts the record again. The same happens after a stock split until
  the share count is edited.
- Long-term holding period (24 months) is from the plan: confirm with a tax professional.
