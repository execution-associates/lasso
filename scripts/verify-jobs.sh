#!/usr/bin/env bash
# The checks and the tests, each as a job of its own, all at once. Runs where
# the dependencies are: in the sandbox (scripts/verify.sh puts it there).
#
#   scripts/verify-jobs.sh [check|test|all]
#
# A job's output is shown only when it fails. Exits non-zero when any job did.
set -uo pipefail
cd "$(dirname "$0")/.."

(cd packages/share && bun run build) || exit 1
what=${1:-all}
case "$what" in check | test | all) ;; *)
  echo "usage: $0 [check|test|all]" >&2
  exit 2
  ;;
esac

logs=$(mktemp -d)
trap 'rm -rf "$logs"' EXIT
names=()

# job <check|test> <name> <command>
job() {
  [ "$what" = all ] || [ "$what" = "$1" ] || return 0
  local name=$2 command=$3
  (
    SECONDS=0
    if bash -c "$command" >"$logs/$name.log" 2>&1; then state=ok; else state=FAILED; fi
    echo "$state $SECONDS" >"$logs/$name.result"
  ) &
  names+=("$name")
}

job check tsc-docs '(cd packages/docs && bun run check)'
job check tsc-share '(cd packages/share && bun run check)'
job check tsc-server '(cd packages/server && bunx tsc -p .)'
job check tsc-ui '(cd packages/ui && bunx tsc -p . && bun scripts/classes.ts)'
job check tsc-chat '(cd packages/chat && bunx tsc -p .)'
job check tsc-panes 'bunx tsc -p mod/skills/panes'
job check desktop '(cd desktop/src-tauri && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings)'
job check lint 'bunx oxlint && bunx oxfmt --check && test -z "$(gofmt -l relay)" && (cd relay && go vet ./...)'
# The first test in a run to open a database builds the template every test's
# database is copied from (every migration, a few seconds), and the
# jobs here run at once: bun's 5 s per test is too short for that one.
job test test-share '(cd packages/share && bun run test)'
# CI supplies a Postgres service; the sandbox starts its own. Browser journeys
# are ordinary Bun tests under packages/server, not a separate opt-in runner.
if [ "$what" != check ]; then
  if pg_url=${LASSO_TEST_DATABASE_URL:-$(scripts/sandbox-postgres.sh)} && [ -n "$pg_url" ]; then
    LASSO_TEST_DATABASE_URL="$pg_url" job test test-server 'bun test --timeout 20000 packages/server'
    LASSO_TEST_DATABASE_URL="$pg_url" job test test-chat 'bun test --timeout 20000 packages/chat'
  else
    names+=(postgres)
    echo "FAILED 0" >"$logs/postgres.result"
    echo "scripts/sandbox-postgres.sh could not start Postgres" >"$logs/postgres.log"
  fi
fi
job test test-mod '(cd mod && bunx --package @anthropic-ai/claude-code@2.1.348 claude plugin test .)'
job test test-panes 'bun test mod/skills/panes'
job test test-relay '(cd relay && go vet ./... && go test ./...)'
job test test-desktop '(cd desktop/src-tauri && cargo test --locked)'
job test test-ui '(cd packages/ui && bun run test)'
wait

failed=()
for name in "${names[@]}"; do
  read -r state seconds <"$logs/$name.result"
  printf '%-7s %-12s %ss\n' "$state" "$name" "$seconds"
  [ "$state" = ok ] || failed+=("$name")
done
for name in "${failed[@]}"; do
  printf '\n=== %s ===\n' "$name"
  cat "$logs/$name.log"
done
[ ${#failed[@]} -eq 0 ]
