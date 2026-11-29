#!/usr/bin/env bash
# Run one of the lasso-sidebar Claude Code mod's bun scripts inside this
# worktree's dev container (see scripts/container.sh), the same isolation as
# src/web's.
#
#   usage: container-sidebar.sh <script> [args...]   e.g. container-sidebar.sh build
#
# The mod's UI is an Effect UI app (claude-plugin/lasso-sidebar/app) with its
# own node_modules, mounted by scripts/isb/sidebar.yaml. `build` bundles it into
# hooks/vendor/sidebar.js, which is committed so the mod installs with no build.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/container.sh
. "$HERE/container.sh"

LASSO_SIDEBAR="$(cd "$HERE/../claude-plugin/lasso-sidebar" && pwd -P)"
export LASSO_SIDEBAR
container_with sidebar.yaml
container_ensure

GUEST_SIDEBAR_APP="$GUEST_ROOT/claude-plugin/lasso-sidebar/app"
container_run_in "$GUEST_SIDEBAR_APP" \
  "test -d node_modules || if test -f bun.lock; then bun install --frozen-lockfile; else bun install; fi"
container_run_in "$GUEST_SIDEBAR_APP" "bun run $*"
