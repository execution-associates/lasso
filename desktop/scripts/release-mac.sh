#!/usr/bin/env bash
# Runs ON THE MAC (publish-mac.sh calls it over ssh): builds Lasso for Apple
# silicon and Intel in one app, signs it with the Developer ID, notarizes and
# staples it, does the same for its DMG, and signs the update archive.
#
#   desktop/scripts/release-mac.sh <version>
#
# Writes dist/Lasso-<version>.dmg, dist/Lasso.app.tar.gz and its .sig.
#
# The identity goes into a keychain made for this run and notarization uses
# an App Store Connect API key, so the login keychain is never needed and it
# works over ssh. Secrets come from fnox by name:
#   RECAP_SIGN_P12_B64, RECAP_SIGN_P12_PASSWORD   the Developer ID .p12 (base64) and its password
#   RECAP_ASC_KEY_ID, RECAP_ASC_ISSUER_ID, RECAP_ASC_KEY_P8   the notary API key
#   LASSO_DESKTOP_UPDATER_KEY, LASSO_DESKTOP_UPDATER_PASSWORD   the updater's signing key
# The certificate and the notary key are Recap's (the same team, JF4UNR89NW).
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${1:?usage: release-mac.sh <version>}"
want="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' ../package.json)"
[ "$VERSION" = "$want" ] || { echo "package.json says $want, not $VERSION" >&2; exit 1; }

WORK="$(mktemp -d)"
KEYCHAIN="$HOME/Library/Keychains/lasso-tauri-release-$$.keychain-db"
ORIG_KEYCHAINS="$(security list-keychains -d user | tr -d '"')"
cleanup() {
  # shellcheck disable=SC2086
  security list-keychains -d user -s $ORIG_KEYCHAINS >/dev/null 2>&1 || true
  security delete-keychain "$KEYCHAIN" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# 1. The Developer ID identity, in a keychain that exists for this run only.
KC_PW="$(openssl rand -hex 20)"
fnox get RECAP_SIGN_P12_B64 | base64 --decode >"$WORK/id.p12"
security create-keychain -p "$KC_PW" "$KEYCHAIN"
security set-keychain-settings -lut 21600 "$KEYCHAIN"
security unlock-keychain -p "$KC_PW" "$KEYCHAIN"
security import "$WORK/id.p12" -k "$KEYCHAIN" -P "$(fnox get RECAP_SIGN_P12_PASSWORD)" \
  -T /usr/bin/codesign -T /usr/bin/security >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KC_PW" "$KEYCHAIN" >/dev/null
# shellcheck disable=SC2086
security list-keychains -d user -s "$KEYCHAIN" $ORIG_KEYCHAINS
IDENTITY="$(security find-identity -v -p codesigning "$KEYCHAIN" | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -n1)"
[ -n "$IDENTITY" ] || { echo "no Developer ID Application identity in RECAP_SIGN_P12_B64" >&2; exit 1; }

# 2. The notary key, and the updater's key when there is one.
fnox get RECAP_ASC_KEY_P8 >"$WORK/AuthKey.p8"
export APPLE_SIGNING_IDENTITY="$IDENTITY"
# Assigned before export, so a failed lookup stops the script (set -e).
APPLE_API_KEY="$(fnox get RECAP_ASC_KEY_ID)"
APPLE_API_ISSUER="$(fnox get RECAP_ASC_ISSUER_ID)"
export APPLE_API_KEY APPLE_API_ISSUER
export APPLE_API_KEY_PATH="$WORK/AuthKey.p8"
config=()
if key="$(fnox get LASSO_DESKTOP_UPDATER_KEY 2>/dev/null)" && [ -n "$key" ]; then
  TAURI_SIGNING_PRIVATE_KEY="$key"
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(fnox get LASSO_DESKTOP_UPDATER_PASSWORD)"
  export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
else
  echo "no LASSO_DESKTOP_UPDATER_KEY in fnox: building without the update archive" >&2
  config=(--config tauri.no-updater.conf.json)
fi

# 3. Build both architectures into one app; Tauri signs it (hardened
#    runtime), notarizes it and staples the ticket.
BUNDLE=src-tauri/target/universal-apple-darwin/release/bundle
# An earlier release's DMG and update archive stay in the target folder;
# none of them may be taken for this one's.
rm -rf "$BUNDLE/dmg" "$BUNDLE/macos"
(cd src-tauri && cargo tauri build --target universal-apple-darwin --bundles app,dmg ${config[@]+"${config[@]}"})
APP="$BUNDLE/macos/Lasso.app"
xcrun stapler validate "$APP"

# 4. The DMG: signed, notarized and stapled too, so it opens without a warning.
mkdir -p dist
rm -f dist/*.dmg dist/Lasso.app.tar.gz dist/Lasso.app.tar.gz.sig
DMG="dist/Lasso-$VERSION.dmg"
cp "$BUNDLE"/dmg/Lasso_"$VERSION"_*.dmg "$DMG"
# Tauri signs the DMG too; sign it again so the copy is ours to notarize.
codesign --force --sign "$IDENTITY" --keychain "$KEYCHAIN" --timestamp "$DMG"
xcrun notarytool submit "$DMG" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
  --issuer "$APPLE_API_ISSUER" --wait
xcrun stapler staple "$DMG"
spctl --assess --type open --context context:primary-signature -v "$DMG"
spctl --assess --type execute -v "$APP"

# 5. The update archive the updater downloads, and its signature.
if [ -f "$BUNDLE/macos/Lasso.app.tar.gz" ]; then
  cp "$BUNDLE/macos/Lasso.app.tar.gz" "$BUNDLE/macos/Lasso.app.tar.gz.sig" dist/
fi
echo "released $DMG ($IDENTITY)"
