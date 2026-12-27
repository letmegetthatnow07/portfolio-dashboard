-- Stock memory, cleanup queue and a size reading. Adds only; no existing row is changed.
create table if not exists public.stock_registry (
  id bigint generated always as identity primary key,          -- permanent security id
  symbol text not null unique, cik text, company_name text, past_symbols text[],
  status text not null default 'ACTIVE' check (status in ('ACTIVE','REMOVED')),
  ever_held boolean not null default false,
  first_seen_at timestamptz not null default now(), last_added_at timestamptz, last_removed_at timestamptz,
  removal_reason text, times_added integer not null default 0
);
create table if not exists public.cleanup_jobs (
  id bigint generated always as identity primary key,
  symbol text not null, queued_at timestamptz not null default now(), due_at timestamptz not null,
  status text not null default 'PENDING' check (status in ('PENDING','DONE','CANCELLED','PROTECTED','FAILED')),
  detail jsonb, finished_at timestamptz,
  unique (symbol, due_at)
);
alter table public.stock_registry enable row level security;
alter table public.cleanup_jobs enable row level security;
grant all on public.stock_registry, public.cleanup_jobs to service_role;
grant select on public.stock_registry, public.cleanup_jobs to ombudsman_read;
drop policy if exists ombudsman_select on public.stock_registry;
drop policy if exists ombudsman_select on public.cleanup_jobs;
create policy ombudsman_select on public.stock_registry for select to ombudsman_read using (true);
create policy ombudsman_select on public.cleanup_jobs for select to ombudsman_read using (true);

create or replace function public.database_bytes() returns bigint language sql stable
  as $$ select pg_database_size(current_database()) $$;
revoke all on function public.database_bytes() from public, anon, authenticated;
grant execute on function public.database_bytes() to service_role;
