#!/usr/bin/env bash
# Screenshots of the deployed lasso (https://$LASSO_DOMAIN), so an agent can
# see what it shipped: the sandbox's headless Chrome, signed in through Access
# with the verify service token (scripts/verify-token.sh), which reaches the
# sandbox only as environment of this one command. Settings from deploy.env.
#
#   scripts/live-shots.sh [--scheme light] [--sizes 1440x900] name:/path …   → packages/ui/shots/live/
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/deploy-env.sh
source scripts/lib/sandbox.sh
need LASSO_DOMAIN LASSO_VERIFY_CLIENT_ID LASSO_VERIFY_CLIENT_SECRET
export CF_ACCESS_CLIENT_ID=$LASSO_VERIFY_CLIENT_ID CF_ACCESS_CLIENT_SECRET=$LASSO_VERIFY_CLIENT_SECRET
isb up -d >/dev/null
$(secrets_prefix) isb exec -e CF_ACCESS_CLIENT_ID -e CF_ACCESS_CLIENT_SECRET -w /home/dev/lasso/packages/ui dev -- \
  bun scripts/shots.ts --base "${LASSO_LIVE_URL:-https://$LASSO_DOMAIN}" --out shots/live "${@:-now:/now}"
