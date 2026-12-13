#!/usr/bin/env bash
# Publishes lasso's Claude Code mod (mod/) to the Execution Associates plugin
# marketplace: syncs it into a clone of the marketplace repo as plugins/lasso,
# bumps the plugin's version there, validates, commits and pushes (the commit to
# main is the publish).
#
#   scripts/publish-mod.sh [--minor|--major] [--dry-run]
#
# MARKETPLACE_REPO   the GitHub repo (default execution-associates/claude-plugins)
# MARKETPLACE_DIR    the local clone (default ~/projects/claude-plugins), cloned when missing
# MOD_PRIVATE_WORDS  words that must never be published, as a grep -E alternation
#                    (your machine names and domains: `hosta|hostb|example.org`); deploy.env may set it
#
# mod/ is the source of truth; plugins/lasso is overwritten every time.
set -euo pipefail

repo=${MARKETPLACE_REPO:-execution-associates/claude-plugins}
dir=${MARKETPLACE_DIR:-$HOME/projects/claude-plugins}
part=patch
dry=0
for arg in "$@"; do
  case $arg in
    --minor) part=minor ;;
    --major) part=major ;;
    --dry-run) dry=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

here=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=lib/deploy-env.sh
source "$here/scripts/lib/deploy-env.sh"
mod=$here/mod
[[ -f $mod/.claude-plugin/plugin.json ]] || { echo "no mod at $mod" >&2; exit 1; }

# The lasso tree is never a place for the clone.
case $dir in "$here"/* | "$(git -C "$here" rev-parse --show-toplevel)"/*)
  echo "MARKETPLACE_DIR must be outside the lasso tree" >&2; exit 1 ;;
esac

if [[ ! -d $dir/.git ]]; then
  gh repo clone "$repo" "$dir"
fi
git -C "$dir" pull --ff-only --quiet

# The mod's tests run before anything leaves.
(cd "$mod" && claude plugin test . >/dev/null) || { echo "mod tests fail" >&2; exit 1; }

# The next version: the mod's own when someone raised it past the marketplace's,
# else the marketplace's bumped.
# The published version is the committed one: a dry run leaves its bump in the
# working tree, and reading that would skip a number.
current=$(git -C "$dir" show HEAD:plugins/lasso/.claude-plugin/plugin.json 2>/dev/null |
  jq -r '.version // "0.0.0"' 2>/dev/null || echo 0.0.0)
mine=$(jq -r .version "$mod/.claude-plugin/plugin.json")
if [[ $(printf '%s\n%s\n' "$current" "$mine" | sort -V | tail -1) != "$current" ]]; then
  next=$mine
else
  IFS=. read -r major minor patch <<<"$current"
  case $part in
    major) next="$((major + 1)).0.0" ;;
    minor) next="$major.$((minor + 1)).0" ;;
    patch) next="$major.$minor.$((patch + 1))" ;;
  esac
fi

rsync -a --delete \
  --exclude .claude-plugin/types/ --exclude node_modules/ \
  "$mod/" "$dir/plugins/lasso/"
manifest=$dir/plugins/lasso/.claude-plugin/plugin.json
# Compared at the published version first, so a mod with nothing new is not
# published again under a new number.
jq --arg v "$current" '.version = $v' "$mod/.claude-plugin/plugin.json" >"$manifest"
git -C "$dir" add -A
if git -C "$dir" diff --cached --quiet; then
  echo "nothing changed: lasso $current is current"
  exit 0
fi
jq --arg v "$next" '.version = $v' "$mod/.claude-plugin/plugin.json" >"$manifest"

# Nothing private leaves: personal paths, 1Password references, and the
# install's own machine names and domains (MOD_PRIVATE_WORDS).
if grep -rnIE "op://|/home/[a-z]+/${MOD_PRIVATE_WORDS:+|$MOD_PRIVATE_WORDS}" \
  "$dir/plugins/lasso" | grep -v '/home/t/'; then
  echo "refusing to publish: private references above" >&2
  exit 1
fi

(cd "$dir" && claude plugin validate . >/dev/null) || { echo "marketplace does not validate" >&2; exit 1; }

source=$(git -C "$here" rev-parse --short HEAD)
git -C "$dir" add -A
if [[ $dry == 1 ]]; then
  git -C "$dir" status --short
  echo "would publish lasso $next (dry run: staged in $dir, not committed)"
  exit 0
fi
git -C "$dir" commit --quiet -m "lasso $next" -m "From lasso's mod/ at $source."
# The commit's hook may have pushed already; this makes sure.
git -C "$dir" push --quiet 2>/dev/null || git -C "$dir" push
echo "published lasso $next to $repo"
