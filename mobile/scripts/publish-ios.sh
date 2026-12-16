#!/usr/bin/env bash
# Run ON TITAN: builds Lasso for iPhone on the Mac (release-ios.sh, over ssh),
# signs it for the App Store, uploads it to TestFlight, and waits for Apple to
# process it. Testers in the app's internal TestFlight group get it from there.
#
#   mobile/scripts/publish-ios.sh [--no-upload]     (mise run mobile:release)
#   mobile/scripts/publish-ios.sh builds            recent builds, their state, and which TestFlight groups have the newest
#   mobile/scripts/publish-ios.sh wait <build>      wait until Apple has processed that build
#
# The version is package.json's; the build number is the UTC time
# (YYYYMMDDHHMM), so every upload is new and higher (LASSO_BUILD_NUMBER
# overrides it, to retry within the same minute). --no-upload stops after the
# signed archive. No runner on the Mac listens to GitHub, as for the desktop app.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

asc() {
  ASC_KEY_ID="$ITEM/RECAP_ASC_KEY_ID" ASC_ISSUER_ID="$ITEM/RECAP_ASC_ISSUER_ID" ASC_KEY_P8="$ITEM/RECAP_ASC_KEY_P8" \
    op run -- uv run --quiet "$ROOT/mobile/scripts/asc.py" "$@"
}

# Apple processes an upload for a few minutes (it may not list it at first)
# before TestFlight offers it to testers.
wait_for() {
  local build="$1" out state
  echo "waiting for App Store Connect to process $build"
  for _ in $(seq 1 60); do
    out="$(asc builds "$BUNDLE_ID" 2>&1 || true)"
    state="$(grep -oE "(OK |; )$build [A-Z_]+" <<<"$out" | awk '{print $NF}' | head -1 || true)"
    case "$state" in
      VALID) echo "build $build is ready in TestFlight"; return 0 ;;
      INVALID | FAILED) echo "App Store Connect rejected $build: $out" >&2; return 1 ;;
    esac
    sleep 30
  done
  echo "$build is still not processed after 30 minutes; check with: mobile/scripts/publish-ios.sh builds" >&2
  return 1
}

UPLOAD=1
case "${1:-}" in
  builds) asc builds "$BUNDLE_ID"; asc groups "$BUNDLE_ID"; exit ;;
  wait) wait_for "${2:?usage: publish-ios.sh wait <build>}"; exit ;;
  --no-upload) UPLOAD=0 ;;
  "") ;;
  *) sed -n '2,14p' "$0"; exit 2 ;;
esac
VERSION="$(jq -r .version "$ROOT/package.json")"
BUILD="${LASSO_BUILD_NUMBER:-$(date -u +%Y%m%d%H%M)}"
flag=""
[ "$UPLOAD" = 1 ] || flag=--no-upload

sync_mac
# The keychain's password goes over ssh's stdin, never on a command line; fnox
# on the Mac decrypts the API key with the Mac's ssh key.
op read "$ITEM/LASSO_IOS_SIGNING_KEYCHAIN" |
  ssh "$MAC" "set -o pipefail; $MAC_ENV; export FNOX_AGE_KEY_FILE=\$HOME/.ssh/id_ed25519; cd '$REMOTE/mobile' && scripts/release-ios.sh $VERSION $BUILD $flag"
[ "$UPLOAD" = 1 ] || exit 0

wait_for "$BUILD"
