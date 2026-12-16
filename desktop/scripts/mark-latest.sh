#!/usr/bin/env bash
# Marks release v<version> as GitHub's Latest once every download the README
# links to is attached, so releases/latest/download/<name> never 404s. The
# release workflow creates each release without marking it; publish-mac.sh
# ends with this, and the wrap skill runs it again after the release run.
# A release older than the current Latest is left alone.
#
#   desktop/scripts/mark-latest.sh [version]
set -euo pipefail
. "$(dirname "$0")/lib.sh"

VERSION="${1:-$(jq -r .version "$ROOT/package.json")}"
TAG="v$VERSION"
assets="$(gh release view "$TAG" --repo "$REPO" --json assets -q '.assets[].name')" ||
  { echo "no release $TAG on $REPO" >&2; exit 1; }
missing=()
# What the README links to, and what every copy's updater reads.
for name in Lasso.dmg Lasso-windows-x64-setup.exe Lasso-linux-x86_64.AppImage Lasso-linux-amd64.deb latest.json; do
  grep -qxF "$name" <<<"$assets" || missing+=("$name")
done
if [ ${#missing[@]} -eq 0 ]; then
  gh release download "$TAG" --repo "$REPO" --pattern latest.json --output - |
    jq -e --arg v "$VERSION" '.version == $v and (.platforms | has("darwin-aarch64") and has("windows-x86_64") and has("linux-x86_64"))' >/dev/null ||
    missing+=("every platform in latest.json")
fi
if [ ${#missing[@]} -gt 0 ]; then
  printf '%s is not marked Latest: it lacks %s\n' "$TAG" "${missing[*]}" >&2
  exit 1
fi

latest="$(gh release view --repo "$REPO" --json tagName -q .tagName 2>/dev/null || true)"
if [ "$latest" = "$TAG" ]; then
  echo "$TAG is Latest"
  exit 0
fi
if [ -n "$latest" ] && [ "$(printf '%s\n%s\n' "${latest#v}" "$VERSION" | sort -V | tail -1)" != "$VERSION" ]; then
  echo "$latest is Latest and newer than $TAG: left as it is"
  exit 0
fi
gh release edit "$TAG" --repo "$REPO" --latest >/dev/null
echo "$TAG is Latest"
