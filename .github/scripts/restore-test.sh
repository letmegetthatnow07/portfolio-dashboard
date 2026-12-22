#!/usr/bin/env bash
# Usage: restore-test.sh ARCHIVE   (needs BACKUP_PASSPHRASE and RESTORE_DB_URL, a THROWAWAY database)
set -euo pipefail
: "${BACKUP_PASSPHRASE:?}" "${RESTORE_DB_URL:?}"
case "$RESTORE_DB_URL" in *@localhost*|*@127.0.0.1*) ;; *) echo "Refusing: restore target must be local"; exit 1;; esac
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$1" 3<<< "$BACKUP_PASSPHRASE" | tar -C "$work" -xzf -
# stand-ins for what Supabase provides outside the public schema
psql "$RESTORE_DB_URL" -q -v ON_ERROR_STOP=1 <<'SQL'
do $$ declare r text; begin foreach r in array array['anon','authenticated','service_role','ombudsman_read','ombudsman_write'] loop
  if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I', r); end if; end loop; end $$;
create schema if not exists extensions;
create extension if not exists "uuid-ossp" schema extensions;
create extension if not exists pgcrypto schema extensions;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql as 'select null::uuid';
create or replace function auth.role() returns text language sql as 'select null::text';
drop schema if exists public cascade;
create schema public;
SQL
sed '/^CREATE SCHEMA public;$/d' "$work/db.sql" | psql "$RESTORE_DB_URL" -q -v ON_ERROR_STOP=1 >/dev/null
n=0
while read -r line; do
  t="${line% *}"; want="${line##* }"
  got=$(psql "$RESTORE_DB_URL" -Atc "select count(*) from public.$t" < /dev/null)
  [ "$got" = "$want" ] || { echo "Row count differs for $t: source $want, restored $got"; exit 1; }
  n=$((n+1))
done < "$work/counts.txt"
[ "$n" -gt 0 ] || { echo "No tables in backup"; exit 1; }
echo "Restore test passed: $n tables, row counts match"
