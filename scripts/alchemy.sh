#!/usr/bin/env bash
# Runs Alchemy (infra/alchemy.run.ts) on the host: it reaches the machine lasso
# runs on over ssh, with sudo where root is needed, so it never runs in a
# sandbox. Nor do its packages come from one: infra/ is copied to a folder only
# this user writes (~/.local/share/lasso-infra/stack, where its state lives
# too), and its packages are installed there from infra/bun.lock, frozen, with
# no install scripts, by a pinned bun. The checkout is mounted into its
# sandbox, so nothing the sandbox can write runs here.
#
#   scripts/alchemy.sh plan
#   scripts/alchemy.sh deploy [--yes]
#
# What it installs is this checkout's dist/, built beforehand (scripts/deploy.sh
# builds and then deploys). This install's settings come from deploy.env; see
# deploy.env.example. op:// references in it are resolved with `op run`.
#
# Alchemy's own exit status is this script's. A deploy that has changes asks
# for approval; where nobody can answer (no terminal) Alchemy stops, changes
# nothing and says so, and this script then fails (status 3) rather than
# reading as a deploy. --yes, CI=true or LASSO_DEPLOY_YES=1 approves the plan
# up front.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/deploy-env.sh
source scripts/lib/deploy-lock.sh
need LASSO_DOMAIN CLOUDFLARE_ZONE_ID CLOUDFLARE_TUNNEL_ID CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN
export ALCHEMY_STAGE=${ALCHEMY_STAGE:-prod}
export LASSO_SOURCE=$PWD
BUN_VERSION=1.4.4

stage=${LASSO_INFRA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/lasso-infra}/stack
mkdir -p "$stage"
chmod 700 "$(dirname "$stage")"
# The stack's own files; its packages and state stay where they are.
rsync -a --delete --exclude node_modules --exclude .alchemy infra/ "$stage/"

# One deploy at a time on this host.
if [[ ${1:-} == deploy ]]; then deploy_lock; fi

(cd "$stage" && mise exec "bun@$BUN_VERSION" -- bun install --frozen-lockfile --ignore-scripts >/dev/null)

args=("$@")
if [[ ${1:-} == deploy && " ${args[*]} " != *" --yes "* && " ${args[*]} " != *" -y "* ]] &&
  [[ ${CI:-} == true || ${CI:-} == 1 || ${LASSO_DEPLOY_YES:-} == 1 ]]; then
  args+=(--yes)
fi
run=($(secrets_prefix) mise exec "bun@$BUN_VERSION" -- bun --bun "$stage/node_modules/.bin/alchemy" "${args[@]}" --stage "$ALCHEMY_STAGE")
cd "$stage"

# Alchemy runs without the deploy lock's descriptor (8): the ssh connection it
# leaves for a later run would otherwise hold the lock after this exits. This
# script, or deploy.sh above it, holds the lock until it ends.
# At a terminal Alchemy can ask, and its answer is its status.
if [[ -t 0 && -t 1 ]]; then
  set +e
  "${run[@]}" 8>&-
  exit $?
fi

# Elsewhere its output is read for the one refusal that would otherwise pass
# for success.
out=$(mktemp)
trap 'rm -f "$out"' EXIT
set +e
"${run[@]}" 8>&- 2>&1 | tee "$out"
status=${PIPESTATUS[0]}
set -e
if grep -q "Cannot prompt for approval" "$out"; then
  echo "alchemy.sh: Alchemy stopped for approval and changed nothing; mise run deploy:yes applies the plan" >&2
  if [[ $status == 0 ]]; then status=3; fi
fi
exit "$status"
