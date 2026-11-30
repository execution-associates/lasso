#!/usr/bin/env bash
# `mise run dev`: the UI with hot reload, on this machine's tailnet name over
# HTTPS, talking to a running lasso (by default the one installed here, on its
# local listener 127.0.0.1:8390; LASSO_DEV_BACKEND=<port> picks another).
# The UI reloads as its files change; server changes need a deploy
# (scripts/deploy.sh), unless:
#
# `mise run dev -- --server` (or LASSO_DEV_SERVER=1) also runs this checkout's
# server on the host, `bun --watch`, on the first free loopback port from 8291,
# and points Vite at it: a server edit restarts it in about a second. It shares
# production's lasso.db and herdr-core, so it runs with LASSO_RUNNER=0 and
# never takes the runner lease (packages/server/src/lease.ts): the bot
# supervisor, agent notifications, the trust answer and chat's loops stay
# production's alone. It gets production's settings by name only (mod dir,
# hostnames, VAPID subject), never its Access or bots listeners.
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

with_server="${LASSO_DEV_SERVER:-}"
for arg in "$@"; do
  case "$arg" in
    --server) with_server=1 ;;
    *) echo "dev: unknown argument $arg (--server runs the server with hot reload too)" >&2; exit 2 ;;
  esac
done
[ "$with_server" = 0 ] && with_server=""

base=$(sed -n 's/^ *container_name: *//p' isb.yaml | head -1)
[ -n "$base" ] || { echo "dev: no container_name in isb.yaml" >&2; exit 1; }
export LASSO_DEV_CONTAINER="$base-web"
export LASSO_DEV_BACKEND="${LASSO_DEV_BACKEND:-8390}"

# A loopback port nothing listens on and tailscale serve does not publish.
free_port() {
  local p served
  served=$(tailscale serve status --json 2>/dev/null | jq -r '.TCP // {} | keys[]' 2>/dev/null || true)
  for p in $(seq "$1" "$2"); do
    grep -qx "$p" <<<"$served" && continue
    [ -z "$(ss -ltnH "sport = :$p")" ] && { echo "$p"; return; }
  done
  return 1
}

# Production's settings a dev server should share, from its environment file,
# by name only: never its listeners (access, bots), its tokens or its port.
server_env() {
  local file="${LASSO_DEV_SERVER_ENV:-/etc/lasso.env}" text
  # A host not yet moved by deploy/host/migrate-names.sh.
  [ -e "$file" ] || [ -n "${LASSO_DEV_SERVER_ENV:-}" ] || file=/etc/lasso-next.env
  text=$(cat "$file" 2>/dev/null || sudo -n cat "$file" 2>/dev/null || true)
  grep -E '^(LASSO_MOD_DIR|LASSO_VAPID_SUBJECT|LASSO_PUBLIC_HOSTNAME|LASSO_HOSTNAMES|LASSO_ACCESS_EMAILS)=' <<<"$text" || true
}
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
server=""
cleanup() {
  [ -z "$server" ] || kill "$server" 2>/dev/null || true
  [ -z "$serve" ] || kill "$serve" 2>/dev/null || true
  isb -q port rm "$LASSO_DEV_CONTAINER" backend vite >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

if [ -n "$with_server" ]; then
  command -v bun >/dev/null || { echo "dev: --server needs bun on this machine" >&2; exit 1; }
  sport=$(free_port 8291 8389) || { echo "dev: no free loopback port in 8291-8389" >&2; exit 1; }
  envs=()
  while IFS= read -r line; do [ -n "$line" ] && envs+=("$line"); done < <(server_env)
  # bun --watch restarts it on every server edit. LASSO_RUNNER=0: production
  # keeps the bot supervisor, notifications and chat's loops (lease.ts). Its
  # parent's death ends it (pdeathsig), so a killed run leaves no server behind.
  env -u LASSO_LISTEN_ACCESS -u LASSO_LISTEN_BOTS "${envs[@]}" \
    LASSO_PORT="$sport" LASSO_RUNNER=0 \
    setpriv --pdeathsig TERM -- bun --watch packages/server/src/main.ts \
    > >(sed -u 's/^/server: /') 2>&1 &
  server=$!
  for _ in $(seq 1 100); do
    curl -fs -o /dev/null "http://127.0.0.1:$sport/api/fleet" && break
    kill -0 "$server" 2>/dev/null || { echo "dev: the server exited at start" >&2; exit 1; }
    sleep 0.3
  done
  curl -fs -o /dev/null "http://127.0.0.1:$sport/api/fleet" ||
    { echo "dev: the server did not answer on 127.0.0.1:$sport within 30 s" >&2; exit 1; }
  export LASSO_DEV_BACKEND="$sport"
fi

# What a run killed outright left behind; nothing else holds the lock.
isb -q port rm "$LASSO_DEV_CONTAINER" backend vite >/dev/null 2>&1 || true
isb "${files[@]}" up -d
isb "${files[@]}" exec web -- bash -lc 'cd /home/dev/lasso && bun install' >/dev/null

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

if [ -n "$with_server" ]; then
  echo "dev: https://$dns:$port/  (Vite in $LASSO_DEV_CONTAINER, this checkout's server with hot reload on 127.0.0.1:$LASSO_DEV_BACKEND)"
else
  echo "dev: https://$dns:$port/  (Vite in $LASSO_DEV_CONTAINER, lasso on 127.0.0.1:$LASSO_DEV_BACKEND)"
fi

# Not exec: the trap removes the devices once isb has stopped the sandbox.
isb "${files[@]}" up --no-log-prefix
