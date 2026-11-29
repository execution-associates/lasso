#!/bin/sh
# lasso installer: downloads the newest release for this machine and installs it.
#
#   curl -fsSL https://raw.githubusercontent.com/execution-associates/lasso/main/install.sh | sh
#
# It puts lasso, lasso-chat-relay, lasso-ask, lasso-ask-wait and the Claude
# Code mod in LASSO_INSTALL_DIR (default ~/.local/share/lasso) and links lasso,
# lasso-ask and lasso-ask-wait into LASSO_BIN_DIR (default ~/.local/bin). Lasso needs
# herdr-core (`hc`) on the same machine; see the README.
set -eu

REPO="execution-associates/lasso"
dir="${LASSO_INSTALL_DIR:-$HOME/.local/share/lasso}"
bin="${LASSO_BIN_DIR:-$HOME/.local/bin}"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64 | Linux-amd64) platform=linux-x64 ;;
  Linux-aarch64 | Linux-arm64) platform=linux-arm64 ;;
  Darwin-arm64) platform=darwin-arm64 ;;
  *) echo "lasso: no release for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

tag=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" |
  sed -n 's/.*"tag_name": *"\(v[^"]*\)".*/\1/p' | head -n 1)
[ -n "$tag" ] || { echo "lasso: could not find the newest release" >&2; exit 1; }
version="${tag#v}"
archive="lasso-${version}-${platform}.tar.gz"
base="https://github.com/${REPO}/releases/download/${tag}"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo "lasso: downloading ${archive}"
curl -fsSL -o "$tmp/$archive" "$base/$archive"
curl -fsSL -o "$tmp/checksums.txt" "$base/checksums.txt"
want=$(grep " ${archive}\$" "$tmp/checksums.txt" | cut -d' ' -f1)
if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$archive" | cut -d' ' -f1)
else got=$(shasum -a 256 "$tmp/$archive" | cut -d' ' -f1); fi
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "lasso: checksum mismatch for ${archive}" >&2; exit 1; }

tar -C "$tmp" -xzf "$tmp/$archive"
mkdir -p "$dir" "$bin"
src="$tmp/lasso-${version}-${platform}"
for f in lasso lasso-chat-relay lasso-ask lasso-ask-wait; do
  install -m 755 "$src/$f" "$dir/$f.new" && mv "$dir/$f.new" "$dir/$f"
done
rm -rf "$dir/mod" && cp -R "$src/mod" "$dir/mod"
ln -sf "$dir/lasso" "$bin/lasso"
ln -sf "$dir/lasso-ask-wait" "$bin/lasso-ask-wait"
ln -sf "$dir/lasso-ask" "$bin/lasso-ask"

echo "lasso ${version} installed in ${dir} (linked from ${bin})"
case ":$PATH:" in *":$bin:"*) ;; *) echo "add ${bin} to your PATH" ;; esac
