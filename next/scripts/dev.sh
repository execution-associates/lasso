#!/usr/bin/env bash
# `mise run dev`: the UI with hot reload, on this machine's tailnet name over
# HTTPS, talking to a running lasso (by default the one installed here, on its
# local listener 127.0.0.1:8390; LASSO_DEV_BACKEND=<port> picks another).
# Server changes still need a deploy (scripts/deploy.sh); the UI reloads as
# its files change.
#
# Vite runs in a sandbox of its own (isb.dev-web.yaml), as that sandbox's
# `command:` under a FOREGROUND `isb up`, so the sandbox lives exactly as long
# as this run: isb stops it when Vite exits, on a signal, or when whoever
# started it goes away (it watches its ancestors), an agent's background task
# included. Inside, Vite is on 5173; on this machine isb publishes it on the
# first free loopback port from 5173, and `tailscale serve` puts HTTPS on the
# same port number on the tailnet addresses only (a secure context, as
# production has). serve runs in the foreground as this script's child, so
# tailscaled drops its listener when it goes, SIGKILL included.
#
# One run per worktree: an flock held for the run's whole life refuses a
# second, and the kernel drops it even when the run is killed outright. A run
# killed that way leaves its devices on the stopped sandbox; the next run
# removes them before it starts.
set -euo pipefail
cd "$(dirname "$0")/.."

command -v flock >/dev/null || { echo "dev: flock (util-linux) is required" >&2; exit 1; }
command -v tailscale >/dev/null || { echo "dev: tailscale is required" >&2; exit 1; }

base=$(sed -n 's/^ *container_name: *//p' isb.yaml | head -1)
[ -n "$base" ] || { echo "dev: no container_name in isb.yaml" >&2; exit 1; }
export LASSO_DEV_CONTAINER="$base-web"
export LASSO_DEV_BACKEND="${LASSO_DEV_BACKEND:-8390}"
files=(-f isb.dev-web.yaml)

dns=$(tailscale status --self --json 2>/dev/null | jq -r '.Self.DNSName // empty')
dns=${dns%.}
[ -n "$dns" ] || { echo "dev: no tailnet name: is tailscale up? (tailscale status)" >&2; exit 1; }

lockdir="${XDG_RUNTIME_DIR:-/tmp}/lasso-dev-$(id -u)"
mkdir -p -m 700 "$lockdir"
exec 9>"$lockdir/$LASSO_DEV_CONTAINER.lock"
if ! flock -n 9; then
  echo "dev: a dev server is already running for this worktree ($LASSO_DEV_CONTAINER)" >&2
  exit 1
fi

serve=""
cleanup() {
  [ -z "$serve" ] || kill "$serve" 2>/dev/null || true
  isb -q port rm "$LASSO_DEV_CONTAINER" backend vite >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

# What a run killed outright left behind; nothing else holds the lock.
isb -q port rm "$LASSO_DEV_CONTAINER" backend vite >/dev/null 2>&1 || true
isb "${files[@]}" up -d
isb "${files[@]}" exec web -- bash -lc 'cd /home/dev/next && bun install' >/dev/null

listen=$(isb -q port get "$LASSO_DEV_CONTAINER" vite 2>/dev/null || true)
port=${listen##*:}
[ -n "$port" ] || { echo "dev: could not publish Vite on a loopback port from 5173" >&2; exit 1; }

log=$(mktemp)
tailscale serve --https="$port" "http://127.0.0.1:$port" >"$log" 2>&1 &
serve=$!
for _ in $(seq 1 50); do
  tailscale serve status --json 2>/dev/null |
    jq -e --arg p "$port" '.TCP[$p].HTTPS // false' >/dev/null && break
  kill -0 "$serve" 2>/dev/null || {
    echo "dev: tailscale serve --https=$port failed:" >&2
    cat "$log" >&2
    rm -f "$log"
    exit 1
  }
  sleep 0.1
done
rm -f "$log"

echo "dev: https://$dns:$port/  (Vite in $LASSO_DEV_CONTAINER, lasso on 127.0.0.1:$LASSO_DEV_BACKEND)"

# Not exec: the trap removes the devices once isb has stopped the sandbox.
isb "${files[@]}" up --no-log-prefix
