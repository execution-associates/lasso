#!/usr/bin/env bash
# Screenshots of the built prototype, in the sandbox's headless Chrome.
# Wraps the content-only file in the skeleton the artifact host adds.
set -euo pipefail
cd "$(dirname "$0")/.."
chrome=$(ls -d ~/browsers/chrome-headless-shell/*/chrome-headless-shell-linux64/chrome-headless-shell | head -1)
mkdir -p shots build
{
  printf '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
  printf '<style>body{margin:0;font:14px system-ui,sans-serif}[hidden]{display:none!important}</style></head><body>'
  cat dist/lasso-prototype.html
  printf '</body></html>'
} > build/preview.html
page="file://$PWD/build/preview.html"

shot() { # name route width height
  "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size="$3,$4" --virtual-time-budget=5000 --screenshot="shots/$1.png" "$page#$2" >/dev/null 2>&1
  echo "shots/$1.png"
}

for size in "1440 900 wide" "720 900 mid" "400 860 narrow"; do
  set -- $size
  w=$1 h=$2 tag=$3
  shot "now-$tag" /now "$w" "$h"
  shot "agent-$tag" /agent/lasso-7 "$w" "$h"
  shot "bot-threads-$tag" /bot/jessica/threads/j-invoice "$w" "$h"
  shot "bot-setup-$tag" /bot/jessica/setup "$w" "$h"
  shot "settings-$tag" /settings/models "$w" "$h"
done
shot agent-changes-wide /agent/lasso-7/changes 1440 900
shot bot-jobs-wide /bot/jessica/jobs 1440 900
shot settings-access-wide /settings/access 1440 900
shot settings-machines-wide /settings/machines 1440 900
shot agents-narrow /agents 400 860
shot bot-list-narrow /bot/jessica/threads 400 860
shot shell-wide /agent/shell-1 1440 900
shot now-1100 /now 1100 800
shot agent-question-wide /agent/lasso-7 1440 900
