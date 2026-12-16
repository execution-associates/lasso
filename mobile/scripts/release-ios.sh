#!/usr/bin/env bash
# Runs ON THE MAC (publish-ios.sh calls it over ssh): installs the Capacitor
# packages, copies the connect page into the iOS project, archives a Release
# build signed for the App Store, and uploads it to TestFlight.
#
#   mobile/scripts/release-ios.sh <version> <build> [--no-upload]
#
# Reads the signing keychain's password, one line, on stdin (publish-ios.sh
# streams it from 1Password), so it is never an argument or in a file.
#
# Signing is manual, with what is already on the Mac (nothing here creates or
# changes a certificate, a profile or the keychain search list):
#   the identity "Apple Distribution: Stephan Fitzpatrick (JF4UNR89NW)" in
#   ~/Library/Keychains/lasso-ios-signing.keychain-db, and the App Store
#   profile "Lasso iOS App Store" for com.orangecountyai.Lasso.ios.
# The project's Release configuration names both (on the App target only: a
# setting on the xcodebuild command line would reach Capacitor's Swift
# packages too, which take no profile). The upload uses the App Store Connect
# API key from fnox (RECAP_ASC_KEY_ID, RECAP_ASC_ISSUER_ID, RECAP_ASC_KEY_P8),
# the key desktop/scripts/release-mac.sh notarizes with.
#
# Writes build/Lasso.xcarchive and keeps xcodebuild's logs in build/logs.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${1:?usage: release-ios.sh <version> <build> [--no-upload]}"
BUILD="${2:?usage: release-ios.sh <version> <build> [--no-upload]}"
UPLOAD=1
[ "${3:-}" = --no-upload ] && UPLOAD=0
want="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' ../package.json)"
[ "$VERSION" = "$want" ] || { echo "package.json says $want, not $VERSION" >&2; exit 1; }
[[ "$BUILD" =~ ^[0-9]+$ ]] || { echo "the build number must be digits, not $BUILD" >&2; exit 1; }

TEAM=JF4UNR89NW
BUNDLE_ID=com.orangecountyai.Lasso.ios
IDENTITY="Apple Distribution: Stephan Fitzpatrick ($TEAM)"
KEYCHAIN="$HOME/Library/Keychains/lasso-ios-signing.keychain-db"
PROFILE_NAME="Lasso iOS App Store"
PROFILES="$HOME/Library/MobileDevice/Provisioning Profiles"

OUT="$PWD/build"
LOGS="$OUT/logs"
ARCHIVE="$OUT/Lasso.xcarchive"
mkdir -p "$LOGS"
umask 077
WORK="$(mktemp -d "$OUT/.release.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# xcodebuild with its whole log kept and the lines that matter shown. A log
# that somehow holds key material is deleted.
xb() {
  local log="$LOGS/$1.log" rc=0
  shift
  xcodebuild "$@" >"$log" 2>&1 || rc=$?
  grep -E "error:|[Pp]rovisioning|agreement|\*\* [A-Z ]+ (SUCCEEDED|FAILED) \*\*|[Uu]pload" "$log" | awk '!seen[$0]++' | tail -40 || true
  if grep -q "PRIVATE KEY" "$log"; then rm -f "$log"; echo "key material in $log: deleted" >&2; fi
  [ "$rc" = 0 ] || echo "xcodebuild failed ($rc); the whole log is on the Mac: $log" >&2
  return "$rc"
}

# 1. The signing identity: its keychain locks on a logout or reboot.
IFS= read -r KC_PW || true
[ -n "$KC_PW" ] || { echo "no signing keychain password on stdin" >&2; exit 1; }
[ -f "$KEYCHAIN" ] || { echo "the signing keychain $KEYCHAIN is missing" >&2; exit 1; }
security unlock-keychain -p "$KC_PW" "$KEYCHAIN" ||
  { echo "the signing keychain would not unlock (LASSO_IOS_SIGNING_KEYCHAIN in 1Password?)" >&2; exit 1; }
unset KC_PW
security find-identity -v -p codesigning "$KEYCHAIN" | grep -q "\"$IDENTITY\"" ||
  { echo "no valid \"$IDENTITY\" in $KEYCHAIN" >&2; exit 1; }

# 2. The profile: App Store, this bundle, this certificate, not expired.
cert_sha="$(security find-certificate -c "$IDENTITY" -p "$KEYCHAIN" | openssl x509 -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)"
found=""
for f in "$PROFILES"/*.mobileprovision; do
  security cms -D -i "$f" >"$WORK/profile.plist" 2>/dev/null || continue
  [ "$(/usr/libexec/PlistBuddy -c 'Print :Name' "$WORK/profile.plist" 2>/dev/null)" = "$PROFILE_NAME" ] && { found="$f"; break; }
done
[ -n "$found" ] || { echo "the profile \"$PROFILE_NAME\" is not installed in $PROFILES" >&2; exit 1; }
/usr/bin/python3 - "$WORK/profile.plist" "$cert_sha" "$TEAM.$BUNDLE_ID" <<'PY'
import datetime, hashlib, plistlib, sys
path, sha, appid = sys.argv[1:4]
p = plistlib.load(open(path, "rb"))
problems = []
if p.get("Entitlements", {}).get("application-identifier") != appid:
    problems.append(f"it is for {p.get('Entitlements', {}).get('application-identifier')}, not {appid}")
if p.get("ProvisionedDevices") or p.get("ProvisionsAllDevices"):
    problems.append("it is not an App Store profile")
if sha.upper() not in [hashlib.sha1(c).hexdigest().upper() for c in p.get("DeveloperCertificates", [])]:
    problems.append("it does not include the keychain's distribution certificate")
days = (p["ExpirationDate"] - datetime.datetime.utcnow()).days
if days < 0:
    problems.append("it has expired")
if problems:
    sys.exit("the profile is unusable: " + "; ".join(problems))
print(f"profile:  {p['Name']} ({p['UUID']}), expires in {days} days")
if days < 30:
    print(f"WARNING   the profile expires in {days} days: renew it (docs/development.md, The iPhone app)")
PY

# 3. The web side: Capacitor's packages and the connect page in the project.
bun install --frozen-lockfile
bunx cap sync ios

# 4. The archive. Version and build number are the only settings given here.
rm -rf "$ARCHIVE"
echo "archiving Lasso $VERSION ($BUILD)"
xb archive -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination "generic/platform=iOS" -derivedDataPath "$OUT/DerivedData" \
  -archivePath "$ARCHIVE" MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD" archive
APP="$ARCHIVE/Products/Applications/App.app"
got="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist") ($(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist"))"
[ "$got" = "$VERSION ($BUILD)" ] || { echo "the archive is $got, not $VERSION ($BUILD)" >&2; exit 1; }
codesign --verify --strict "$APP"
echo "signed:   $(codesign -dvv "$APP" 2>&1 | grep -E '^Authority=Apple Distribution' | head -1)"
echo "archived: Lasso $got at $ARCHIVE"
[ "$UPLOAD" = 1 ] || exit 0

# 5. Export and upload, with the API key in a mode-600 file for this run only.
fnox get RECAP_ASC_KEY_P8 >"$WORK/AuthKey.p8"
grep -q "BEGIN PRIVATE KEY" "$WORK/AuthKey.p8" || { echo "RECAP_ASC_KEY_P8 in fnox is not a PEM key" >&2; exit 1; }
KEY_ID="$(fnox get RECAP_ASC_KEY_ID)"
ISSUER="$(fnox get RECAP_ASC_ISSUER_ID)"
cat >"$WORK/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>upload</string>
	<key>signingStyle</key><string>manual</string>
	<key>signingCertificate</key><string>Apple Distribution</string>
	<key>teamID</key><string>$TEAM</string>
	<key>provisioningProfiles</key>
	<dict>
		<key>$BUNDLE_ID</key><string>$PROFILE_NAME</string>
	</dict>
	<key>uploadSymbols</key><true/>
	<key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
PLIST
xb upload -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$WORK/ExportOptions.plist" \
  -exportPath "$WORK/export" -authenticationKeyPath "$WORK/AuthKey.p8" \
  -authenticationKeyID "$KEY_ID" -authenticationKeyIssuerID "$ISSUER"
echo "uploaded: Lasso $got"
