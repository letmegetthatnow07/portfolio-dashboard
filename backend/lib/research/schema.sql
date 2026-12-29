-- Research tables on Neon: the same columns as the Supabase ones (Stage 0 and its fixes). Safe to run again.
create table if not exists public.source_documents (id bigint generated always as identity primary key, symbol text, cik text, source text not null, doc_type text not null, accession text, url text, public_at timestamptz, retrieved_at timestamptz not null default now(), hash text not null unique, storage_path text);
create table if not exists public.financial_facts (id bigint generated always as identity primary key, symbol text not null, cik text, concept text not null, value numeric, state text not null check (state in ('OK','MISSING','INSUFFICIENT_HISTORY','NOT_APPLICABLE','UNVERIFIED','STALE','FAILED','DISPUTED','REJECTED')), source text not null, accession text, period_start date, period_end date, public_at timestamptz, ingested_at timestamptz not null default now(), retrieved_at timestamptz, unit text, currency text, scale numeric, share_basis text, accounting_basis text, dimensions jsonb, hash text not null unique, reason text, taxonomy text, form text, context_ref text, fiscal_year integer, fiscal_period text, check (state <> 'OK' or value is not null));
create table if not exists public.insider_transactions (id bigint generated always as identity primary key, symbol text not null, cik text, accession text not null, line_no integer not null, insider_name text, role text, code text, shares numeric, price numeric, transaction_date date, public_at timestamptz, hash text not null unique, is_10b5_1 boolean, form text, amends_accession text);
create table if not exists public.etf_holdings (id bigint generated always as identity primary key, etf_symbol text not null, as_of date not null, holding_symbol text, name text not null, weight numeric, accession text, public_at timestamptz, unique (etf_symbol, as_of, name));
create table if not exists public.transcript_turns (id bigint generated always as identity primary key, symbol text not null, event_date date not null, turn_index integer not null, speaker text, role text, section text, body text not null, source text not null, hash text not null unique, unique (symbol, event_date, turn_index, source));
create index if not exists financial_facts_lookup on public.financial_facts (symbol, concept, period_end desc);
create index if not exists insider_transactions_lookup on public.insider_transactions (symbol, transaction_date desc);
create index if not exists source_documents_lookup on public.source_documents (symbol, source);
-- A corrected transcript is a new version (its own source_documents row); the original stays.
alter table public.transcript_turns add column if not exists document_hash text;
alter table public.transcript_turns drop constraint if exists transcript_turns_symbol_event_date_turn_index_source_key;
alter table public.transcript_turns alter column document_hash set not null;
create unique index if not exists transcript_turns_version on public.transcript_turns (document_hash, turn_index);
-- Transcript turn details, so no speaker or timing is lost.
alter table public.transcript_turns add column if not exists speaker_index integer;
alter table public.transcript_turns add column if not exists start_seconds numeric;
alter table public.transcript_turns add column if not exists end_seconds numeric;
