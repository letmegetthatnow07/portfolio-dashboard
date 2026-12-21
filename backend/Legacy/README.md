# Legacy (not used by the live system)

These files belong to the first, SQLite/file-based version of the dashboard, plus one finished one-off patch script.
Nothing in `backend/scripts`, `backend/lib`, `api/` or `src/` imports them. They are kept only for reference because
several of them contain rules the live system has since replaced (for example a neutral default score of 5, a different
weight scheme, a different tax rate). Do not wire them back in. Delete the folder whenever you like.

| File | What it was |
|---|---|
| dataStorage.js, portfolio-data.json | JSON-file portfolio store (replaced by Redis) |
| initDatabase.js, init-db.js, getPortfolioWithScores.js, stocks.db | SQLite schema and reads (replaced by Supabase + Redis) |
| fetchFinance.js, fetchForm4.js, deduplicationCache.js, parseQuarterlyFiling.js | First-generation data fetchers (replaced by daily-update.js and the shared SEC client) |
| apply-earnings-patch.js | One-off patch that wired earnings-context into daily-update.js (already applied) |
