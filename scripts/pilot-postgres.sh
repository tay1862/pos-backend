#!/usr/bin/env bash
# Run the pilot against a throwaway database. Does not use DATABASE_URL or any deployed host.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"
BUN_BIN="${BUN_BIN:-bun}"
PG_PORT="${SUPSON_PILOT_PG_PORT:-55432}"
if [[ ! "$PG_PORT" =~ ^[0-9]{4,5}$ ]] || (( 10#$PG_PORT < 1024 || 10#$PG_PORT > 65535 )); then
  echo "SUPSON_PILOT_PG_PORT must be a non-privileged TCP port." >&2
  exit 1
fi
PG_PORT=$((10#$PG_PORT))
if ! command -v "$BUN_BIN" >/dev/null; then
  echo "Install Bun or set BUN_BIN to its executable." >&2
  exit 1
fi
if [[ ! -d node_modules ]]; then
  echo "Run bun install --frozen-lockfile from the repository first." >&2
  exit 1
fi
TMP="$(mktemp -d)"
RUNNING=0
RESTORE_RUNNING=0
cleanup() {
  if (( RESTORE_RUNNING )); then "$PG_BIN/pg_ctl" -D "$TMP/restore-data" -m fast -w stop >/dev/null || true; fi
  if (( RUNNING )); then "$PG_BIN/pg_ctl" -D "$TMP/data" -m fast -w stop >/dev/null || true; fi
  rm -rf -- "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ -n "${SUPSON_PILOT_PG_BIN:-}" ]]; then
  PG_BIN="$SUPSON_PILOT_PG_BIN"
elif command -v initdb >/dev/null && command -v pg_ctl >/dev/null; then
  PG_BIN="$(dirname "$(command -v initdb)")"
elif [[ "$(uname -s)-$(uname -m)" == "Linux-x86_64" ]] && command -v npm >/dev/null; then
  (cd "$TMP"; npm_config_cache="${npm_config_cache:-$TMP/npm-cache}" npm pack --silent @embedded-postgres/linux-x64@16.16.0-beta.19 > package-name; tar -xzf "$(cat package-name)")
  PG_BIN="$TMP/package/native/bin"
  PG_LIB="$TMP/package/native/lib"
  for lib in libicuuc libicui18n libicudata; do
    ln -sfn "$lib.so.60.2" "$PG_LIB/$lib.so.60"
  done
  export LD_LIBRARY_PATH="$PG_LIB${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
else
  echo "Install PostgreSQL 16 and set SUPSON_PILOT_PG_BIN to the folder with initdb and pg_ctl." >&2
  exit 1
fi
if [[ ${EUID:-$(id -u)} -eq 0 ]]; then
  echo "Run this script as a non-root user (required by PostgreSQL)." >&2
  exit 1
fi

# Short-lived cluster, loopback only, no domain socket.
export LC_ALL=C
"$PG_BIN/initdb" -D "$TMP/data" -U pilot_admin --auth=trust --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$TMP/data" -l "$TMP/postgres.log" -o "-h 127.0.0.1 -p $PG_PORT -c unix_socket_directories=''" -w start >/dev/null || { cat "$TMP/postgres.log"; exit 1; }
RUNNING=1
export PILOT_ADMIN_URL="postgres://pilot_admin@127.0.0.1:$PG_PORT/postgres"
export PILOT_DATABASE_NAME="supson_pilot_${RANDOM}${RANDOM}"
MIGRATION_DATABASE_URL="postgres://pilot_admin@127.0.0.1:$PG_PORT/$PILOT_DATABASE_NAME"
SUPSON_PILOT_DATABASE_URL="postgres://pilot_runtime@127.0.0.1:$PG_PORT/$PILOT_DATABASE_NAME"
"$BUN_BIN" "$ROOT/scripts/pilot-prepare-postgres.ts"
export MIGRATION_DATABASE_URL SUPSON_PILOT_DATABASE_URL
export INTEGRATION_DATABASE_URL="$SUPSON_PILOT_DATABASE_URL"
"$BUN_BIN" run db:migrate
"$BUN_BIN" test tests/postgres.integration.test.ts tests/pilot-flow.integration.test.ts

if [[ "${SUPSON_PILOT_BACKUP_RESTORE:-0}" == "1" ]]; then
  RESTORE_PORT="${SUPSON_PILOT_RESTORE_PORT:-55433}"
  if [[ ! "$RESTORE_PORT" =~ ^[0-9]{4,5}$ ]] || (( 10#$RESTORE_PORT < 1024 || 10#$RESTORE_PORT > 65535 || 10#$RESTORE_PORT == PG_PORT )); then
    echo "SUPSON_PILOT_RESTORE_PORT must be a different non-privileged TCP port." >&2
    exit 1
  fi
  RESTORE_PORT=$((10#$RESTORE_PORT))
  if [[ -n "${SUPSON_PILOT_PG_CLIENT_BIN:-}" ]]; then
    DUMP_BIN="$SUPSON_PILOT_PG_CLIENT_BIN/pg_dump"
    RESTORE_BIN="$SUPSON_PILOT_PG_CLIENT_BIN/pg_restore"
  elif [[ -x "$PG_BIN/pg_dump" && -x "$PG_BIN/pg_restore" ]]; then
    DUMP_BIN="$PG_BIN/pg_dump"
    RESTORE_BIN="$PG_BIN/pg_restore"
  else
    DUMP_BIN="$(command -v pg_dump || true)"
    RESTORE_BIN="$(command -v pg_restore || true)"
  fi
  if [[ ! -x "$DUMP_BIN" || ! -x "$RESTORE_BIN" ]] ||
    ! "$DUMP_BIN" --version | grep -Eq '\(PostgreSQL\) 16[.]' ||
    ! "$RESTORE_BIN" --version | grep -Eq '\(PostgreSQL\) 16[.]'; then
    echo "Install PostgreSQL 16 client tools or set SUPSON_PILOT_PG_CLIENT_BIN." >&2
    exit 1
  fi

  # Recover to a fresh second cluster, not just a database beside the source.
  "$PG_BIN/initdb" -D "$TMP/restore-data" -U pilot_admin --auth=trust --encoding=UTF8 --no-locale >/dev/null
  "$PG_BIN/pg_ctl" -D "$TMP/restore-data" -l "$TMP/restore.log" -o "-h 127.0.0.1 -p $RESTORE_PORT -c unix_socket_directories=''" -w start >/dev/null || { cat "$TMP/restore.log"; exit 1; }
  RESTORE_RUNNING=1
  RESTORE_DATABASE_NAME="supson_pilot_${RANDOM}${RANDOM}"
  RESTORE_ADMIN_URL="postgres://pilot_admin@127.0.0.1:$RESTORE_PORT/$RESTORE_DATABASE_NAME"
  RESTORE_RUNTIME_URL="postgres://pilot_runtime@127.0.0.1:$RESTORE_PORT/$RESTORE_DATABASE_NAME"
  PILOT_ADMIN_URL="postgres://pilot_admin@127.0.0.1:$RESTORE_PORT/postgres" PILOT_DATABASE_NAME="$RESTORE_DATABASE_NAME" \
    "$BUN_BIN" "$ROOT/scripts/pilot-prepare-postgres.ts"
  PILOT_SOURCE_ADMIN_URL="$MIGRATION_DATABASE_URL" PILOT_TARGET_ADMIN_URL="$RESTORE_ADMIN_URL" \
    PILOT_SOURCE_RUNTIME_URL="$SUPSON_PILOT_DATABASE_URL" PILOT_TARGET_RUNTIME_URL="$RESTORE_RUNTIME_URL" \
    PILOT_DUMP_BIN="$DUMP_BIN" PILOT_RESTORE_BIN="$RESTORE_BIN" PILOT_ARCHIVE_PATH="$TMP/supson-pilot.dump" \
    "$BUN_BIN" "$ROOT/scripts/pilot-backup-restore.ts"
  INTEGRATION_DATABASE_URL="$RESTORE_RUNTIME_URL" "$BUN_BIN" test tests/postgres.integration.test.ts
fi

# Separate process: this suite reuses the seeded admin and makes other fixture
# organizations, so it runs after reconciliation of the original pilot org.
if [[ -f tests/onboarding.integration.test.ts ]]; then
  "$BUN_BIN" test tests/onboarding.integration.test.ts
fi
