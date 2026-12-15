#!/usr/bin/env bash
# A throwaway Postgres 17 in the sandbox, for the tests that run on a Postgres
# server (LASSO_TEST_DATABASE_URL). Runs inside the sandbox, never on the host:
# installs Postgres there once (the PGDG apt repository), makes a cluster in
# ~/pgtest that trusts every local connection and listens on 127.0.0.1:5433
# only, and starts it unless it runs. Prints the URL the tests take.
set -euo pipefail

bin=/usr/lib/postgresql/17/bin
data=$HOME/pgtest
port=5433

if [ ! -x "$bin/postgres" ]; then
  sudo -n apt-get install -y -q postgresql-common >/dev/null
  sudo -n /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y >/dev/null
  sudo -n apt-get install -y -q postgresql-17 >/dev/null
fi
if [ ! -s "$data/PG_VERSION" ]; then
  "$bin/initdb" -D "$data" -U dev --auth=trust -E UTF8 >/dev/null
fi
if ! "$bin/pg_ctl" -D "$data" status >/dev/null 2>&1; then
  # Fast and unsafe on a crash (fsync off): it holds nothing but test databases.
  "$bin/pg_ctl" -D "$data" -l "$data/log" -w \
    -o "-k $data -c listen_addresses=127.0.0.1 -p $port -c max_connections=400 -c fsync=off" \
    start >/dev/null
fi
echo "postgresql://dev@127.0.0.1:$port/postgres"
