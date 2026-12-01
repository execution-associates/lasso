#!/usr/bin/env bash
# What the layout check and the UI's screenshot scripts need in the checkout's
# sandbox (packages/ui/scripts/layout.sh, shots.ts, console.ts): this machine's
# herdr-core (`hc`), since layout.sh runs a real lasso on a herdr-core of its
# own in there, and a headless Chrome under ~/browsers with its libraries.
# hc is one static binary; it goes in over exec's stdin, and only when the
# sandbox's copy differs. Run by `mise run install`.
set -euo pipefail
cd "$(dirname "$0")/.."
if hc=$(command -v hc); then
  hc=$(readlink -f "$hc")
  want=$(sha256sum "$hc" | cut -d' ' -f1)
  have=$(scripts/isb.sh exec dev -- bash -c 'sha256sum ~/.local/bin/herdr-core 2>/dev/null | cut -d" " -f1' || true)
  if [ "$want" != "$have" ]; then
    scripts/isb.sh exec dev -- bash -c 'mkdir -p ~/.local/bin && cat > ~/.local/bin/herdr-core.new && chmod +x ~/.local/bin/herdr-core.new && mv ~/.local/bin/herdr-core.new ~/.local/bin/herdr-core && ln -sf herdr-core ~/.local/bin/hc' <"$hc"
  fi
else
  echo "sandbox-layout: no hc on this machine; the layout check needs it" >&2
fi
scripts/isb.sh exec dev -- bash -lc '
  set -e
  ls -d ~/browsers/chrome-headless-shell/*/chrome-headless-shell-linux64 >/dev/null 2>&1 ||
    (cd ~ && bunx @puppeteer/browsers install chrome-headless-shell@stable --path ~/browsers >/dev/null)
  dpkg -s libnss3 libgbm1 libxkbcommon0 >/dev/null 2>&1 || {
    sudo -n apt-get update -qq >/dev/null
    sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libnspr4 libnss3 libatk1.0-0t64 \
      libatk-bridge2.0-0t64 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libxkbcommon0 \
      libasound2t64 libcups2t64 libpango-1.0-0 libcairo2 libdrm2 libxshmfence1 fonts-liberation >/dev/null
  }'
