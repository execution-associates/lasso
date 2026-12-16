# Sourced by the deploy scripts. `deploy_lock` takes this host's deploy lock
# and holds it until the script exits, so two deploys never install at the
# same time: the second waits for the first. The kernel drops the lock when
# its holder dies, however it dies.
# A script run by the holder (deploy.sh running alchemy.sh) holds it already.
deploy_lock() {
  [[ -n ${LASSO_DEPLOY_LOCKED:-} ]] && return 0
  local file="${XDG_STATE_HOME:-$HOME/.local/state}/lasso-deploy.lock"
  mkdir -p "$(dirname "$file")"
  exec 8>>"$file"
  if ! flock -n 8; then
    echo "deploy: another deploy is running ($(cat "$file" 2>/dev/null | tail -1)); waiting for it" >&2
    flock 8
  fi
  printf '%s pid %s from %s\n' "$(date -Is)" "$$" "$(pwd -P)" >"$file"
  export LASSO_DEPLOY_LOCKED=$$
}
