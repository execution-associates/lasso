# Shared by the Mac scripts run from titan: which Mac, which folder there,
# and how to copy the app's sources to it. tauri.conf.json reads the version
# from ../../package.json, so the folder there mirrors the repository's shape.
MAC="${LASSO_MAC:-minime}"
# On the external drive: minime's own disk is small (cargo targets are big).
REMOTE="${LASSO_MAC_DIR:-/Volumes/External/minime/src/lasso-tauri}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO="execution-associates/lasso"

# The PATH a non-login ssh shell on the Mac lacks: rustup's cargo, Homebrew's
# gh and fnox, mise's shims.
MAC_ENV='export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$HOME/.local/share/mise/shims:$PATH"'

sync_mac() {
  ssh "$MAC" "mkdir -p '$REMOTE'"
  rsync -a --delete --exclude /desktop/src-tauri/target/ --exclude /desktop/src-tauri/gen/ \
    --include /package.json --include '/desktop/***' --exclude '*' \
    "$ROOT/" "$MAC:$REMOTE/"
}

# One Mac build at a time: every run shares $REMOTE, and a second run's
# rsync --delete and cleanup remove the first one's DMG mid-notarization.
# Waits up to an hour for the holder; a lock older than 90 minutes is a run
# that died. The lock goes away at mac_unlock or when the calling script exits.
mac_lock() {
  local lock="$REMOTE.lock" rc
  # The folder the lock lives in: missing means the external drive is not
  # mounted, which waiting does not fix.
  ssh "$MAC" "test -d '$(dirname "$REMOTE")'" ||
    { echo "$MAC: $(dirname "$REMOTE") is missing (or $MAC is unreachable)" >&2; exit 1; }
  for _ in $(seq 1 120); do
    rc=0
    ssh "$MAC" "mkdir '$lock' 2>/dev/null" || rc=$?
    if [ "$rc" = 0 ]; then
      # Set before anything else can fail, so the lock never outlives this run.
      # shellcheck disable=SC2064
      trap "ssh '$MAC' \"rm -rf '$lock'\"" EXIT
      ssh "$MAC" "echo 'host=$(hostname) pid=$$ started='\$(date +%s) >'$lock/owner'" || true
      return 0
    fi
    [ "$rc" = 255 ] && { echo "cannot reach $MAC" >&2; exit 1; }
    # The holder may let go between the mkdir and here: none of this may fail.
    ssh "$MAC" "find '$lock' -maxdepth 0 -mmin +90 -exec rm -rf {} + 2>/dev/null; true" || true
    echo "another Mac build holds $MAC:$lock ($(ssh "$MAC" "cat '$lock/owner' 2>/dev/null" || true)): waiting" >&2
    sleep 30
  done
  echo "the Mac build lock was held for an hour: giving up" >&2
  exit 1
}

# Lets go of the Mac once its files are back here, so waiting on GitHub
# afterwards does not hold up the next Mac build.
mac_unlock() {
  # When minime does not answer, the EXIT trap tries again.
  ssh "$MAC" "rm -rf '$REMOTE.lock'" && trap - EXIT || true
}
