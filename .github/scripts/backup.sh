#!/usr/bin/env bash
# Usage: backup.sh OUT_DIR   (needs SUPABASE_DB_URL and BACKUP_PASSPHRASE). Writes one encrypted archive.
set -euo pipefail
: "${SUPABASE_DB_URL:?}" "${BACKUP_PASSPHRASE:?}"
out="$1"; mkdir -p "$out"; work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
# The dump and the row counts read ONE frozen snapshot, so writes made while the backup runs cannot make them disagree.
export WORK="$work"
psql "$SUPABASE_DB_URL" -X -q -At -F' ' -v ON_ERROR_STOP=1 -v outfile="$work/counts.txt" <<'SQL'
begin isolation level repeatable read, read only;
select pg_export_snapshot() as snap \gset
\setenv SNAP :snap
\! pg_dump "$SUPABASE_DB_URL" --snapshot="$SNAP" --schema=public --no-owner --no-privileges > "$WORK/db.sql" && touch "$WORK/dump.ok"
\o :outfile
select format('select %L, count(*) from public.%I', format('%I', tablename), tablename)
  from pg_tables where schemaname = 'public' order by tablename \gexec
\o
commit;
SQL
[ -f "$work/dump.ok" ] || { echo "pg_dump failed"; exit 1; }
rm "$work/dump.ok"
[ -f "${REDIS_EXPORT:-}" ] && cp "$REDIS_EXPORT" "$work/redis.json"
tar -C "$work" -czf - . | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 \
  -o "$out/backup-$(date -u +%F).tar.gz.gpg" 3<<< "$BACKUP_PASSPHRASE"
echo "Backup written: $(wc -l < "$work/counts.txt") tables"
