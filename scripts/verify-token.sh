#!/usr/bin/env bash
# Makes the Cloudflare Access service token an agent's headless browser uses
# to load the deployed lasso (scripts/live-shots.sh), once: the token, kept in
# 1Password as op://$LASSO_VERIFY_VAULT/lasso-verify-token/{CLIENT_ID,CLIENT_SECRET}
# (point LASSO_VERIFY_CLIENT_ID and _SECRET in deploy.env at those), and a
# policy on lasso's Access app (LASSO_ACCESS_APP_ID) admitting it. lasso itself
# admits it only while its client id is in LASSO_ACCESS_SERVICE_TOKENS (the
# service's env file). The secret is never printed. Running it again changes nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/deploy-env.sh
need CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID LASSO_ACCESS_APP_ID LASSO_VERIFY_VAULT
name="lasso verify (agent headless browser)"
# A token made under the name this script used before is kept as it is.
earlier="lasso-next verify (agent headless browser)"

export CF_TOKEN=$CLOUDFLARE_API_TOKEN CF_ACCOUNT=$CLOUDFLARE_ACCOUNT_ID
export APP=$LASSO_ACCESS_APP_ID NAME=$name EARLIER=$earlier VAULT=$LASSO_VERIFY_VAULT
op run -- bash -c '
set -euo pipefail
api() { curl -sf -H "Authorization: Bearer $CF_TOKEN" -H "content-type: application/json" "$@"; }
base="https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT/access"
id=$(api "$base/service_tokens" | jq -r --arg n "$NAME" --arg e "$EARLIER" ".result[] | select(.name == \$n or .name == \$e) | .id" | head -1)
if [ -z "$id" ]; then
  made=$(api -X POST "$base/service_tokens" -d "$(jq -n --arg n "$NAME" "{name: \$n, duration: \"8760h\"}")")
  id=$(jq -r .result.id <<<"$made")
  # Straight from the API into 1Password through a template in RAM (0600,
  # removed at once), never through argv or the terminal.
  template=$(mktemp "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/verify-token.XXXXXX.json")
  trap "rm -f $template" EXIT
  jq "{title: \"lasso-verify-token\", category: \"API_CREDENTIAL\", fields: [
      {id: \"client_id\", label: \"CLIENT_ID\", type: \"CONCEALED\", value: .result.client_id},
      {id: \"client_secret\", label: \"CLIENT_SECRET\", type: \"CONCEALED\", value: .result.client_secret}]}" \
    <<<"$made" >"$template"
  op item create --vault "$VAULT" --template "$template" >/dev/null
  rm -f "$template"
  echo "made the service token"
fi
if ! api "$base/apps/$APP" | jq -e --arg id "$id" "[.result.policies[]?.include[]?.service_token.token_id] | index(\$id)" >/dev/null; then
  api -X POST "$base/apps/$APP/policies" -d "$(jq -n --arg id "$id" "{name: \"lasso verify token\", decision: \"non_identity\", include: [{service_token: {token_id: \$id}}]}")" >/dev/null
  echo "admitted it on the Lasso app"
fi
echo "service token ready"
'
