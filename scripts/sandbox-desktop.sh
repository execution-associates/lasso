#!/usr/bin/env bash
# What the desktop app's checks need in the checkout's sandbox: Rust (mise)
# and the WebKitGTK and tray libraries Tauri builds against on Linux. The
# Mac build runs on a Mac (desktop/scripts/publish-mac.sh); Windows and
# Linux release builds run in GitHub Actions. Run by `mise run install`.
#
# cargo compiles through sccache, whose store (isb.yaml's lasso-sccache volume)
# every checkout's sandbox shares, capped at 20G. Incremental builds are off:
# sccache cannot cache an incremental crate, and incremental state is a large
# share of each checkout's target/.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/isb.sh exec dev -- bash -lc '
  set -e
  mise use -g rust@latest >/dev/null
  rustup component add clippy rustfmt >/dev/null 2>&1 || true
  mise use -g sccache@latest >/dev/null
  mkdir -p ~/.cargo
  printf "[build]\nrustc-wrapper = \"sccache\"\nincremental = false\n" >~/.cargo/config.toml
  dpkg -s libwebkit2gtk-4.1-dev libayatana-appindicator3-dev >/dev/null 2>&1 || {
    sudo -n apt-get update -qq >/dev/null
    sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential pkg-config \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev >/dev/null
  }'
