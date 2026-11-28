#!/usr/bin/env bash
# Files three example asks in the owner's Inbox, as a bot would, so the
# Inbox carousel has something to page through. They go through the bot's own
# door (lasso's bots-only listener) with the token from the bot's .mcp.json,
# which never reaches argv or the terminal. Each has a dedupe key, so running
# it again updates the same three; `--withdraw` takes them back.
#
#   scripts/example-asks.sh [--withdraw] [BOT_FOLDER]   (default ~/bots/eba)
#
# The money ask notifies the owner's devices that take money asks.
set -euo pipefail
withdraw=0
if [ "${1:-}" = "--withdraw" ]; then withdraw=1; shift; fi
folder=${1:-$HOME/bots/eba}
url=${LASSO_CHAT_URL:-http://127.0.0.1:8397}
token=$(jq -r '.mcpServers.chat.env.LASSO_CHAT_TOKEN // empty' "$folder/.mcp.json")
[ -n "$token" ] || { echo "no chat token in $folder/.mcp.json" >&2; exit 1; }

post() {
  curl -fsS -X POST "$url/bot/v1/$1" -H 'content-type: application/json' \
    -H @<(printf 'Authorization: Bearer %s\n' "$token") --data-binary @-
  echo
}

if [ "$withdraw" = 1 ]; then
  for key in example-budget example-deploy example-intro; do
    printf '{"dedupe_key":"%s"}' "$key" | post ask_withdraw
  done
  exit 0
fi

post ask <<'JSON'
{"dedupe_key":"example-budget","category":"money",
 "question":"Raise the exa org's monthly isb budget from $200 to $350?",
 "why":"Two preview stacks and the nightly backup job pushed November to $214; without more room the previews stop on the 27th.",
 "options":[{"id":"raise","label":"Raise to $350"},{"id":"cap","label":"Keep $200, stop previews"},{"id":"later","label":"Ask me Monday"}]}
JSON
post ask <<'JSON'
{"dedupe_key":"example-deploy","category":"other",
 "question":"Redeploy the staging api stack with the new Postgres 17 image?",
 "why":"The migration ran clean on a copy; a redeploy restarts staging for about a minute.",
 "options":[{"id":"yes","label":"Redeploy"},{"id":"no","label":"Not now"}]}
JSON
post ask <<'JSON'
{"dedupe_key":"example-intro","category":"people",
 "question":"Send Dana the intro email to the Monicron team?",
 "why":"She asked for a contact about uptime alerts; the draft is two lines and copies you.",
 "options":[{"id":"send","label":"Send it"},{"id":"edit","label":"Let me edit first"}],
 "allow_other":true}
JSON
