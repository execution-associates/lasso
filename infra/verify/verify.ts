// The checks and the tests, in this checkout's sandbox, all at once
// (infra/verify/jobs.ts is the list). Runs on the host.
//
//   bun infra/verify/verify.ts [check|test|all]     (mise run check, test, verify)
//
// When all of them pass on a checkout with nothing uncommitted, the tree they
// passed on is stamped (infra/src/checkout.ts, `verified`), and infra/deploy.ts
// builds that tree without running them again.
import { writeFileSync } from "node:fs"
import { fail, isb, main, mustIsb, stampPath, tree } from "../src/checkout.ts"

main(async () => {
  const what = process.argv[2] ?? "all"
  if (!["check", "test", "all"].includes(what))
    fail("usage: bun infra/verify/verify.ts [check|test|all]", 2)
  const before = tree()
  await mustIsb(["up", "-d"], { quiet: true })
  const code = await isb([
    "exec",
    "dev",
    "--",
    "bash",
    "-lc",
    'bun infra/verify/jobs.ts "$1"',
    "verify",
    what,
  ])
  if (code !== 0) return code
  if (what === "all" && before !== undefined && tree() === before) {
    writeFileSync(stampPath(), `${before}\n`)
    console.log(`verified: tree ${before}`)
  }
  return 0
})
