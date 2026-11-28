#!/usr/bin/env bash
# Builds parley-relay for every platform it ships on, into dist/. Run inside the
# sandbox (mise run build does). Static, trimmed and stripped: one file each.
set -euo pipefail
cd "$(dirname "$0")/../relay"
mkdir -p ../dist
for target in linux/amd64 linux/arm64 darwin/arm64; do
  os="${target%/*}" arch="${target#*/}"
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" \
    go build -trimpath -ldflags "-s -w" -o "../dist/parley-relay-$os-$arch" .
done
cp ../dist/parley-relay-linux-amd64 ../dist/parley-relay
ls -l ../dist/parley-relay*
