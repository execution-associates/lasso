#!/usr/bin/env bash
# Runs ON THE MAC (dev-ios.sh calls it over ssh): a Debug build for the
# Simulator, on this folder's own simulator.
#
#   scripts/simulator.sh open    build, install and open the app
#   scripts/simulator.sh test    build, install, then the UI tests (ios/UITests) with the software keyboard
#   scripts/simulator.sh clean   remove the build output and this folder's simulator
#
# LASSO_TEST_SERVER (an https or tailnet address the Mac reaches) lets the
# tests open a real lasso; without it they cover the connect page only.
set -euo pipefail
cd "$(dirname "$0")/.."

BUNDLE_ID=com.orangecountyai.Lasso.ios
# A simulator cannot read an app off the external drive (macOS waits for a
# removable-volume permission nobody can give), so its build goes to the
# internal disk, about 0.3 GB.
DERIVED="$HOME/Library/Caches/lasso-mobile/$(basename "$(cd .. && pwd)")"
OUT="$PWD/build/simulator"
TOOLS="$PWD/build/tools"
SIM_NAME="lasso-mobile ($(basename "$(cd .. && pwd)"))"
XCODEGEN_VERSION=2.46.0
XCODEGEN_SHA256=4d9e34b62172d645eed6457cac13fc222569974098ef4ee9c3368bedf0196806
mkdir -p "$OUT" "$DERIVED"

# This folder's simulator, made on first use as the newest iPhone Pro the Mac
# has; simulators it did not make are never touched.
sim() {
  xcrun simctl list devices available -j | /usr/bin/python3 -c '
import json, subprocess, sys
want = sys.argv[1]
devs = json.load(sys.stdin)["devices"]
mine = [d for ds in devs.values() for d in ds if d["name"] == want]
if mine:
    print(mine[0]["udid"]); sys.exit()
phones = [(r, d) for r, ds in devs.items() if "iOS" in r for d in ds if d["name"].startswith("iPhone")]
if not phones:
    sys.exit("no available iPhone simulator")
pro = [p for p in phones if p[1]["name"].endswith(" Pro")] or phones
runtime, dev = sorted(pro, key=lambda p: (p[0], p[1]["name"]))[-1]
print(subprocess.check_output(["xcrun", "simctl", "create", want, dev["deviceTypeIdentifier"], runtime], text=True).strip())
' "$SIM_NAME"
}

# Signed ad hoc, so the app carries its entitlements (aps-environment): the
# simulator then hands it a real APNs token, as a phone does.
build() {
  bun install --frozen-lockfile >/dev/null
  bunx cap sync ios >/dev/null
  local rc=0
  xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator \
    -destination "generic/platform=iOS Simulator" -derivedDataPath "$DERIVED" \
    CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= build \
    >"$OUT/build.log" 2>&1 || rc=$?
  grep -E "error:|warning: .*(deprecated|Sendable)|\*\* BUILD" "$OUT/build.log" | awk '!seen[$0]++' | tail -40 || true
  [ "$rc" = 0 ] || { echo "the build failed; the whole log is on the Mac: $OUT/build.log" >&2; exit "$rc"; }
}

install() {
  SIM="$(sim)"
  xcrun simctl boot "$SIM" 2>/dev/null || true
  xcrun simctl bootstatus "$SIM" -b >/dev/null
  xcrun simctl install "$SIM" "$DERIVED/Build/Products/Debug-iphonesimulator/App.app"
}

xcodegen() {
  local dir="$TOOLS/xcodegen-$XCODEGEN_VERSION"
  if [ ! -x "$dir/xcodegen/bin/xcodegen" ]; then
    mkdir -p "$dir"
    curl -fsSL -o "$dir.zip" "https://github.com/yonaskolb/XcodeGen/releases/download/$XCODEGEN_VERSION/xcodegen.zip"
    [ "$(shasum -a 256 "$dir.zip" | awk '{print $1}')" = "$XCODEGEN_SHA256" ] ||
      { rm -f "$dir.zip"; echo "xcodegen.zip checksum mismatch" >&2; exit 1; }
    unzip -q "$dir.zip" -d "$dir" && rm -f "$dir.zip"
  fi
  "$dir/xcodegen/bin/xcodegen" "$@"
}

case "${1:-open}" in
  open)
    build
    install
    xcrun simctl launch "$SIM" "$BUNDLE_ID" >/dev/null
    open "$DEVELOPER_DIR/Applications/Simulator.app" --args -CurrentDeviceUDID "$SIM" || true
    echo "Lasso (debug) is open in the simulator \"$SIM_NAME\""
    ;;
  test)
    build
    # The software keyboard appears only with the hardware keyboard disconnected.
    defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
    # A fresh install: the tests start on the connect page, with nothing saved.
    SIM="$(sim)"
    xcrun simctl boot "$SIM" 2>/dev/null || true
    xcrun simctl bootstatus "$SIM" -b >/dev/null
    xcrun simctl uninstall "$SIM" "$BUNDLE_ID" 2>/dev/null || true
    install
    (cd ios/UITests && xcodegen generate --quiet)
    rc=0
    # TEST_RUNNER_<NAME> reaches the test process as <NAME>.
    TEST_RUNNER_APP_BUNDLE_ID="$BUNDLE_ID" TEST_RUNNER_LASSO_TEST_SERVER="${LASSO_TEST_SERVER:-}" \
      xcodebuild test -project ios/UITests/UITests.xcodeproj -scheme LassoUITests -destination "id=$SIM" \
      -derivedDataPath "$DERIVED/tests" -test-timeouts-enabled YES -default-test-execution-time-allowance 180 \
      >"$OUT/test.log" 2>&1 || rc=$?
    grep -E "FRAMES|error:|Test Case .*(passed|failed|skipped)|\*\* TEST" "$OUT/test.log" || true
    [ "$rc" = 0 ] || echo "the tests failed; the whole log is on the Mac: $OUT/test.log" >&2
    exit "$rc"
    ;;
  clean)
    rm -rf "$DERIVED" "$OUT"
    if udid="$(xcrun simctl list devices -j | /usr/bin/python3 -c 'import json,sys; print(next((d["udid"] for ds in json.load(sys.stdin)["devices"].values() for d in ds if d["name"]==sys.argv[1]), ""))' "$SIM_NAME")" && [ -n "$udid" ]; then
      xcrun simctl shutdown "$udid" 2>/dev/null || true
      xcrun simctl delete "$udid"
    fi
    ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
