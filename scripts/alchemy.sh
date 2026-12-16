#!/usr/bin/env bash
# Runs Alchemy (infra/alchemy.run.ts) on the host: it reaches the machine lasso
# runs on over ssh, with sudo where root is needed, so it never runs in a
# sandbox. Nor does anything a sandbox can write run here with that power: the
# checkout is mounted into its sandbox, so the stack and the unit templates are
# taken from git (`git archive HEAD`, the object store the sandbox does not
# mount), never the working tree, into ~/.local/share/lasso-infra/stack (where
# its state lives, encrypted), and its packages are installed there from
# bun.lock, frozen, with no install scripts, by a pinned bun. An edit to infra/
# deploys once it is committed.
#
#   scripts/alchemy.sh plan
#   scripts/alchemy.sh deploy [--yes]
#
# What it installs is this checkout's dist/ and mod/, built beforehand
# (scripts/deploy.sh builds and then deploys), and never a lasso older than the
# one the machine runs (LASSO_DEPLOY_ALLOW_DOWNGRADE=1 does anyway). This
# install's settings come from deploy.env; see deploy.env.example. op://
# references in it are resolved with `op run`.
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
need LASSO_DOMAIN CLOUDFLARE_ZONE_ID CLOUDFLARE_TUNNEL_ID CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN \
  ALCHEMY_STATE_PASSPHRASE LASSO_ENV_KEYS
export ALCHEMY_STAGE=${ALCHEMY_STAGE:-prod}
export LASSO_SOURCE=$PWD
BUN_VERSION=1.4.4
action=${1:-}

infra=${LASSO_INFRA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/lasso-infra}
stage=$infra/stack
export LASSO_UNITS=$stage/units

# The machine and where lasso is installed there, as the stack reads them (infra/src/settings.ts).
target=${LASSO_HOST:-127.0.0.1}
key=${LASSO_SSH_KEY:-$HOME/.ssh/alchemy_localhost}
key=${key/#\~/$HOME}
dest=${LASSO_INSTALL_DIR:-${LASSO_HOST_HOME:-$HOME}/.local/share/lasso}

# One run at a time on this host, plans too: every checkout stages into the same folder.
deploy_lock

mkdir -p "$stage"
chmod 700 "$infra"
# The state a deploy from the sandbox kept in the checkout, carried over once.
if [[ ! -d $stage/.alchemy/state && -d infra/.alchemy/state ]]; then
  mkdir -p "$stage/.alchemy"
  cp -a infra/.alchemy/state "$stage/.alchemy/"
  echo "alchemy.sh: carried infra/.alchemy/state over to $stage" >&2
fi
export_dir=$(mktemp -d "$infra/export.XXXXXX")
trap 'rm -rf "$export_dir"' EXIT
git archive HEAD infra deploy/host | tar -x -C "$export_dir"
# The stack's own files; its packages and state stay where they are.
rsync -a --delete --exclude node_modules --exclude .alchemy --exclude units "$export_dir/infra/" "$stage/"
rsync -a --delete "$export_dir/deploy/host/" "$LASSO_UNITS/"
(cd "$stage" && mise exec "bun@$BUN_VERSION" -- bun install --frozen-lockfile --ignore-scripts >/dev/null)

# Never an older lasso over a newer one, on the machine the stack deploys to.
# The version deployed is the commit's (no binary from the sandbox runs here);
# the one installed, what the machine's own lasso says. A machine that cannot
# be asked stops the deploy: it is never taken for one with nothing installed.
if [[ $action == deploy && ${LASSO_DEPLOY_ALLOW_DOWNGRADE:-} != 1 ]]; then
  version=$(git show HEAD:package.json | jq -r .version)
  installed=$(ssh -o BatchMode=yes -o IdentitiesOnly=yes -i "$key" ${LASSO_SSH_PORT:+-p "$LASSO_SSH_PORT"} \
    "${LASSO_HOST_USER:-$(id -un)}@$target" \
    "if [ -x $(printf '%q' "$dest/lasso") ]; then $(printf '%q' "$dest/lasso") --version; else echo none; fi") || {
    echo "deploy: could not ask $target which lasso it runs; nothing was deployed" >&2
    exit 1
  }
  if [[ $installed != none && $installed != "$version" &&
    $(printf '%s\n%s\n' "$installed" "$version" | sort -V | tail -1) == "$installed" ]]; then
    echo "deploy: NOT INSTALLED: lasso $installed is installed on $target, newer than $version (LASSO_DEPLOY_ALLOW_DOWNGRADE=1 installs it anyway)" >&2
    exit 0
  fi
fi

args=("$@")
if [[ $action == deploy && " ${args[*]} " != *" --yes "* && " ${args[*]} " != *" -y "* ]] &&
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
trap 'rm -f "$out"; rm -rf "$export_dir"' EXIT
set +e
"${run[@]}" 8>&- 2>&1 | tee "$out"
status=${PIPESTATUS[0]}
set -e
if grep -q "Cannot prompt for approval" "$out"; then
  echo "alchemy.sh: Alchemy stopped for approval and changed nothing; mise run deploy:yes applies the plan" >&2
  if [[ $status == 0 ]]; then status=3; fi
fi
exit "$status"
