# API contract (draft for Stages 8 and 9)

Draft: written from Part 1 and the current routes. Confirm against the Stage 8 text before building on it.

- api/ already holds 12 function files, the Vercel Hobby limit. New reads go into an existing route as `?view=`.
- Existing fields and routes stay as they are. New fields are additive.
- A missing number is null with a state, never 0 or 5.

## GET /api/portfolio (additions per stock)
```json
{ "symbol": "AAA",
  "scoreResult": { "score": 6.2, "profile": "stock_no_insider", "coverage": 0.75, "expectedWeight": 1, "observedWeight": 0.75,
    "missing": ["rating"], "blockers": [], "modelVersion": "x", "paramsVersion": "2026-12-stage0", "asOf": "2026-12-22T22:00:00Z" },
  "verdictState": "PROVISIONAL",
  "quality_signal": null, "composite_signal": "HOLD", "thesis_status": null, "portfolio_action": null,
  "risk_status": null, "execution_note": null }
```

## GET /api/portfolio/history?view=transactions
```json
{ "state": "OK", "asOf": "2026-12-22T22:00:00Z", "reason": null,
  "data": [{ "symbol": "AAA", "type": "BUY", "trade_date": "2026-12-01", "quantity": 2, "price": 100.5, "fees": null, "currency": "USD" }] }
```

## GET /api/portfolio/history?view=status
```json
{ "state": "OK", "asOf": "2026-12-22T22:00:00Z", "reason": null,
  "data": { "systemHalt": false, "lastRun": { "job": "daily-update", "status": "COMPLETE" } } }
```

Writes (recording a trade) depend on authentication (Part 4) and are not specified here.
