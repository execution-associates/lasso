#!/usr/bin/env bash
# Screenshots of the built prototype, in the sandbox's headless Chrome, at
# the three review sizes. Wraps the content-only file in the skeleton the
# artifact host adds.
set -euo pipefail
cd "$(dirname "$0")/.."
chrome=$(ls -d ~/browsers/chrome-headless-shell/*/chrome-headless-shell-linux64/chrome-headless-shell | head -1)
rm -rf shots && mkdir -p shots build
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
}

views="now:/now agent:/agent/lasso-7 agent-changes:/agent/lasso-7/changes shell:/agent/shell-1 bot-chat:/bot/jessica/threads bot-jobs:/bot/jessica/jobs bot-setup:/bot/jessica/setup settings-models:/settings/models settings-access:/settings/access settings-notifications:/settings/notifications settings-usage:/settings/usage bot-harbor-setup:/bot/harbor/setup bot-fitty-chat:/bot/fitty/threads/f-strava agents:/agents bots:/bots"
for size in "1440 900 1440" "1000 800 1000" "400 860 400"; do
  set -- $size
  for view in $views; do
    shot "${view%%:*}-$3" "${view#*:}" "$1" "$2"
  done
done
# A child expanded over the work area: a double click on its strip.
sed 's#</body></html>#<script>setTimeout(()=>{const s=document.querySelector(".split .pane-strip");if(s)s.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))},900)</script></body></html>#' build/preview.html > build/expanded.html
for size in "1440 900 1440" "1000 800 1000"; do
  set -- $size
  "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size="$1,$2" --virtual-time-budget=5000 --screenshot="shots/agent-expanded-$3.png" "file://$PWD/build/expanded.html#/agent/lasso-7" >/dev/null 2>&1
done

# The new-agent dialog, opened with Ctrl+O after the app has drawn.
sed 's#</body></html>#<script>setTimeout(()=>document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"o",ctrlKey:true,bubbles:true,cancelable:true})),900)</script></body></html>#' build/preview.html > build/creator.html
for size in "1440 900 1440" "1000 800 1000" "400 860 400"; do
  set -- $size
  "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size="$1,$2" --virtual-time-budget=5000 --screenshot="shots/new-agent-$3.png" "file://$PWD/build/creator.html#/now" >/dev/null 2>&1
done
ls shots | wc -l
