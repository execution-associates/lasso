// Alchemy for this checkout's isb sandbox (the stack's `sandbox` target, the
// Lasso.IsbSandbox resource): made, or reused as it is, and readied for the
// installs, checks, tests and builds that run in it. Runs on the host.
//
//   bun infra/sandbox.ts            make or ready it        (mise run install)
//   bun infra/sandbox.ts plan       what that would do
//   bun infra/sandbox.ts destroy    remove it, by its exact name
//
// Its state is this checkout's own, in its git directory, so it goes with the
// checkout.
import { join } from "node:path"
import { attempt, fail, main, root } from "./src/checkout.ts"
import { lock } from "./src/lock.ts"
import { alchemy } from "./src/stage.ts"

main(async () => {
  const action = (process.argv[2] ?? "deploy") as "deploy" | "plan" | "destroy"
  if (action !== "deploy" && action !== "plan" && action !== "destroy")
    fail("usage: bun infra/sandbox.ts [plan|destroy]", 2)
  const gitDir =
    attempt(["git", "rev-parse", "--absolute-git-dir"]) ?? fail("not in a git checkout")
  const dir = join(gitDir, "lasso-infra")
  lock(`${dir}.lock`, () =>
    console.error("sandbox: another run for this checkout is going; waiting for it"),
  )
  return alchemy({ target: "sandbox", stage: "sandbox", dir, action, yes: true, checkout: root })
})
