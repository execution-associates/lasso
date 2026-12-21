// Alchemy for lasso's machine (the stack's `host` target): it reaches the
// machine lasso runs on over ssh, with sudo where root is needed, so it runs
// on the host and never in a sandbox (infra/src/stage.ts says how).
//
//   bun infra/host.ts plan                     (mise run plan)
//   bun infra/host.ts deploy [--yes]           (mise run deploy, deploy:yes)
//
// What it installs is this checkout's dist/ and mod/, built beforehand
// (infra/deploy.ts builds and then deploys), and never a lasso older than the
// one the machine runs (LASSO_DEPLOY_ALLOW_DOWNGRADE=1 does anyway). This
// install's settings come from deploy.env; see deploy.env.example. op://
// references in it are resolved with `op run`. --yes, CI=true or
// LASSO_DEPLOY_YES=1 approves the plan up front. One run at a time on this
// host, plans too (the deploy lock): every checkout stages into the same folder.
import { join } from "node:path"
import { attempt, fail, main, output, root } from "./src/checkout.ts"
import { loadDeployEnv, need } from "./src/deploy-env.ts"
import { deployLock } from "./src/lock.ts"
import { alchemy, stageDir } from "./src/stage.ts"

/**
 * Never an older lasso over a newer one, on the machine the stack deploys to.
 * The version deployed is the commit's (no binary from the sandbox runs here);
 * the one installed, what the machine's own lasso says. A machine that cannot
 * be asked stops the deploy: it is never taken for one with nothing installed.
 * True when a newer lasso is installed, and nothing may be.
 */
const newerInstalled = async (checkout: string): Promise<boolean> => {
  if (process.env.LASSO_DEPLOY_ALLOW_DOWNGRADE === "1") return false
  const home = process.env.HOME ?? ""
  const target = process.env.LASSO_HOST || "127.0.0.1"
  const key = (process.env.LASSO_SSH_KEY || join(home, ".ssh/alchemy_localhost")).replace(
    /^~(?=\/|$)/,
    home,
  )
  const dest =
    process.env.LASSO_INSTALL_DIR || join(process.env.LASSO_HOST_HOME || home, ".local/share/lasso")
  const user = process.env.LASSO_HOST_USER || (attempt(["id", "-un"]) ?? "")
  const version = JSON.parse(await output(["git", "show", "HEAD:package.json"], { cwd: checkout }))
    .version as string
  const quoted = `'${`${dest}/lasso`.replaceAll("'", `'\\''`)}'`
  const ran = Bun.spawnSync(
    [
      "ssh",
      "-o",
      "BatchMode=yes",
      "-o",
      "IdentitiesOnly=yes",
      "-i",
      key,
      ...(process.env.LASSO_SSH_PORT ? ["-p", process.env.LASSO_SSH_PORT] : []),
      `${user}@${target}`,
      `if [ -x ${quoted} ]; then ${quoted} --version; else echo none; fi`,
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "inherit" },
  )
  if (ran.exitCode !== 0)
    fail(`deploy: could not ask ${target} which lasso it runs; nothing was deployed`)
  const installed = ran.stdout.toString().trim()
  if (installed === "none" || installed === version) return false
  const newer = Bun.semver.order(installed, version) > 0
  if (newer)
    console.error(
      `deploy: NOT INSTALLED: lasso ${installed} is installed on ${target}, newer than ${version} (LASSO_DEPLOY_ALLOW_DOWNGRADE=1 installs it anyway)`,
    )
  return newer
}

/** Plans or deploys lasso's machine from `checkout`; Alchemy's status. */
export const host = async (
  action: "plan" | "deploy",
  options: { readonly yes?: boolean; readonly checkout?: string } = {},
): Promise<number> => {
  const checkout = options.checkout ?? root
  loadDeployEnv(checkout)
  need(
    "LASSO_DOMAIN",
    "CLOUDFLARE_ZONE_ID",
    "CLOUDFLARE_TUNNEL_ID",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "ALCHEMY_STATE_PASSPHRASE",
    "LASSO_ENV_KEYS",
  )
  deployLock()
  if (action === "deploy" && (await newerInstalled(checkout))) return 0
  return alchemy({
    target: "host",
    stage: process.env.ALCHEMY_STAGE || "prod",
    dir: stageDir("host"),
    action,
    yes: options.yes,
    checkout,
  })
}

if (import.meta.main)
  main(async () => {
    const [action, ...rest] = process.argv.slice(2)
    if (action !== "plan" && action !== "deploy")
      fail("usage: bun infra/host.ts plan | deploy [--yes]", 2)
    return host(action as "plan" | "deploy", { yes: rest.includes("--yes") || rest.includes("-y") })
  })
