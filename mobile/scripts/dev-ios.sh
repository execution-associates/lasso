#!/usr/bin/env bash
# Builds Lasso for the iOS Simulator on the Mac (Debug, unsigned), installs it
# on the Mac's own simulator for this app and opens it there, for trying a
# change. Run on titan:
#
#   mobile/scripts/dev-ios.sh          (mise run mobile:dev)
#   mobile/scripts/dev-ios.sh test     the UI tests (mobile/ios/UITests) against the installed app;
#                                      LASSO_TEST_SERVER=<address> also opens that lasso (mise run dev serves one)
#
# LASSO_MAC picks the Mac (default minime); LASSO_MOBILE_MAC_DIR the folder there.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
sync_mac
ssh "$MAC" "$MAC_ENV; set -euo pipefail; cd '$REMOTE/mobile'; LASSO_TEST_SERVER='${LASSO_TEST_SERVER:-}' scripts/simulator.sh ${1:-open}"
