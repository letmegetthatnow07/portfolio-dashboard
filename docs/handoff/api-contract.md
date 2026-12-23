# API contract for Stages 8 and 9

## Routes and the 12-function limit
api/ holds 12 function files today, the Vercel Hobby limit. Stage 8:
- removes filing-narrative/[symbol].js and earnings-event/[symbol].js (the old earnings URL is kept by a rewrite in vercel.json),
- adds portfolio/research.js, giving 11 functions. The twelfth is reserved for Market Radar.
- Recording a trade is a POST to research.js, so no further function is needed.

Existing fields and routes stay as they are; new fields are additive. A missing number is null with a state, never 0 or 5.

## Envelope for every read
```json
{ "state": "OK", "asOf": "2026-12-22T22:00:00Z", "source": "supabase", "coverage": null, "reason": null, "data": {} }
```

## GET /api/portfolio/research?view=...
view is one of: evidence, thesis, performance, risk, health, earnings, shocks, findings.
`symbol` is required for evidence, thesis and earnings. A view with no data yet returns state MISSING, data null and a reason.

thesis:
```json
{ "symbol": "AAA", "status": "UNVERIFIED", "version": 1,
  "criteria": [{ "id": "revenue_floor", "result": "UNKNOWN", "reason": "INSUFFICIENT_HISTORY" }] }
```
health:
```json
{ "systemHalt": false, "lastRuns": [{ "job": "daily-update", "status": "COMPLETE", "finishedAt": "2026-12-22T22:10:00Z" }],
  "quotas": [{ "provider": "fmp", "used": 40, "cap": 175 }], "queued": [] }
```
performance:
```json
{ "historyState": "HISTORY_INCOMPLETE", "from": null, "usd": { "xirr": null, "twr": null }, "inr": { "xirr": null, "twr": null } }
```

## Scored stock (additions on GET /api/portfolio)
```json
{ "symbol": "AAA", "verdictState": "PROVISIONAL",
  "scoreResult": { "score": 6.2, "profile": "stock_no_insider", "coverage": 0.75, "expectedWeight": 1, "observedWeight": 0.75,
    "missing": ["rating"], "blockers": [], "modelVersion": "x", "paramsVersion": "2026-12-stage0", "asOf": "2026-12-22T22:00:00Z" },
  "quality_signal": null, "composite_signal": "HOLD", "thesis_status": null, "portfolio_action": null,
  "risk_status": null, "execution_note": null }
```

## POST /api/portfolio/research?view=transaction
```json
{ "type": "BUY", "symbol": "AAA", "trade_date": "2026-12-01", "quantity": 2, "price": 100.5, "fees": 1.2, "currency": "USD", "lot_id": null, "corrects_id": null }
```
type is one of BUY, SELL, DIVIDEND, WITHHOLDING, FEE, SPLIT, MERGER, SPIN_OFF, DEPOSIT, WITHDRAWAL, TRANSFER.
This write is open to anyone until the login in Part 4 exists.

Sample shapes not listed here (evidence, risk, earnings, shocks, findings) are Stage 8's to define and add to this file.
