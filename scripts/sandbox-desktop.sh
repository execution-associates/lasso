#!/usr/bin/env bash
# What the desktop app's checks need in the checkout's sandbox: Rust (mise)
# and the WebKitGTK and tray libraries Tauri builds against on Linux. The
# Mac build runs on a Mac (desktop/scripts/publish-mac.sh); Windows and
# Linux release builds run in GitHub Actions. Run by `mise run install`.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/isb.sh exec dev -- bash -lc '
  set -e
  mise use -g rust@latest >/dev/null
  rustup component add clippy rustfmt >/dev/null 2>&1 || true
  dpkg -s libwebkit2gtk-4.1-dev libayatana-appindicator3-dev >/dev/null 2>&1 || {
    sudo -n apt-get update -qq >/dev/null
    sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential pkg-config \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev >/dev/null
  }'
