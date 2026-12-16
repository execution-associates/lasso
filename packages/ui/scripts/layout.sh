#!/usr/bin/env bash
# The layout check against a real lasso, all inside the isb sandbox: builds
# the UI, starts herdr-core and a lasso on a throwaway state with a few real
# terminals (an agent, its split, a shell) and a bot, runs scripts/layout.ts
# over every view at three widths, then takes it all down again.
set -euo pipefail
cd "$(dirname "$0")/.."
ui=$PWD
state=$(mktemp -d /tmp/lasso-layout.XXXXXX)
port=${LAYOUT_PORT:-8297}
bunx vite build >/dev/null
hc server start >/dev/null 2>&1 || true
socket=$(ls ~/.local/state/herdr-core/default/default.sock 2>/dev/null || echo "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/herdr-core/default.sock")
# Its own database on the sandbox's throwaway Postgres, dropped with the rest.
pg=$("$ui/../../scripts/sandbox-postgres.sh")
db=layout_$$
server=
made=()
cleanup() {
  [ -n "$server" ] && kill "$server" 2>/dev/null || true
  for t in "${made[@]}"; do hc kill "$t" >/dev/null 2>&1 || true; hc rm "$t" >/dev/null 2>&1 || true; done
  rm -rf "$state"
  psql -q "$pg" -c "drop database if exists $db with (force)" >/dev/null 2>&1 || true
}
trap cleanup EXIT
psql -q "$pg" -c "create database $db" >/dev/null
mkdir -p "$state/projects/app" "$state/bots/stub" && git -C "$state/projects/app" init -q
cd "$ui/../.."
LASSO_DATABASE_URL=${pg%/*}/$db LASSO_HC_SOCKET=$socket LASSO_PORT=$port LASSO_UI_DIR="$ui/dist" LASSO_STATE_DIR="$state/state" \
  LASSO_PROJECT_ROOTS="$state/projects" LASSO_MODELS_FILE="$state/models.json" \
  LASSO_CHECKOUTS_DIR="$state/checkouts" LASSO_LAUNCH_SHELL=0 bun run packages/server/src/main.ts >"$state/server.log" 2>&1 &
server=$!
for _ in $(seq 40); do curl -sf -o /dev/null "http://127.0.0.1:$port/api/fleet" && break; sleep 0.25; done
run() { (cd "$state/projects/app" && hc run --bg "$@" | sed -n 's/.*"address":"\([^"]*\)".*/\1/p'); }
agent=$(run bash); made+=("$agent")
hc label "$agent" lasso.kind=agent lasso.project=app >/dev/null
split=$(run bash); made+=("$split")
hc label "$split" lasso.kind=terminal lasso.project=app "lasso.parent=$agent" lasso.by=you >/dev/null
shell=$(run bash); made+=("$shell")
hc label "$shell" lasso.kind=terminal lasso.project=app >/dev/null
curl -sf -X POST -H 'content-type: application/json' "http://127.0.0.1:$port/api/bots" \
  -d "{\"name\":\"stub\",\"folder\":\"$state/bots/stub\",\"autostart\":false}" >/dev/null
sleep 1
cd "$ui"
bun scripts/layout.ts --base "http://127.0.0.1:$port" /now /agents /bots "/agent/${agent//\//~}" "/agent/${agent//\//~}/changes" \
  /bot/stub/chat /bot/stub/jobs /bot/stub/terminal /bot/stub/setup \
  /settings/appearance /settings/models /settings/machines /settings/notifications /settings/calendar /settings/server
# LAYOUT_SHOTS="now:/now agents:/agents" also screenshots those views into shots/, light and dark.
if [ -n "${LAYOUT_SHOTS:-}" ]; then
  # shellcheck disable=SC2086
  bun scripts/shots.ts --base "http://127.0.0.1:$port" --scheme dark --out shots/dark $LAYOUT_SHOTS
  # shellcheck disable=SC2086
  bun scripts/shots.ts --base "http://127.0.0.1:$port" --scheme light --out shots/light $LAYOUT_SHOTS
fi
