#!/usr/bin/env bash
# Build lasso in the sandbox, then deploy it with Alchemy (scripts/alchemy.sh,
# infra/alchemy.run.ts): the binaries and the mod into ~/.local/share/lasso,
# /etc/lasso.env, and the units, each restarted only when what it runs
# changed. The host runs only the compiled binary and the built UI.
#
#   scripts/deploy.sh          build, then deploy
#   scripts/deploy.sh --plan   build, then show what a deploy would change
#   scripts/deploy.sh --hotfix priority install after targeted checks (wrap skill)
set -euo pipefail
case "$*" in
  "") action=deploy ;;
  --plan) action=plan ;;
  --hotfix) action=hotfix ;;
  *) echo "usage: scripts/deploy.sh [--plan|--hotfix]" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/.."
source scripts/lib/sandbox.sh
source scripts/lib/deploy-lock.sh
source scripts/lib/verified.sh


skip_checks=no
if [[ $action == hotfix ]]; then
  [[ -n $(lasso_tree) ]] || { echo "deploy: hotfix requires a clean committed tree" >&2; exit 1; }
  echo "deploy: emergency hotfix, skipping full verification" >&2
  skip_checks=yes
elif lasso_verified; then
  skip_checks=yes
  echo "deploy: this tree is verified, building without running its checks again" >&2
fi

isb up -d >/dev/null
isb exec dev -- bash -lc '
  set -e
  bun install --frozen-lockfile >/dev/null
  if [ "$1" != yes ]; then
    scripts/verify-jobs.sh all
  else
    (cd packages/share && bun run build)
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
' deploy "$skip_checks"

# One install at a time on this host. The build above is this checkout's own.
if [[ $action == plan ]]; then exec scripts/alchemy.sh plan; fi
# One deploy at a time on this host, held through Alchemy's run. Alchemy
# installs nothing older than what the machine runs (NOT INSTALLED): wraps
# deploy outside the wrap lock, so an older release's deploy can come after a
# newer one's.
deploy_lock "$action"
LASSO_DEPLOY_YES=1 scripts/alchemy.sh deploy
