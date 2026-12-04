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
cleanup() {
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
