// Alchemy for this checkout's isb sandbox (the stack's `sandbox` target, the
// Lasso.IsbSandbox resource): made, or reused as it is, and readied for the
// installs, checks, tests and builds that run in it. Runs on the host.
//
//   bun infra/sandbox.ts            make or ready it        (bun run setup)
//   bun infra/sandbox.ts plan       what that would do
//   bun infra/sandbox.ts destroy    remove it, by its exact name
//
// Its state is this checkout's own, in its git directory, so it goes with the
// checkout.
//
// A claude.ai cloud session is the sandbox itself: only the readying runs
// (src/ready.ts), with no Alchemy.
import { join } from "node:path"
import { attempt, cloud, fail, main, root } from "./src/checkout.ts"
import { lock } from "./src/lock.ts"
import { ready } from "./src/ready.ts"
import { alchemy } from "./src/stage.ts"

main(async () => {
  const action = (process.argv[2] ?? "deploy") as "deploy" | "plan" | "destroy"
  if (action !== "deploy" && action !== "plan" && action !== "destroy")
    fail("usage: bun infra/sandbox.ts [plan|destroy]", 2)
  if (cloud()) {
    if (action !== "deploy")
      fail(`setup ${action}: there is no sandbox in a claude.ai cloud session`)
    await ready(root)
    return 0
  }
  const gitDir =
    attempt(["git", "rev-parse", "--absolute-git-dir"]) ?? fail("not in a git checkout")
  const dir = join(gitDir, "lasso-infra")
  lock(`${dir}.lock`, () =>
    console.error("sandbox: another run for this checkout is going; waiting for it"),
  )
  return alchemy({ target: "sandbox", stage: "sandbox", dir, action, yes: true, checkout: root })
})
