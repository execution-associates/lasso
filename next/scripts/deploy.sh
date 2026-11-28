#!/usr/bin/env bash
# Build lasso in the sandbox and put it in place on this host, then restart
# lasso-next.service. The host runs only the compiled binary and the built UI.
set -euo pipefail
cd "$(dirname "$0")/.."

dest="${LASSO_NEXT_DIR:-$HOME/.local/share/lasso-next}"

isb up -d >/dev/null
isb exec dev -- bash -lc '
  set -e
  bun install --frozen-lockfile >/dev/null
  (cd packages/server && bunx tsc -p .)
  (cd packages/ui && bunx tsc -p . && bunx vite build >/dev/null)
  bun test packages/server >/dev/null
  (cd packages/ui && bun run test >/dev/null)
  mkdir -p dist
  bun build --compile --minify packages/server/src/main.ts --outfile dist/lasso >/dev/null
'

mkdir -p "$dest/ui"
install -m 755 dist/lasso "$dest/lasso.new"
mv "$dest/lasso.new" "$dest/lasso"
rsync -a --delete packages/ui/dist/ "$dest/ui/"
sudo systemctl restart lasso-next
sleep 1
systemctl is-active lasso-next
