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
#
# The release is written into the drop folder LASSO_RELEASE_DROP (default
# ~/.local/share/lasso-drop), mounted into the sandbox at
# /home/dev/releases by isb.release.yaml. It is outside this checkout so that
# removing the checkout never removes the host's releases, and it is not
# ~/.local/share/lasso itself, which the sandbox must never write: the
# installer copies a release from the drop folder into there and verifies it.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/deploy-env.sh
source scripts/lib/sandbox.sh
source scripts/lib/deploy-lock.sh
need LASSO_DOMAIN CLOUDFLARE_ZONE_ID CLOUDFLARE_TUNNEL_ID CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN
export ALCHEMY_STAGE=${ALCHEMY_STAGE:-prod}
export LASSO_RELEASE_DROP=${LASSO_RELEASE_DROP:-${XDG_DATA_HOME:-$HOME/.local/share}/lasso-drop}
here=$(pwd)
case $LASSO_RELEASE_DROP in
  /*) ;;
  *)
    echo "LASSO_RELEASE_DROP must be an absolute path" >&2
    exit 2
    ;;
esac
case ${LASSO_RELEASE_DROP%/}/ in
  "$here"/* | "${XDG_DATA_HOME:-$HOME/.local/share}/lasso/"*)
    echo "LASSO_RELEASE_DROP must be outside this checkout and outside ~/.local/share/lasso" >&2
    exit 2
    ;;
esac
mkdir -p "$LASSO_RELEASE_DROP"
# Where the sandbox sees it (isb.release.yaml).
export LASSO_RELEASE_DIR=/home/dev/releases

pass=()
for name in ALCHEMY_STAGE LASSO_INFRA_TOKEN LASSO_INFRA_READONLY LASSO_AWAIT_INSTALL \
  LASSO_DOMAIN CLOUDFLARE_ZONE_ID CLOUDFLARE_TUNNEL_ID LASSO_ACCESS_APP_ID LASSO_ADMIN_EMAILS \
  LASSO_ACCESS_APP_NAME LASSO_DNS_COMMENT LASSO_RUNTIME_TOKEN_NAME \
  CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID LASSO_RELEASE_DIR \
  LASSO_DB_ORG LASSO_DB_PROJECT LASSO_DB_NAME LASSO_DB_DATABASE LASSO_DB_USER LASSO_DB_PORT \
  LASSO_DB_MEMORY LASSO_DB_CPUS; do
  if [[ -n ${!name+x} ]]; then
    export "${name?}"
    pass+=(-e "$name")
  fi
done

# One deploy at a time on this host: the drop folder is shared.
if [[ ${1:-} == deploy ]]; then deploy_lock; fi

isb up -f isb.yaml -f isb.release.yaml -d >/dev/null
isb exec dev -- bash -lc 'cd infra && bun install --frozen-lockfile >/dev/null'

args=("$@")
if [[ ${1:-} == deploy && " ${args[*]} " != *" --yes "* && " ${args[*]} " != *" -y "* ]] &&
  [[ ${CI:-} == true || ${CI:-} == 1 || ${LASSO_DEPLOY_YES:-} == 1 ]]; then
  args+=(--yes)
fi
run=($(secrets_prefix) isb exec "${pass[@]}" -w /home/dev/lasso/infra dev -- bunx alchemy "${args[@]}")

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
