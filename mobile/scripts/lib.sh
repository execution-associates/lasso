# Shared by the iOS scripts run from titan: which Mac, which folder there, and
# how to copy the app's sources to it. The Mac builds from a mirror of the
# repository's shape (package.json for the version, mobile/ for the app).
MAC="${LASSO_MAC:-minime}"
# On the external drive: minime's own disk is small, and archives, derived
# data and node_modules run to gigabytes.
REMOTE="${LASSO_MOBILE_MAC_DIR:-/Volumes/External/minime/src/lasso-mobile}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BUNDLE_ID=com.orangecountyai.Lasso.ios
# The 1Password item holding the signing keychain's password and the App Store
# Connect API key (the same key desktop/scripts/release-mac.sh notarizes with).
ITEM="${LASSO_ASC_ITEM:-op://titan/a6a2t5ez6pao5zzwmvbea4tbyu}"

# The PATH a non-login ssh shell on the Mac lacks (bun from ~/.bun, as new as
# the lockfile needs; Homebrew's fnox),
# and the Xcode to build with: xcode-select there points at the Command Line
# Tools, which cannot build for iOS, and is never changed.
MAC_ENV='export PATH="$HOME/.bun/bin:/opt/homebrew/bin:$HOME/.local/share/mise/shims:$PATH"
export DEVELOPER_DIR="${DEVELOPER_DIR:-$(ls -d /Volumes/External/Applications/Xcode*.app /Applications/Xcode*.app 2>/dev/null | sort -V | tail -1)/Contents/Developer}"'

# node_modules, the copied web assets and Xcode's output are made on the Mac.
sync_mac() {
  ssh "$MAC" "mkdir -p '$REMOTE'"
  rsync -a --delete \
    --exclude /mobile/node_modules/ --exclude /mobile/ios/App/App/public/ \
    --exclude /mobile/ios/App/CapApp-SPM/symlinks/ --exclude /mobile/ios/DerivedData/ \
    --exclude /mobile/build/ --exclude /mobile/dist/ \
    --include /package.json --include '/mobile/***' --exclude '*' \
    "$ROOT/" "$MAC:$REMOTE/"
}
