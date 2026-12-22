# Stage 0, part A (built on main at feb01705; the only commit after the plan's 5fdb9473 is the EOD CSV)

## Changes
- Contracts: lib/contracts.js (observation, scoreResult, five gates, point-in-time check); shared/observation.js has all nine states.
- lib/provider.js (quota, Retry-After, redaction, shape check) and lib/shock.js. Nothing imports either yet.
- params.json: layer2, gates, switches (all off), shock, providers. No existing value changed.
- Tests: run-all finds every *.test.js; golden outputs for both engines; tests.yml uses npm ci; lockfile rebuilt.
- Workflows: maintenance.yml, backup.yml.

## Contract for part B
reserve({ provider, windowStart, n, cap }) -> boolean, to be backed by SQL reserve_calls(p_provider, p_window_start, p_n, p_cap).

## Choices to confirm
- Gates: the plan gives only 80% for a definitive verdict. action is also 0.8; store, calculate, display are 0.
- Shock window: 5 sessions after the latest shock, a new shock restarts the count, caps 10 and 15, early end when calm.
- Provider windows are fixed windows; the in-process minimum gap limits bursts inside one run only.

## Not built (part B)
Migration (all tables, row-level security, roles, reserve_calls), migrate.yml, evidence-store.js, formula registry
and fingerprints, api-contract.md. The migration needs docs/handoff/schema-current.sql first.

## Plan issues found
- Registry test ("every exported calculation has a tag") needs tags in files owned by Stages 1 and 2.
- earnings-event.js and filing-narrative.js write different column sets to earnings_events. Check against the export.
- backend/logs/app.log was tracked in a public repository. Untracking does not remove it from history (Part 4).

## Unverified
- maintenance.yml and backup.yml have not run on GitHub. Backup and restore scripts were tested on local Postgres 16
  with a small stand-in schema, not on Supabase.
- reserve_calls does not exist yet. Shock rules are tested on synthetic series only, not on the RKLB/ALAB/CRWD history.

# Part B
Added: migration, migrate.yml, apply-migrations.sh, evidence-store.js, formula registry (first entries), api-contract.md (draft).
- Also turns row-level security on for daily_metrics, regime_flags, intraday_news_log, fundamentals, human_overrides.
- Setup: environment production-db with yourself as required reviewer, before merging.
- Ombudsman roles are nologin; Stage 6 decides how it signs in. Tables added later need their own ombudsman policy.
- Registry is incomplete: pending functions are listed in registry.json; script formulas, ingested fields and analytics are not yet covered.
  Fingerprints table exists; the nightly drift comparison is not built (it needs a scheduled job from a later stage).
- Migration rehearsal copies the live database at that moment, not last night's file.
- Schema export shows earnings_events.event_type is NOT NULL and earnings-event.js does not send it (Stage 2).

# Close-out
Part A and B are merged and the migration is applied to production.
Added: fixtures for exported engine functions, nightly drift check (formula-drift.yml).

## Carried forward
| Item | Goes to |
|---|---|
| Formulas inline in daily-update.js, news-update.js, correlation: move into functions, register, add hand-calculated fixtures | Stage 2 and 5 |
| @formula tags in engine files | Owning stage |
| Register ingested fields (unit, period, currency, source) | Stage that ingests them (2, 3) |
| Shock rules on stored history (RKLB, ALAB, CRWD) | Stage 2, before shockRules is switched on |
| API contract: confirm against the Stage 8 text | Before Stages 8 and 9 |
| earnings_events.event_type is required but not sent | Stage 2 |
