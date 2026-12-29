# Earnings transcripts (plan stages 4a and 4b). Merged into main on 29 December 2026

## Status
- 4a benchmark: PROCEED, 28 of 28 quarters retrieved (7 companies), 28 December 2026.
- 4b trial on the live service and Neon: passed, 29 December 2026.
- First full run on main: 29 December 2026. 24 calls stored and 4 already saved by the trial (28 of 28), 7 companies,
  none deferred or rejected. It runs daily at 02:40 UTC.
- Transcript text, turns and their source_documents rows are on Neon. They are never removed by stock cleanup.

## Part A
### Added (new files only)
- backend/lib/earnings-transcripts/: transcript-config.json, client.js, completeness.js, benchmark.js, benchmark-run.txt
- backend/scripts/benchmark-transcripts.js, .github/workflows/transcript-benchmark.yml, backend/tests/transcripts.test.js
- Written by the workflow: docs/handoff/transcript-decision.json

## Shared files touched
None in part A. provider.js, evidence-store.js and shared/instrument.js are used unchanged.

## How the benchmark judges
- "Explained" means the company published nothing (notPublished, noCallHeld). Presentation-only calls are counted
  apart and toward the 90%, never as retrieved; storage must label them. Failed or
  unattempted captures, filed summaries and partial recordings count as missing.
- The latest four fiscal quarters must be consecutive. A call still being transcribed is skipped for 10 days.
- A transcript answered under another ticker is accepted only when the SEC list gives both the same CIK
  (identity.js). Part B must file it under the held security.
- A PROCEED counts for 30 days, only for the same rules and code. Changing holdings does not
  cancel it. It is checked when storage is switched on and when the part A rules change, not every 30 days.
- A run with no retrieved transcript is REJECT even if every quarter is explained.
- The report holds counts and one-way company codes only, because the repository is public.

## Licence (equibles.com/docs/licensing, read 26 December 2026)
Private storage is allowed on every plan, Free included. Showing the data to other people needs Pro. The Terms govern.

## For later stages
- Stages 8 and 9 must not serve transcript text while the site and APIs are open without a login: on the Free
  plan that is distribution.

## Part B
- backend/lib/earnings-transcripts/ingest.js and ingest-config.json, backend/scripts/ingest-transcripts.js,
  .github/workflows/transcript-ingest.yml, backend/tests/transcript-ingest.test.js. No part A file changed.
- Current operating holdings, latest four quarters, daily. Calls from the last 14 days are read again, so a
  correction is saved as a new version.
- source_documents (source 'equibles') is the version; its turns share document_hash; analytics_snapshots kind
  'transcript_version:<hash>' holds the call details, the results 8-K link (or null) and the provider's corrections.
- The service does not say whether a transcript is company-published. doc_type is transcript_recording_aligned
  (turns are timed), transcript_origin_unconfirmed, or transcript_presentation_only. This differs from the plan.
- Readers use readTranscripts(). Keyword search only; nothing is scored. Prepared remarks and questions are not split.
- The first run needs a current PROCEED; after that the flag 'transcripts_store' stands ('off' stops it).
- Turns keep speaker_index, start_seconds and end_seconds (Neon only; added by ensureSchema).
- release8K is a date match marked verified:false; providerReleaseId is the service's own link.
- transcriptUpdatedAt triggers a re-read when the service sends it; the 14-day recheck stays. Whether the live
  service sends it has not been confirmed (the trial's 'withChangeDate' count shows it).
- The flag stores the part A rules hash; changed rules stop storage until a new PROCEED.
- Presentation-only stays its own category and still counts as explained (part A is unchanged).
- Trial (one company, saved and read back): create or change backend/lib/earnings-transcripts/trial-run.txt on a
  branch named Stage-4. benchmark-run.txt there starts the benchmark. Neither is needed for daily runs.
- The request cap is 70 a day (params.json), shared by benchmark, trial and daily run; it resets at 00:00 UTC.
- Also changed for part B: lib/research/schema.sql (turn columns) and lib/research/neon.js (explicit sslmode).
- Company order changes daily, so the daily limit does not starve the same companies. A run that only deferred
  is red. A benchmark run that read nothing keeps the earlier PROCEED.
- Known limit: if the service changes a text and later restores the old one, readers still show the middle version.
