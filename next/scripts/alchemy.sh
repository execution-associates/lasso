#!/usr/bin/env bash
# Runs Alchemy (infra/alchemy.run.ts) inside this directory's isb sandbox.
# Nothing of Alchemy's runs on the host: the host only resolves the Cloudflare
# credentials from 1Password and hands them to the one sandboxed command as
# environment, never in argv.
#
#   scripts/alchemy.sh plan
#   scripts/alchemy.sh deploy [--yes]
#
# Alchemy's own exit status is this script's. A deploy that has changes asks
# for approval; where nobody can answer (no terminal) Alchemy stops, changes
# nothing and says so, and this script then fails (status 3) rather than
# reading as a deploy. --yes, CI=true or LASSO_DEPLOY_YES=1 approves the plan
# up front (`mise run deploy:yes`).
#
# This install's settings (the domain, the Cloudflare zone, tunnel, account
# and token) come from deploy.env; see deploy.env.example. Creating the
# runtime token needs a token with "API Tokens Write" on the account;
# LASSO_INFRA_TOKEN=0 leaves that token out.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/deploy-env.sh
need LASSO_DOMAIN CLOUDFLARE_ZONE_ID CLOUDFLARE_TUNNEL_ID CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN
export ALCHEMY_STAGE=${ALCHEMY_STAGE:-prod}

pass=()
for name in ALCHEMY_STAGE LASSO_INFRA_TOKEN LASSO_INFRA_READONLY LASSO_AWAIT_INSTALL \
  LASSO_DOMAIN CLOUDFLARE_ZONE_ID CLOUDFLARE_TUNNEL_ID LASSO_ACCESS_APP_ID LASSO_ADMIN_EMAILS \
  LASSO_ACCESS_APP_NAME LASSO_DNS_COMMENT LASSO_RUNTIME_TOKEN_NAME \
  CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID; do
  if [[ -n ${!name+x} ]]; then
    export "${name?}"
    pass+=(-e "$name")
  fi
done

isb up -d >/dev/null
isb exec dev -- bash -lc 'cd infra && bun install --frozen-lockfile >/dev/null'

args=("$@")
if [[ ${1:-} == deploy && " ${args[*]} " != *" --yes "* && " ${args[*]} " != *" -y "* ]] &&
  [[ ${CI:-} == true || ${CI:-} == 1 || ${LASSO_DEPLOY_YES:-} == 1 ]]; then
  args+=(--yes)
fi
run=($(secrets_prefix) isb exec "${pass[@]}" -w /home/dev/next/infra dev -- bunx alchemy "${args[@]}")

# At a terminal Alchemy can ask, and its answer is its status.
if [[ -t 0 && -t 1 ]]; then
  exec "${run[@]}"
fi

# Elsewhere its output is read for the one refusal that would otherwise pass
# for success.
out=$(mktemp)
trap 'rm -f "$out"' EXIT
set +e
"${run[@]}" 2>&1 | tee "$out"
status=${PIPESTATUS[0]}
set -e
if grep -q "Cannot prompt for approval" "$out"; then
  echo "alchemy.sh: Alchemy stopped for approval and changed nothing; mise run deploy:yes applies the plan" >&2
  if [[ $status == 0 ]]; then status=3; fi
fi
exit "$status"
