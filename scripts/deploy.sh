#!/usr/bin/env bash
# Build lasso in the sandbox and put it in place on this host, then restart
# lasso.service. The host runs only the compiled binary and the built UI.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/sandbox.sh
source scripts/lib/deploy-lock.sh
source scripts/lib/verified.sh

dest="${LASSO_INSTALL_DIR:-$HOME/.local/share/lasso}"

# Wraps deploy outside the wrap lock, so an older release's deploy can run
# after a newer one installed; the newer one already holds it. Checked before
# the build and again under the deploy lock. LASSO_DEPLOY_ALLOW_DOWNGRADE=1
# installs an older version on purpose.
newer_installed() {
  [ "${LASSO_DEPLOY_ALLOW_DOWNGRADE:-}" = 1 ] && return 1
  local version installed
  version=$(jq -r .version package.json)
  installed=$("$dest/lasso" --version 2>/dev/null || true)
  [ -n "$installed" ] && [ "$installed" != "$version" ] &&
    [ "$(printf '%s\n%s\n' "$installed" "$version" | sort -V | tail -1)" = "$installed" ] || return 1
  echo "deploy: NOT INSTALLED: lasso $installed is installed, newer than $version (LASSO_DEPLOY_ALLOW_DOWNGRADE=1 installs it anyway)" >&2
}
if newer_installed; then exit 0; fi

# The typechecks and the tests are skipped for a tree `mise run verify` has
# already passed, and run here for any other.
verified=no
if lasso_verified; then
  verified=yes
  echo "deploy: this tree is verified, building without running its checks again" >&2
fi

isb up -d >/dev/null
isb exec dev -- bash -lc '
  set -e
  bun install --frozen-lockfile >/dev/null
  (cd packages/share && bun run build)
  if [ "$1" != yes ]; then
    (cd packages/server && bunx tsc -p .)
    (cd packages/ui && bunx tsc -p .)
    # The tests run on a throwaway Postgres in the sandbox.
    LASSO_TEST_DATABASE_URL=$(scripts/sandbox-postgres.sh)
    export LASSO_TEST_DATABASE_URL
    bun test --timeout 20000 packages/server >/dev/null
    bun test --timeout 20000 packages/chat >/dev/null
    (cd packages/ui && bun run test >/dev/null)
  fi
  (cd packages/ui && bunx vite build >/dev/null)
  mkdir -p dist
  cp packages/server/src/ui.generated.ts dist/ui.generated.ts.dev
  bun scripts/embed-ui.ts >/dev/null
  scripts/compile-server.sh dist/lasso >/dev/null
  cp dist/ui.generated.ts.dev packages/server/src/ui.generated.ts
  (cd relay && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o ../dist/lasso-chat-relay .)
  # What `lasso llm` runs, bundled: its sum says whether the gateway changed.
  bun build packages/server/src/llm-service.ts --target bun --outfile dist/llm-service.js >/dev/null
' deploy "$verified"

# One install at a time on this host. The build above is this checkout's own.
deploy_lock
if newer_installed; then exit 0; fi

# A host still under the names lasso 9.0 to 9.2 installed (lasso-next.service,
# ~/.lasso/next) is moved to today's first; it puts everything back if that fails.
if ! deploy/host/migrate-names.sh --check >/dev/null; then
  sudo deploy/host/migrate-names.sh --user "$(id -un)"
fi

mkdir -p "$dest"
install -m 755 dist/lasso "$dest/lasso.new"
mv "$dest/lasso.new" "$dest/lasso"
# On the PATH, as install.sh links it.
mkdir -p "$HOME/.local/bin"
ln -sf "$dest/lasso" "$HOME/.local/bin/lasso"
# The relay a bot's .mcp.json runs; lasso finds it beside its binary.
install -m 755 dist/lasso-chat-relay "$dest/lasso-chat-relay.new"
mv "$dest/lasso-chat-relay.new" "$dest/lasso-chat-relay"
# The command an agent's Monitor waits on its ask with (agent-asks.ts), on agents' PATH.
install -m 755 scripts/lasso-ask-wait "$dest/lasso-ask-wait"
ln -sf "$dest/lasso-ask-wait" "$HOME/.local/bin/lasso-ask-wait"
# The command an agent or bot on any harness asks the person with.
install -m 755 scripts/lasso-ask "$dest/lasso-ask"
ln -sf "$dest/lasso-ask" "$HOME/.local/bin/lasso-ask"
# LASSO_MOD_DIR names the bundled mod for Claude Code agents and bots.
# An enabled lasso plugin takes precedence at launch.
rsync -a --delete --exclude .claude-plugin/types mod/ "$dest/mod/"
sudo systemctl restart lasso
# The tap carries every running agent's traffic: restarted only when its own
# code changed, never for the rest of lasso.
tap_sum=$(cat packages/server/src/tap.ts packages/server/src/tap-proxy.ts | sha256sum | cut -d" " -f1)
if systemctl cat lasso-tap.service >/dev/null 2>&1 &&
  [ "$(cat "$dest/tap.sum" 2>/dev/null)" != "$tap_sum" ]; then
  sudo systemctl restart lasso-tap
  echo "$tap_sum" >"$dest/tap.sum"
fi
# The model gateway carries every gateway session's and routed subagent's
# replies (llm-service.ts): restarted only when its own code changed, which the
# sum of its bundle (everything it imports, and no version) tells, or its
# environment did (/etc/lasso.env: an env: key, the database). Only the sum
# of the environment is taken, never its contents.
if systemctl cat lasso-llm.service >/dev/null 2>&1; then
  # An environment this user cannot read is never known unchanged: restart.
  if env_text=$(cat /etc/lasso.env 2>/dev/null || sudo -n cat /etc/lasso.env 2>/dev/null); then
    llm_sum=$(printf '%s\n%s' "$(sha256sum dist/llm-service.js)" "$env_text" | sha256sum | cut -d" " -f1)
  else
    llm_sum=unknown-$(date +%s)
  fi
  unset env_text
  if [ "$(cat "$dest/llm.sum" 2>/dev/null)" != "$llm_sum" ]; then
    sudo systemctl restart lasso-llm
    echo "$llm_sum" >"$dest/llm.sum"
  fi
fi
sleep 1
systemctl is-active lasso
