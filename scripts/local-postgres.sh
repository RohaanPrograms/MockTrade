#!/bin/sh
# Runs a private PostgreSQL cluster for local development, without Docker and without
# needing the password of any PostgreSQL server already installed on the machine.
#
#   sh scripts/local-postgres.sh start    # create (first time) and start on port 5433
#   sh scripts/local-postgres.sh stop
#   sh scripts/local-postgres.sh status
#   sh scripts/local-postgres.sh reset    # stop and delete all local data
#
# Data lives in .data/pg (gitignored). Set PG_BIN if the PostgreSQL binaries are not found.
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$ROOT/.data/pg"
SOCKET_DIR="$ROOT/.data"
PORT="${LOCAL_PG_PORT:-5433}"

find_bin() {
  if [ -n "$PG_BIN" ] && [ -x "$PG_BIN/pg_ctl" ]; then echo "$PG_BIN"; return; fi
  if command -v pg_ctl >/dev/null 2>&1; then dirname "$(command -v pg_ctl)"; return; fi
  if command -v pg_config >/dev/null 2>&1 && [ -x "$(pg_config --bindir)/pg_ctl" ]; then pg_config --bindir; return; fi
  for dir in /Library/PostgreSQL/*/bin /opt/homebrew/opt/postgresql@*/bin /usr/local/opt/postgresql@*/bin /usr/lib/postgresql/*/bin; do
    if [ -x "$dir/pg_ctl" ]; then echo "$dir"; return; fi
  done
  echo ""
}

BIN="$(find_bin)"
if [ -z "$BIN" ]; then
  echo "PostgreSQL binaries not found. Install PostgreSQL or set PG_BIN=/path/to/postgres/bin" >&2
  exit 1
fi

psql_admin() {
  "$BIN/psql" -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"
}

case "${1:-start}" in
  start)
    mkdir -p "$ROOT/.data"
    if [ ! -f "$DATA/PG_VERSION" ]; then
      echo "Creating local PostgreSQL cluster in $DATA"
      # Local socket connections are trusted (admin tasks); TCP connections need a password.
      "$BIN/initdb" -D "$DATA" -U postgres -E UTF8 --auth-local=trust --auth-host=scram-sha-256 >/dev/null
    fi
    if "$BIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
      echo "Local PostgreSQL already running on port $PORT"
    else
      "$BIN/pg_ctl" -D "$DATA" -l "$ROOT/.data/postgres.log" -w \
        -o "-p $PORT -k $SOCKET_DIR -c listen_addresses=localhost" start >/dev/null
      echo "Local PostgreSQL started on port $PORT"
    fi
    if [ "$(psql_admin -c "SELECT 1 FROM pg_roles WHERE rolname='s1_user'")" != "1" ]; then
      echo "Creating databases and logins (deploy/postgres/init.sql)"
      psql_admin -f "$ROOT/deploy/postgres/init.sql" >/dev/null
    fi
    ;;
  stop)
    "$BIN/pg_ctl" -D "$DATA" -m fast stop >/dev/null 2>&1 && echo "Local PostgreSQL stopped" || echo "Local PostgreSQL was not running"
    ;;
  status)
    "$BIN/pg_ctl" -D "$DATA" status || true
    ;;
  reset)
    "$BIN/pg_ctl" -D "$DATA" -m fast stop >/dev/null 2>&1 || true
    rm -rf "$DATA"
    echo "Local PostgreSQL data deleted"
    ;;
  *)
    echo "usage: $0 start|stop|status|reset" >&2
    exit 1
    ;;
esac
