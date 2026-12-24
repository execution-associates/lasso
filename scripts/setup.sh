#!/usr/bin/env bash
# `bun run setup`: readies where this checkout's installs, checks, tests and builds
# run (infra/sandbox.ts): its isb sandbox, or a claude.ai cloud session itself,
# which runs this as it starts (.claude/settings.json), before bun has the pinned
# version. `bun run setup plan` and `bun run setup destroy` act on the sandbox.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "${CLAUDE_CODE_REMOTE:-}" != true ]; then
  exec bun infra/sandbox.ts "$@"
fi
source scripts/toolchain.sh
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
bun infra/sandbox.ts "$@"

# keep the pinned node and bun, hc and cargo on PATH for the rest of the session
if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
  echo "export PATH=\"$node_dir/bin:$bun_dir/bin:\$HOME/.local/bin:\$HOME/.cargo/bin:\$PATH\"" >>"$CLAUDE_ENV_FILE"
fi
