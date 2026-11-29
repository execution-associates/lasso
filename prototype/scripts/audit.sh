#!/usr/bin/env bash
# The spacing audit alone: every Settings section, a bot's Setup, its jobs and
# chat, and the lists, at five widths in both themes. AUDIT_VIEWS narrows it.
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
rm -rf build/wallpapers && cp -r dist/wallpapers build/wallpapers
page="file://$PWD/build/preview.html"
views=${AUDIT_VIEWS:-"appearance:/settings/appearance models:/settings/models machines:/settings/machines projects:/settings/projects access:/settings/access notifications:/settings/notifications setup:/bot/harbor/setup jobs:/bot/jessica/jobs now:/now agents:/agents bots:/bots bot:/bot/clem/threads"}
schemes=${AUDIT_SCHEMES:-0 1}
sizes=${AUDIT_SIZES:-1440x900 1000x800 900x800 600x860 400x860}
for c in $schemes; do
  for size in $sizes; do
    w=${size%x*}; hgt=${size#*x}
    for view in $views; do
      "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --blink-settings=preferredColorScheme=$c \
        --window-size="$w,$hgt" --virtual-time-budget=5000 --screenshot="shots/audit-$c-${view%%:*}-$w.png" "$page#${view#*:}" >/dev/null 2>&1 || true
    done
  done
done
