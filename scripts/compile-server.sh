#!/usr/bin/env bash
# Compiles the server into one binary: compile-server.sh <outfile> [bun build options, e.g. --target=bun-linux-x64]
#
# DBOS (durable.ts) loads its logging and tracing packages only when they are
# turned on, which lasso never does, so they stay out of the binary.
set -euo pipefail
(cd packages/share && bun run build)
out=$1
shift
external=()
for package in \
  @opentelemetry/context-async-hooks @opentelemetry/core \
  @opentelemetry/exporter-logs-otlp-proto @opentelemetry/exporter-trace-otlp-proto \
  @opentelemetry/sdk-logs @opentelemetry/sdk-trace-base winston winston-transport; do
  external+=(--external "$package")
done
exec bun build --compile --minify "$@" "${external[@]}" \
  packages/server/src/main.ts packages/server/src/docs-worker.ts packages/server/src/gateway/codemode-worker.ts \
  packages/server/src/gateway/events/schema-worker.ts --outfile "$out"
