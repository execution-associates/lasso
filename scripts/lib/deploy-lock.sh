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
  # A hotfix reserves the next turn. Normal waiters that win the kernel
  # queue first must drop the install lock before waiting on the reservation.
  local gate
  exec {gate}>>"$file.priority"
  if [[ ${1:-} == hotfix ]]; then
    flock "$gate"
    flock 8
  else
    if ! flock -n 8; then
      echo "deploy: another deploy is running ($(tail -1 "$file")); waiting for it" >&2
      flock 8
    fi
    while ! flock -sn "$gate"; do
      flock -u 8
      flock -s "$gate"
      flock -u "$gate"
      flock 8
    done
  fi
  exec {gate}>&-
  printf '%s pid %s from %s\n' "$(date -Is)" "$$" "$(pwd -P)" >"$file"
  export LASSO_DEPLOY_LOCKED=$$
}
