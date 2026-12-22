#!/usr/bin/env bash
# Usage: apply-migrations.sh DB_URL   Applies each new file in supabase/migrations once, each in one transaction.
set -euo pipefail
db="$1"
psql "$db" -q -v ON_ERROR_STOP=1 -c "create table if not exists public.schema_migrations (version text primary key, applied_at timestamptz not null default now()); alter table public.schema_migrations enable row level security;"
shopt -s nullglob
for f in supabase/migrations/*.sql; do
  v=$(basename "$f" .sql)
  [[ "$v" =~ ^[0-9]{14}_[a-z0-9_]+$ ]] || { echo "Bad migration name: $v"; exit 1; }
  if [ "$(psql "$db" -Atc "select count(*) from public.schema_migrations where version='$v'")" = "1" ]; then echo "skip  $v"; continue; fi
  psql "$db" -q -v ON_ERROR_STOP=1 --single-transaction -f "$f" -c "insert into public.schema_migrations(version) values ('$v')"
  echo "applied $v"
done
