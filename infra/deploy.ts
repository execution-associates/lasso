// Build throne in the sandbox, then deploy it with Alchemy (infra/host.ts,
// infra/alchemy.run.ts): the binaries and the mod into ~/.local/share/throne,
// /etc/throne.env, and the units, each restarted only when what it runs
// changed. The host runs only the compiled binary and the built UI.
//
//   bun infra/deploy.ts            build, then deploy      (bun run deploy:script)
//   bun infra/deploy.ts --plan     build, then show what a deploy would change
//   bun infra/deploy.ts --hotfix   priority install after targeted checks (wrap skill)
//
// The checks and tests run first, in the sandbox, unless `bun run verify`
// already passed on this very tree (its stamp).
import { fail, main, mustIsb, notInCloud, tree, verified } from "./src/checkout.ts"
import { deployLock } from "./src/lock.ts"
import { host } from "./host.ts"

// In the sandbox: the checks unless skipped, the UI, the binary with the UI in
// it, and the model gateway's bundle (its sum says whether the gateway changed).
const build = `
  set -e
  bun install --frozen-lockfile >/dev/null
  if [ "$1" != yes ]; then
    bun infra/verify/jobs.ts all
  else
    (cd packages/share && bun run build)
  fi
  (cd packages/ui && bunx vite build >/dev/null)
  mkdir -p dist
  cp packages/server/src/ui.generated.ts dist/ui.generated.ts.dev
  bun scripts/embed-ui.ts >/dev/null
  bun scripts/compile-server.ts dist/throne >/dev/null
  cp dist/ui.generated.ts.dev packages/server/src/ui.generated.ts
  bun build packages/server/src/llm-service.ts --target bun --outfile dist/llm-service.js >/dev/null
`

main(async () => {
  notInCloud("deploy:script", "ssh to the machine throne runs on and its secrets")
  const flag = process.argv.slice(2).join(" ")
  const action =
    flag === "" ? "deploy" : flag === "--plan" ? "plan" : flag === "--hotfix" ? "hotfix" : undefined
  if (action === undefined) fail("usage: bun infra/deploy.ts [--plan|--hotfix]", 2)

  let skip = false
  if (action === "hotfix") {
    if (tree() === undefined) fail("deploy: hotfix requires a clean committed tree")
    console.error("deploy: emergency hotfix, skipping full verification")
    skip = true
  } else if (await verified()) {
    skip = true
    console.error("deploy: this tree is verified, building without running its checks again")
  }

  await mustIsb(["up", "-d"], { quiet: true })
  await mustIsb(["exec", "dev", "--", "bash", "-lc", build, "deploy", skip ? "yes" : "no"])

  if (action === "plan") return host("plan")
  // One deploy at a time on this host, held through Alchemy's run. Alchemy
  // installs nothing older than what the machine runs (NOT INSTALLED): wraps
  // deploy outside the wrap lock, so an older release's deploy can come after
  // a newer one's.
  deployLock(action === "hotfix" ? "hotfix" : "normal")
  process.env.THRONE_DEPLOY_YES = "1"
  return host("deploy")
})
