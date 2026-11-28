#!/usr/bin/env bash
# Screenshots of the deployed lasso (lasso.knowsuchagency.ai), so an agent can
# see what it shipped: the sandbox's headless Chrome, signed in through Access
# with the verify service token (scripts/verify-token.sh), which reaches the
# sandbox only as environment of this one command.
#
#   scripts/live-shots.sh [--scheme light] [--sizes 1440x900] name:/path …   → packages/ui/shots/live/
set -euo pipefail
cd "$(dirname "$0")/.."
export CF_ACCESS_CLIENT_ID=op://titan/lasso-next-verify-token/CLIENT_ID
export CF_ACCESS_CLIENT_SECRET=op://titan/lasso-next-verify-token/CLIENT_SECRET
isb up -d >/dev/null
op run -- isb exec -e CF_ACCESS_CLIENT_ID -e CF_ACCESS_CLIENT_SECRET -w /home/dev/next/packages/ui dev -- \
  bun scripts/shots.ts --base "${LASSO_LIVE_URL:-https://lasso.knowsuchagency.ai}" --out shots/live "${@:-now:/now}"
