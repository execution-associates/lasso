#!/usr/bin/env bash
# Prints work-surface measurements at the three review sizes.
set -euo pipefail
cd "$(dirname "$0")/.."
chrome=$(ls -d ~/browsers/chrome-headless-shell/*/chrome-headless-shell-linux64/chrome-headless-shell | head -1)
bun scripts/measure.ts
for size in 1440,900 1000,800 400,860; do
  "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --window-size=$size --virtual-time-budget=10000 \
    --dump-dom "file://$PWD/build/measure.html" 2>/dev/null | sed -n 's/.*<pre id="measure">\(.*\)<\/pre>.*/\1/p'
done
