// Compiles the server into one binary:
//
//   bun scripts/compile-server.ts <outfile> [bun build options, e.g. --target=bun-linux-x64]
//
// DBOS (durable.ts) loads its logging and tracing packages only when they are
// turned on, which throne never does, so they stay out of the binary.
import { resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const [out, ...options] = process.argv.slice(2)
if (!out) {
  console.error("usage: bun scripts/compile-server.ts <outfile> [bun build options]")
  process.exit(2)
}

const step = (argv: Array<string>, cwd = root) => {
  const ran = Bun.spawnSync(argv, { cwd, stdin: "ignore", stdout: "inherit", stderr: "inherit" })
  if (ran.exitCode !== 0) process.exit(ran.exitCode || 1)
}

step(["bun", "run", "build"], `${root}/packages/share`)
const external = [
  "@opentelemetry/context-async-hooks",
  "@opentelemetry/core",
  "@opentelemetry/exporter-logs-otlp-proto",
  "@opentelemetry/exporter-trace-otlp-proto",
  "@opentelemetry/sdk-logs",
  "@opentelemetry/sdk-trace-base",
  "winston",
  "winston-transport",
].flatMap((name) => ["--external", name])
step([
  "bun",
  "build",
  "--compile",
  "--minify",
  ...options,
  ...external,
  "packages/server/src/cli.ts",
  "packages/server/src/docs-worker.ts",
  "packages/server/src/gateway/codemode-worker.ts",
  "packages/server/src/gateway/events/schema-worker.ts",
  "--outfile",
  resolve(process.cwd(), out),
])
