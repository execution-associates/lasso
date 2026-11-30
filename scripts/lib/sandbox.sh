# Sourced by the scripts: names this checkout's isb sandbox. Every checkout
# gets a sandbox of its own, named from its path,
# so two checkouts never share one: a shared sandbox is mounted on whichever
# checkout ran `isb up` last, and the other then builds, tests or deploys a
# tree that is not its own.
#
#   LASSO_CHECKOUT  this checkout's absolute path (isb.yaml labels the sandbox
#                   with it, so `isb prune -l lasso.checkout --missing-path`
#                   finds the sandboxes of checkouts that are gone)
#   LASSO_SANDBOX   lasso-<the path's last four characters>-<six of its hash>
LASSO_CHECKOUT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
lasso_sandbox_tail=$(basename "$LASSO_CHECKOUT" | tr -c 'a-z0-9\n' x | tail -c 5)
lasso_sandbox_hash=$(printf %s "$LASSO_CHECKOUT" | sha256sum | cut -c1-6)
LASSO_SANDBOX="lasso-$lasso_sandbox_tail-$lasso_sandbox_hash"
unset lasso_sandbox_tail lasso_sandbox_hash
export LASSO_CHECKOUT LASSO_SANDBOX
