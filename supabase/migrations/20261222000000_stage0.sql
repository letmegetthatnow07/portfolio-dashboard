-- Stage 0: additive tables, row-level security, ombudsman roles, quota counter. Applied by .github/scripts/apply-migrations.sh

create table public.source_documents (id bigint generated always as identity primary key, symbol text, cik text, source text not null, doc_type text not null, accession text, url text, public_at timestamptz, retrieved_at timestamptz not null default now(), hash text not null unique, storage_path text);
alter table public.source_documents enable row level security;
create table public.financial_facts (id bigint generated always as identity primary key, symbol text not null, cik text, concept text not null, value numeric, state text not null check (state in ('OK','MISSING','INSUFFICIENT_HISTORY','NOT_APPLICABLE','UNVERIFIED','STALE','FAILED','DISPUTED','REJECTED')), source text not null, accession text, period_start date, period_end date, public_at timestamptz, ingested_at timestamptz not null default now(), retrieved_at timestamptz, unit text, currency text, scale numeric, share_basis text, accounting_basis text, dimensions jsonb, hash text not null unique, reason text, check (state <> 'OK' or value is not null));
alter table public.financial_facts enable row level security;
create table public.insider_transactions (id bigint generated always as identity primary key, symbol text not null, cik text, accession text not null, line_no integer not null, insider_name text, role text, code text, shares numeric, price numeric, transaction_date date, public_at timestamptz, hash text not null unique);
alter table public.insider_transactions enable row level security;
create table public.etf_holdings (id bigint generated always as identity primary key, etf_symbol text not null, as_of date not null, holding_symbol text, name text not null, weight numeric, accession text, public_at timestamptz, unique (etf_symbol, as_of, name));
alter table public.etf_holdings enable row level security;
create table public.transcript_turns (id bigint generated always as identity primary key, symbol text not null, event_date date not null, turn_index integer not null, speaker text, role text, section text, body text not null, source text not null, hash text not null unique, unique (symbol, event_date, turn_index, source));
alter table public.transcript_turns enable row level security;
create table public.theses (id bigint generated always as identity primary key, symbol text not null, version integer not null, payload jsonb not null, created_at timestamptz not null default now(), unique (symbol, version));
alter table public.theses enable row level security;
create table public.price_history (symbol text not null, date date not null, open numeric, high numeric, low numeric, close numeric not null check (close > 0), volume numeric, adjustment text not null, source text not null, retrieved_at timestamptz not null default now(), primary key (symbol, date, source));
alter table public.price_history enable row level security;
create table public.portfolio_transactions (id bigint generated always as identity primary key, symbol text not null, type text not null check (type in ('BUY','SELL','DIVIDEND','SPLIT','FEE')), trade_date date not null, quantity numeric, price numeric, amount numeric, fees numeric, currency text not null, fx_rate numeric, note text, created_at timestamptz not null default now());
alter table public.portfolio_transactions enable row level security;
create table public.predictions (id bigint generated always as identity primary key, symbol text not null, as_of timestamptz not null, model_version text not null, params_version text not null, payload jsonb not null, created_at timestamptz not null default now(), unique (symbol, as_of, model_version));
alter table public.predictions enable row level security;
create table public.prediction_outcomes (id bigint generated always as identity primary key, prediction_id bigint not null references public.predictions(id), horizon_days integer not null, evaluated_at timestamptz not null default now(), outcome jsonb not null, unique (prediction_id, horizon_days));
alter table public.prediction_outcomes enable row level security;
create table public.analytics_snapshots (id bigint generated always as identity primary key, kind text not null, symbol text, as_of timestamptz not null, payload jsonb not null, unique nulls not distinct (kind, symbol, as_of));
alter table public.analytics_snapshots enable row level security;
create table public.data_quarantine (id bigint generated always as identity primary key, table_name text not null, record_ref text not null, reason text not null, raised_by text not null, created_at timestamptz not null default now(), released_at timestamptz);
alter table public.data_quarantine enable row level security;
create table public.findings (id bigint generated always as identity primary key, check_id text not null, severity text not null check (severity in ('INFO','WARN','CRITICAL')), symbol text, detail jsonb not null, created_at timestamptz not null default now());
alter table public.findings enable row level security;
create table public.system_flags (id bigint generated always as identity primary key, flag text not null, value jsonb not null, set_by text not null, created_at timestamptz not null default now());
alter table public.system_flags enable row level security;
create table public.alerts_sent (id bigint generated always as identity primary key, dedupe_key text not null unique, channel text not null, payload jsonb, sent_at timestamptz not null default now());
alter table public.alerts_sent enable row level security;
create table public.job_runs (id bigint generated always as identity primary key, job text not null, started_at timestamptz not null default now(), finished_at timestamptz, status text not null default 'RUNNING' check (status in ('RUNNING','COMPLETE','INCOMPLETE','FAILED')), detail jsonb);
alter table public.job_runs enable row level security;
create table public.provider_usage (provider text not null, window_start timestamptz not null, calls integer not null check (calls >= 0), primary key (provider, window_start));
alter table public.provider_usage enable row level security;
create table public.shock_events (id bigint generated always as identity primary key, symbol text not null, type text not null check (type in ('MARKET','STOCK')), shock_date date not null, start_date date not null, catalyst text not null, triggers jsonb not null, params_version text not null, created_at timestamptz not null default now(), unique (symbol, type, shock_date));
alter table public.shock_events enable row level security;
create table public.formula_fingerprints (formula_id text not null, version integer not null, output_hash text not null, recorded_at timestamptz not null default now(), primary key (formula_id, version));
alter table public.formula_fingerprints enable row level security;
create index on public.financial_facts (symbol, concept, period_end desc);
create index on public.insider_transactions (symbol, transaction_date desc);
create index on public.data_quarantine (table_name, record_ref) where released_at is null;
-- existing tables that had row-level security off. The service key bypasses it, so server jobs are unaffected.
alter table public.daily_metrics enable row level security;
alter table public.regime_flags enable row level security;
alter table public.intraday_news_log enable row level security;
alter table public.fundamentals enable row level security;
alter table public.human_overrides enable row level security;
alter view public.latest_regime set (security_invoker = on);

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'ombudsman_read') then create role ombudsman_read nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'ombudsman_write') then create role ombudsman_write nologin; end if;
end $$;
grant usage on schema public to ombudsman_read, ombudsman_write;
grant select on all tables in schema public to ombudsman_read;
grant insert on public.data_quarantine, public.findings, public.system_flags to ombudsman_write;
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('create policy ombudsman_select on public.%I for select to ombudsman_read using (true)', t);
  end loop;
  foreach t in array array['data_quarantine','findings','system_flags'] loop
    execute format('create policy ombudsman_insert on public.%I for insert to ombudsman_write with check (true)', t);
  end loop;
end $$;
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;

-- Atomic quota counter: true = the calls are reserved, false = over the cap and nothing changed.
create function public.reserve_calls(p_provider text, p_window_start timestamptz, p_n integer, p_cap integer)
returns boolean language plpgsql set search_path = public as $$
begin
  if p_n is null or p_cap is null or p_n < 1 then return false; end if;
  insert into provider_usage as u (provider, window_start, calls)
  select p_provider, p_window_start, p_n where p_n <= p_cap
  on conflict (provider, window_start) do update set calls = u.calls + p_n where u.calls + p_n <= p_cap;
  return found;
end $$;
revoke all on function public.reserve_calls(text, timestamptz, integer, integer) from public, anon, authenticated;
grant execute on function public.reserve_calls(text, timestamptz, integer, integer) to service_role;
