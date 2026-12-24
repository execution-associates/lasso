#!/bin/sh
# throne installer: downloads the newest release for this machine and installs it.
#
#   curl -fsSL https://raw.githubusercontent.com/execution-associates/throne/main/install.sh | sh
#
# It puts throne and the Claude Code mod in THRONE_INSTALL_DIR (default
# ~/.local/share/throne) and links throne, throne-ask and throne-ask-wait into
# THRONE_BIN_DIR (default ~/.local/bin). The two are links to throne, which runs
# as the command a link is named for (`throne ask`, `throne ask wait`). Throne
# needs herdr-core (`hc`) on the same machine; see the README.
set -eu

REPO="execution-associates/throne"
dir="${THRONE_INSTALL_DIR:-$HOME/.local/share/throne}"
bin="${THRONE_BIN_DIR:-$HOME/.local/bin}"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64 | Linux-amd64) platform=linux-x64 ;;
  Linux-aarch64 | Linux-arm64) platform=linux-arm64 ;;
  Darwin-arm64) platform=darwin-arm64 ;;
  *) echo "throne: no release for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

tag=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases?per_page=1" |
  sed -n 's/.*"tag_name": *"\(v[^"]*\)".*/\1/p' | head -n 1)
[ -n "$tag" ] || { echo "throne: could not find the newest release" >&2; exit 1; }
version="${tag#v}"
archive="throne-${version}-${platform}.tar.gz"
base="https://github.com/${REPO}/releases/download/${tag}"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo "throne: downloading ${archive}"
curl -fsSL -o "$tmp/$archive" "$base/$archive"
curl -fsSL -o "$tmp/checksums.txt" "$base/checksums.txt"
want=$(grep " ${archive}\$" "$tmp/checksums.txt" | cut -d' ' -f1)
if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$archive" | cut -d' ' -f1)
else got=$(shasum -a 256 "$tmp/$archive" | cut -d' ' -f1); fi
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "throne: checksum mismatch for ${archive}" >&2; exit 1; }

tar -C "$tmp" -xzf "$tmp/$archive"
mkdir -p "$dir" "$bin"
src="$tmp/throne-${version}-${platform}"
install -m 755 "$src/throne" "$dir/throne.new" && mv "$dir/throne.new" "$dir/throne"
rm -f "$dir/throne-chat-relay"
rm -rf "$dir/mod" && cp -R "$src/mod" "$dir/mod"
for f in throne throne-ask throne-ask-wait; do
  [ "$f" = throne ] || ln -sf throne "$dir/$f"
  ln -sf "$dir/throne" "$bin/$f"
done

echo "throne ${version} installed in ${dir} (linked from ${bin})"
case ":$PATH:" in *":$bin:"*) ;; *) echo "add ${bin} to your PATH" ;; esac
