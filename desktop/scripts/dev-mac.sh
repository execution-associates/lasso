#!/usr/bin/env bash
# Builds the desktop app on the Mac (a debug build, ad-hoc signed) and opens
# it there, for trying a change. Run on titan:
#
#   desktop/scripts/dev-mac.sh        (mise run desktop:dev)
#
# LASSO_MAC picks the Mac (default minime); LASSO_MAC_DIR the folder there.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
mac_lock
sync_mac
ssh "$MAC" "$MAC_ENV; set -e; cd '$REMOTE/desktop/src-tauri'
  osascript -e 'quit app \"Lasso\"' >/dev/null 2>&1 || true
  cargo tauri build --debug --bundles app --config tauri.no-updater.conf.json
  open target/debug/bundle/macos/Lasso.app"
echo "Lasso (debug) is open on $MAC"
