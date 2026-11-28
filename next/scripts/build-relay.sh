#!/usr/bin/env bash
# Builds lasso-chat-relay for every platform it ships on, into dist/. Run inside the
# sandbox (mise run build does). Static, trimmed and stripped: one file each.
set -euo pipefail
cd "$(dirname "$0")/../relay"
mkdir -p ../dist
for target in linux/amd64 linux/arm64 darwin/arm64; do
  os="${target%/*}" arch="${target#*/}"
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" \
    go build -trimpath -ldflags "-s -w" -o "../dist/lasso-chat-relay-$os-$arch" .
done
cp ../dist/lasso-chat-relay-linux-amd64 ../dist/lasso-chat-relay
ls -l ../dist/lasso-chat-relay*
