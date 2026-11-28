#!/usr/bin/env bash
# Prints the legibility pass (scripts/legibility.ts) in both schemes:
# dark is Execution Associates, light Orange County AI.
set -euo pipefail
cd "$(dirname "$0")/.."
chrome=$(ls -d ~/browsers/chrome-headless-shell/*/chrome-headless-shell-linux64/chrome-headless-shell | head -1)
bun scripts/legibility.ts
rm -rf build/wallpapers && cp -r dist/wallpapers build/wallpapers
for scheme in 0 1; do
  "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --window-size=${SIZE:-1440,900} \
    --allow-file-access-from-files --blink-settings=preferredColorScheme=$scheme --virtual-time-budget=3000000 \
    --dump-dom "file://$PWD/build/legibility.html" 2>/dev/null | sed -n '/<pre id="legibility">/,/<\/pre>/p' | sed 's/<[^>]*>//g; s/&quot;/"/g; s/&amp;lt;/</g; s/&gt;/>/g'
done
