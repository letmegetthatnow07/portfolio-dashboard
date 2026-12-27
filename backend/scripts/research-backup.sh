#!/usr/bin/env bash
# Weekly backup of the research database with a restore test. Fails loudly if it cannot be done.
# PG_RUN and RESTORE_URL can be set to use local tools instead of Docker.
set -euo pipefail
: "${NEON_DATABASE_URL:?NEON_DATABASE_URL is missing: the research database is NOT backed up}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is missing: the research database is NOT backed up}"
if [ "$(date -u +%u)" != "7" ] && [ "${GITHUB_EVENT_NAME:-}" != "workflow_dispatch" ]; then echo "Backup runs on Sundays"; exit 0; fi

# accept the pasted psql form; a dump needs the direct address, not the pooled one
URL=$(printf '%s' "$NEON_DATABASE_URL" | grep -oE "postgres(ql)?://[^ '\"]+" | head -1 || true)
[ -n "$URL" ] || { echo "NEON_DATABASE_URL is not a connection string"; exit 1; }
URL=${URL/-pooler./.}

PG_RUN=${PG_RUN-"docker run --rm -i --network host postgres:18"}
if [ -z "${RESTORE_URL:-}" ]; then
  docker run -d --name restore-test -e POSTGRES_PASSWORD=restore -p 5433:5432 postgres:18 >/dev/null
  RESTORE_URL=postgresql://postgres:restore@localhost:5433/postgres
  for _ in $(seq 60); do docker exec restore-test pg_isready -h localhost -U postgres >/dev/null 2>&1 && break; sleep 2; done
fi

TABLES=$(node -p "require('./backend/lib/research/config.json').tables.join(' ')")
count() { $PG_RUN psql "$1" -Atc "select count(*) from public.$2"; }
declare -A BEFORE
for t in $TABLES; do BEFORE[$t]=$(count "$URL" "$t"); done

PLAIN=$(mktemp); trap 'rm -f "$PLAIN"' EXIT
$PG_RUN pg_dump --format=custom --schema=public --no-owner --no-acl "$URL" > "$PLAIN"
$PG_RUN psql "$RESTORE_URL" -qc 'drop schema if exists public cascade'
$PG_RUN pg_restore --no-owner --no-acl --exit-on-error -d "$RESTORE_URL" < "$PLAIN"
for t in $TABLES; do
  got=$(count "$RESTORE_URL" "$t")
  echo "$t: ${BEFORE[$t]} rows, $got restored"
  [ "$got" -ge "${BEFORE[$t]}" ] || { echo "RESTORE TEST FAILED for $t"; exit 1; }
done

gpg --batch --symmetric --cipher-algo AES256 --passphrase "$BACKUP_PASSPHRASE" -o "research-$(date -u +%F).dump.gpg" "$PLAIN"
echo "made=true" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "Research backup made and restore-tested"
