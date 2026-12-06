# Sourced by scripts/verify.sh and scripts/deploy.sh. A checkout whose every
# check and test passed carries a stamp naming the tree they passed on, so a
# deploy of that same tree does not run them a second time.
#
#   lasso_tree      the committed tree's hash, or nothing when the checkout
#                   holds anything uncommitted (what would be built is then not
#                   a tree git can name)
#   lasso_verified  true when the stamp names the tree this checkout is on
#   lasso_stamp     where the stamp is: this checkout's own git directory
lasso_tree() {
  [ -z "$(git status --porcelain 2>/dev/null)" ] || return 0
  git rev-parse --verify --quiet 'HEAD^{tree}' || true
}

lasso_stamp() {
  printf '%s/lasso-verified\n' "$(git rev-parse --absolute-git-dir)"
}

lasso_verified() {
  local tree stamp
  tree=$(lasso_tree)
  stamp=$(lasso_stamp)
  [ -n "$tree" ] && [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$tree" ]
}
