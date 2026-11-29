#!/usr/bin/env bash
# Build lasso in the sandbox and put it in place on this host, then restart
# lasso-next.service. The host runs only the compiled binary and the built UI.
set -euo pipefail
cd "$(dirname "$0")/.."

dest="${LASSO_NEXT_DIR:-$HOME/.local/share/lasso-next}"

isb up -d >/dev/null
isb exec dev -- bash -lc '
  set -e
  bun install --frozen-lockfile >/dev/null
  (cd packages/server && bunx tsc -p .)
  (cd packages/ui && bunx tsc -p . && bunx vite build >/dev/null)
  bun test packages/server >/dev/null
  bun test packages/chat >/dev/null
  (cd packages/ui && bun run test >/dev/null)
  mkdir -p dist
  cp packages/server/src/ui.generated.ts dist/ui.generated.ts.dev
  bun scripts/embed-ui.ts >/dev/null
  bun build --compile --minify packages/server/src/main.ts --outfile dist/lasso >/dev/null
  cp dist/ui.generated.ts.dev packages/server/src/ui.generated.ts
  (cd relay && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o ../dist/lasso-chat-relay .)
'

mkdir -p "$dest"
install -m 755 dist/lasso "$dest/lasso.new"
mv "$dest/lasso.new" "$dest/lasso"
# The relay a bot's .mcp.json runs; lasso finds it beside its binary.
install -m 755 dist/lasso-chat-relay "$dest/lasso-chat-relay.new"
mv "$dest/lasso-chat-relay.new" "$dest/lasso-chat-relay"
# The command an agent's Monitor waits on its ask with (agent-asks.ts), on agents' PATH.
install -m 755 scripts/lasso-ask-wait "$dest/lasso-ask-wait"
mkdir -p "$HOME/.local/bin"
ln -sf "$dest/lasso-ask-wait" "$HOME/.local/bin/lasso-ask-wait"
# The mod bots are launched with. LASSO_MOD_DIR in the unit's environment names it.
rsync -a --delete --exclude .claude-plugin/types --exclude .claude-plugin/marketplace.json mod/ "$dest/mod/"
# The same folder as a marketplace of one plugin, `lasso@lasso-next`, which Claude Code
# reads in place: installed at user scope (claude plugin marketplace add "$dest/mod";
# claude plugin install lasso@lasso-next), every session on this machine has the mod,
# this deploy's copy, and lasso stops handing it --plugin-dir.
cat >"$dest/mod/.claude-plugin/marketplace.json" <<'JSON'
{
  "name": "lasso-next",
  "owner": { "name": "Execution Associates" },
  "description": "lasso's mod, as this machine's lasso-next deployed it",
  "plugins": [{ "name": "lasso", "source": "./" }]
}
JSON
sudo systemctl restart lasso-next
sleep 1
systemctl is-active lasso-next
