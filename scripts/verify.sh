#!/usr/bin/env bash
# The checks and the tests, in this checkout's sandbox, all at once
# (scripts/verify-jobs.sh has the list).
#
#   scripts/verify.sh [check|test|all]
#
# When all of them pass on a checkout with nothing uncommitted, the tree they
# passed on is stamped (scripts/lib/verified.sh), and scripts/deploy.sh builds
# that tree without running them again.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/verified.sh

what=${1:-all}
before=$(lasso_tree)

scripts/isb.sh up -d >/dev/null
scripts/isb.sh exec dev -- bash -lc 'scripts/verify-jobs.sh "$1"' verify "$what"

if [ "$what" = all ] && [ -n "$before" ] && [ "$(lasso_tree)" = "$before" ]; then
  printf '%s\n' "$before" >"$(lasso_stamp)"
  echo "verified: tree $before"
fi
