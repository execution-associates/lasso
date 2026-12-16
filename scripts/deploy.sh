#!/usr/bin/env bash
# Build lasso in the sandbox, then deploy it with Alchemy (scripts/alchemy.sh,
# infra/alchemy.run.ts): the binaries and the mod into ~/.local/share/lasso,
# /etc/lasso.env, and the units, each restarted only when what it runs
# changed. The host runs only the compiled binary and the built UI.
#
#   scripts/deploy.sh          build, then deploy
#   scripts/deploy.sh --plan   build, then show what a deploy would change
set -euo pipefail
action=deploy
[[ ${1:-} == --plan ]] && action=plan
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
if [[ $action == plan ]]; then exec scripts/alchemy.sh plan; fi
deploy_lock
if newer_installed; then exit 0; fi
LASSO_DEPLOY_YES=1 scripts/alchemy.sh deploy
systemctl is-active lasso
