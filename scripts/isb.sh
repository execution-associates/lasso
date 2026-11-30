#!/usr/bin/env bash
# isb for this checkout's own sandbox: sets its name (scripts/lib/sandbox.sh),
# which isb.yaml takes from the environment, then runs isb with the arguments
# given.
#
#   scripts/isb.sh ps
#   scripts/isb.sh exec dev -- bun test packages/server
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/sandbox.sh
exec isb "$@"
