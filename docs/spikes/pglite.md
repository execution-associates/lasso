# Spike: PGlite and effect-dbos in lasso's binary

Measured on 2026-12-15 in the lasso sandbox with Bun 1.4.5,
`@electric-sql/pglite` 0.6.3, `@electric-sql/pglite-socket` 0.3.4,
`@dbos-inc/dbos-sdk` 5.3.0 and effect-dbos 1.1.0 (1.0.0 plus the `pglite`
option, which passes options through to `PGlite.create`).

## PGlite in a compiled binary

- `bun build --compile` embeds `pglite.wasm`, `initdb.wasm` and `pglite.data`
  when they are imported `with { type: "file" }`. PGlite then takes them as
  `pgliteWasmModule`, `initdbWasmModule` (`WebAssembly.compile` of the
  file's bytes) and `fsBundle` (a `Blob`). Without these options it looks
  for the files beside its own module, which a compiled binary does not have.
- The binary grows to about 126 MB.
- A first boot (initdb into an empty data directory) took 2.4 s.

## Several clients on one PGlite

`PGLiteSocketServer` (`maxConnections: 8`) served three `pg` clients, each
running 100 read-modify-write transactions with a pause inside, 10% of them
rolled back.

- No update was lost and no value was written twice: the socket runs one
  client's transaction to its end before another client's statements.
  This gave 329 transactions a second.
- While a client holds a transaction open, every other client waits. They go
  on as soon as it commits or rolls back.
- A client that disconnects mid-transaction is rolled back, and the others go on.
- **A direct `db.query` on the PGlite instance runs inside whichever socket
  client's transaction is open:** it saw that client's uncommitted row. So
  every caller goes through the socket, the process that owns PGlite included.
- A consequence: code inside a transaction that awaits a query on another
  connection waits forever. A transaction uses its own client and nothing else.
- **Outside a transaction the socket does not keep a connection's messages
  together:** two connections' extended-protocol queries (Parse, Bind,
  Execute) interleave, and one fails with "bind message supplies 2
  parameters, but prepared statement "" requires 1" or "unnamed prepared
  statement does not exist". About one chat test in 200 hit it. So every
  query with parameters runs inside a transaction (`BEGIN`, query, `COMMIT`
  on one connection), which the socket serves to its end. A simple-protocol
  query (no parameters) is one message and is not split.

## effect-dbos

- In the compiled binary, DBOS 5.3.0 `require`s winston and OpenTelemetry
  packages only when OTLP or tracing is on. The build marks them `--external`:
  `@opentelemetry/context-async-hooks`, `@opentelemetry/core`,
  `@opentelemetry/exporter-logs-otlp-proto`,
  `@opentelemetry/exporter-trace-otlp-proto`, `@opentelemetry/sdk-logs`,
  `@opentelemetry/sdk-trace-base`, `winston` and `winston-transport`.
- A workflow (step, then a durable 2 s sleep) was SIGKILLed during the sleep.
  The next start recovered it and finished it, and the step ran once in all.
- Launch takes 3.3 s on an empty data directory (initdb plus DBOS's
  migrations) and 0.56 s after that.
