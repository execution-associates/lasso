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
