#!/usr/bin/env bash
# A private build and screenshots, for one worker among several:
#   OUT=build-a bash scripts/preview.sh <name> "<route> <route> ..." [sizes] [schemes]
# builds into $OUT (never build/ or dist/), then shoots each route at each
# size (default "1440x900 1000x800 600x860 400x860") and scheme (0 dark, 1
# light) into $OUT/shots/<name>-<scheme>-<route>-<width>.png.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${OUT:?set OUT to a build directory of your own, e.g. build-settings}"
name=$1
routes=$2
sizes=${3:-1440x900 1000x800 600x860 400x860}
schemes=${4:-0 1}
OUT=$OUT bunx vite build >/dev/null
OUT=$OUT bun scripts/assemble.ts >/dev/null
chrome=$(ls -d ~/browsers/chrome-headless-shell/*/chrome-headless-shell-linux64/chrome-headless-shell | head -1)
{
  printf '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
  printf '<style>body{margin:0}[hidden]{display:none!important}</style></head><body>'
  cat "$OUT/lasso-prototype.html"
  printf '</body></html>'
} > "$OUT/preview.html"
rm -rf "$OUT/wallpapers" && cp -r dist/wallpapers "$OUT/wallpapers"
mkdir -p "$OUT/shots"
for c in $schemes; do
  for size in $sizes; do
    w=${size%x*}; hgt=${size#*x}
    for route in $routes; do
      slug=$(echo "$route" | tr '/' '-' | sed 's/^-//')
      "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --blink-settings=preferredColorScheme=$c \
        --window-size="$w,$hgt" --virtual-time-budget=5000 --screenshot="$OUT/shots/$name-$c-$slug-$w.png" "file://$PWD/$OUT/preview.html#$route" >/dev/null 2>&1 || true
    done
  done
done
echo "$OUT/shots"
