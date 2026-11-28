#!/usr/bin/env bash
# Runs Alchemy (infra/alchemy.run.ts) inside this directory's isb sandbox.
# Nothing of Alchemy's runs on the host: the host only resolves the Cloudflare
# credentials from 1Password and hands them to the one sandboxed command as
# environment, never in argv.
#
#   scripts/alchemy.sh plan
#   scripts/alchemy.sh deploy [--yes]
#
# LASSO_CF_TOKEN_FIELD names the titan/global field of the deploy token
# (default CLOUDFLARE_API_TOKEN). Creating the runtime token needs one with
# "API Tokens Write" on the account; LASSO_INFRA_TOKEN=0 leaves that token out.
set -euo pipefail
cd "$(dirname "$0")/.."

item=op://titan/a6a2t5ez6pao5zzwmvbea4tbyu
pass=(-e ALCHEMY_STAGE=titan -e LASSO_INFRA_TOKEN -e LASSO_INFRA_READONLY -e LASSO_AWAIT_INSTALL)

isb up -d >/dev/null
isb exec dev -- bash -lc 'cd infra && bun install --frozen-lockfile >/dev/null'

export CLOUDFLARE_API_TOKEN="$item/${LASSO_CF_TOKEN_FIELD:-CLOUDFLARE_API_TOKEN}"
export CLOUDFLARE_ACCOUNT_ID="$item/CLOUDFLARE_ACCOUNT_ID_KNOWSUCHAGENCY"
exec op run -- isb exec "${pass[@]}" -e CLOUDFLARE_API_TOKEN -e CLOUDFLARE_ACCOUNT_ID \
  -w /home/dev/next/infra dev -- bunx alchemy "$@"
