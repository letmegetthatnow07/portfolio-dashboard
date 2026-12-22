#!/usr/bin/env bash
# Usage: backup.sh OUT_DIR   (needs SUPABASE_DB_URL and BACKUP_PASSPHRASE). Writes one encrypted archive.
set -euo pipefail
: "${SUPABASE_DB_URL:?}" "${BACKUP_PASSPHRASE:?}"
out="$1"; mkdir -p "$out"; work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
pg_dump "$SUPABASE_DB_URL" --schema=public --no-owner --no-privileges > "$work/db.sql"
: > "$work/counts.txt"
tables=$(psql "$SUPABASE_DB_URL" -Atc "select format('%I', tablename) from pg_tables where schemaname='public' order by 1")
while IFS= read -r t; do
  [ -z "$t" ] && continue
  echo "$t $(psql "$SUPABASE_DB_URL" -Atc "select count(*) from public.$t")" >> "$work/counts.txt"
done <<< "$tables"
[ -f "${REDIS_EXPORT:-}" ] && cp "$REDIS_EXPORT" "$work/redis.json"
tar -C "$work" -czf - . | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 \
  -o "$out/backup-$(date -u +%F).tar.gz.gpg" 3<<< "$BACKUP_PASSPHRASE"
echo "Backup written: $(wc -l < "$work/counts.txt") tables"
