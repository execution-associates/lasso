#!/usr/bin/env bash
# Fails unless release v<version> carries the Mac app: its DMG under both
# names, its update archive, and a latest.json that offers it to the updater.
# publish-mac.sh ends with it; the wrap skill runs it before a wrap may end.
#
#   desktop/scripts/check-mac.sh [version]
set -euo pipefail
. "$(dirname "$0")/lib.sh"

VERSION="${1:-$(jq -r .version "$ROOT/package.json")}"
TAG="v$VERSION"
assets="$(gh release view "$TAG" --repo "$REPO" --json assets -q '.assets[].name')" ||
  { echo "no release $TAG on $REPO" >&2; exit 1; }
missing=()
for name in "Lasso-$VERSION.dmg" Lasso.dmg "Lasso-$VERSION.app.tar.gz" latest.json; do
  grep -qxF "$name" <<<"$assets" || missing+=("$name")
done
if [ ${#missing[@]} -eq 0 ]; then
  json="$(gh release download "$TAG" --repo "$REPO" --pattern latest.json --output -)"
  jq -e --arg v "$VERSION" '.version == $v and (.platforms | has("darwin-aarch64") and has("darwin-x86_64"))' \
    <<<"$json" >/dev/null || missing+=("the Mac in latest.json")
fi
if [ ${#missing[@]} -gt 0 ]; then
  printf '%s lacks the Mac app: %s\n' "$TAG" "${missing[*]}" >&2
  echo "run desktop/scripts/publish-mac.sh $VERSION" >&2
  exit 1
fi
echo "$TAG carries the Mac app"
