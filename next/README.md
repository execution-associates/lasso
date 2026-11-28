# lasso, next

The next major version of lasso: a single-user cockpit over
[herdr-core](https://github.com/herdrdev/herdr-core). The code outside this
directory is the current release and is reference only.

- `packages/protocol`: the wire types the server and the UI share, as Effect Schemas.
- `packages/server`: a Bun server on loopback. It speaks herdr-core's framed
  socket protocol (`hc.ts`), keeps the live list of terminals (`fleet.ts`), and
  bridges each terminal to a websocket. `guard.ts` refuses unknown hosts and
  cross-site requests before anything else runs. It has no runtime dependencies.
- `packages/ui`: the web UI on [Effect UI](https://github.com/Effect-TS/ui),
  with xterm.js mounted for terminals. Effect UI is installed from a pinned
  snapshot commit; its guide is `node_modules/@effect/ui/AGENTS.md`.

Installs, type checks and builds run in the sandbox, never on the host:

```sh
isb up -d
isb exec dev -- bun install
isb exec dev -- bash -lc 'cd packages/ui && bunx tsc -p . && bunx vite build'
LASSO_PORT=8290 bun run packages/server/src/main.ts   # on the host: it needs herdr-core's socket
```

`LASSO_HOSTNAMES` (comma-separated) names the extra hosts the guard accepts,
such as a tailnet name in front of the server.
