#!/usr/bin/env bash
# Run ON TITAN once lasso's tag v<version> is pushed (the wrap skill does):
# build, sign and notarize the Mac app on the Mac (release-mac.sh, over ssh),
# attach its DMG and update archive to that release once it exists, and add the Mac to the
# release's latest.json, which the release workflow's desktop job wrote for
# Windows and Linux. The updater in every copy reads
# releases/latest/download/latest.json.
#
#   desktop/scripts/publish-mac.sh [version] [--no-upload]
#
# The version defaults to package.json's. --no-upload stops after copying the
# files to desktop/dist/. It ends with check-mac.sh and mark-latest.sh, so it fails unless the
# release carries the Mac app. Only one run builds on the Mac at a time
# (mac_lock in lib.sh); another waits for it. No runner on the Mac listens to GitHub: lasso's repo
# is public, and a fork's workflow must never reach a logged-in Mac.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

UPLOAD=1
VERSION=""
for a in "$@"; do
  case "$a" in
    --no-upload) UPLOAD=0 ;;
    *) VERSION="$a" ;;
  esac
done
[ -n "$VERSION" ] || VERSION="$(jq -r .version "$ROOT/package.json")"
TAG="v$VERSION"
mac_lock
sync_mac
# fnox decrypts with the Mac's ssh key.
ssh "$MAC" "set -o pipefail; $MAC_ENV FNOX_AGE_KEY_FILE=\$HOME/.ssh/id_ed25519; cd '$REMOTE/desktop' && scripts/release-mac.sh $VERSION"

OUT="$ROOT/desktop/dist"
rm -rf "$OUT" && mkdir -p "$OUT"
rsync -a "$MAC:$REMOTE/desktop/dist/" "$OUT/"
mac_unlock
# The same DMG under a name without the version, so the download link the
# README uses, releases/latest/download/Lasso.dmg, always reaches the newest.
cp "$OUT/Lasso-$VERSION.dmg" "$OUT/Lasso.dmg"
echo "copied to $OUT"
[ "$UPLOAD" = 1 ] || exit 0

# A wrap starts this as soon as the tag is pushed, so the build overlaps the
# release workflow; the release itself may not exist yet.
for _ in $(seq 1 60); do
  gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1 && break
  sleep 20
done
gh release view "$TAG" --repo "$REPO" >/dev/null || { echo "no release $TAG on $REPO after 20 minutes" >&2; exit 1; }

files=("$OUT/Lasso-$VERSION.dmg" "$OUT/Lasso.dmg")
if [ -f "$OUT/Lasso.app.tar.gz" ]; then
  # Versioned, so an older release's latest.json still names its own archive.
  cp "$OUT/Lasso.app.tar.gz" "$OUT/Lasso-$VERSION.app.tar.gz"
  files+=("$OUT/Lasso-$VERSION.app.tar.gz")

  # The workflow's updater-json job writes latest.json for Windows and Linux,
  # once, after both are built; wait for it to name both.
  latest="$OUT/latest.json"
  for _ in $(seq 1 90); do
    gh release download "$TAG" --repo "$REPO" --pattern latest.json --output "$latest" --clobber 2>/dev/null &&
      jq -e '.platforms | has("windows-x86_64") and has("linux-x86_64")' "$latest" >/dev/null && break
    rm -f "$latest"
    sleep 20
  done
  if [ ! -f "$latest" ]; then
    echo "the release has no latest.json from the desktop job: writing the Mac's alone" >&2
    jq -n --arg v "$VERSION" --arg d "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      '{version: $v, notes: "", pub_date: $d, platforms: {}}' >"$latest"
  fi
  url="https://github.com/$REPO/releases/download/$TAG/Lasso-$VERSION.app.tar.gz"
  sig="$(cat "$OUT/Lasso.app.tar.gz.sig")"
  # One universal app: the same archive serves both Mac architectures.
  jq --arg url "$url" --arg sig "$sig" '
    .platforms["darwin-aarch64"] = {signature: $sig, url: $url} |
    .platforms["darwin-x86_64"] = {signature: $sig, url: $url} |
    .platforms["darwin-aarch64-app"] = {signature: $sig, url: $url} |
    .platforms["darwin-x86_64-app"] = {signature: $sig, url: $url}' "$latest" >"$latest.new"
  mv "$latest.new" "$latest"
  files+=("$latest")
else
  echo "no update archive (no updater key on the Mac): latest.json left as it is" >&2
fi
gh release upload "$TAG" "${files[@]}" --clobber --repo "$REPO"
echo "attached to $REPO $TAG"
"$(dirname "$0")/check-mac.sh" "$VERSION"
"$(dirname "$0")/mark-latest.sh" "$VERSION"
