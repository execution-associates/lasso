// Alchemy for throne's machine (the stack's `host` target): it reaches the
// machine throne runs on over ssh, with sudo where root is needed, so it runs
// on the host and never in a sandbox (infra/src/stage.ts says how).
//
//   bun infra/host.ts plan                     (bun run plan)
//   bun infra/host.ts deploy [--yes]           (bun run deploy, deploy:yes)
//
// What it installs is this checkout's dist/ and mod/, built beforehand
// (infra/deploy.ts builds and then deploys), and never a throne older than the
// one the machine runs (THRONE_DEPLOY_ALLOW_DOWNGRADE=1 does anyway). This
// install's settings come from deploy.env; see deploy.env.example. op://
// references in it are resolved with `op run`. --yes, CI=true or
// THRONE_DEPLOY_YES=1 approves the plan up front. One run at a time on this
// host, plans too (the deploy lock): every checkout stages into the same folder.
import { join } from "node:path"
import { attempt, fail, main, notInCloud, output, root } from "./src/checkout.ts"
import { loadDeployEnv, need } from "./src/deploy-env.ts"
import { deployLock } from "./src/lock.ts"
import { alchemy, stageDir } from "./src/stage.ts"
import { FORMER_NAME, keepFormerInstall } from "./src/former-name.ts"

/**
 * Never an older throne over a newer one, on the machine the stack deploys to.
 * The version deployed is the commit's (no binary from the sandbox runs here);
 * the one installed, what the machine's own throne says. A machine that cannot
 * be asked stops the deploy: it is never taken for one with nothing installed.
 * True when a newer throne is installed, and nothing may be.
 */
const newerInstalled = async (checkout: string): Promise<boolean> => {
  if (process.env.THRONE_DEPLOY_ALLOW_DOWNGRADE === "1") return false
  const home = process.env.HOME ?? ""
  const target = process.env.THRONE_HOST || "127.0.0.1"
  const key = (process.env.THRONE_SSH_KEY || join(home, ".ssh/alchemy_localhost")).replace(
    /^~(?=\/|$)/,
    home,
  )
  const dest =
    process.env.THRONE_INSTALL_DIR ||
    join(process.env.THRONE_HOST_HOME || home, ".local/share/throne")
  const user = process.env.THRONE_HOST_USER || (attempt(["id", "-un"]) ?? "")
  const version = JSON.parse(await output(["git", "show", "HEAD:package.json"], { cwd: checkout }))
    .version as string
  const quote = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`
  const installs = [
    `${dest}/throne`,
    join(process.env.THRONE_HOST_HOME || home, `.local/share/${FORMER_NAME}`, FORMER_NAME),
  ].map(quote)
  const ran = Bun.spawnSync(
    [
      "ssh",
      "-o",
      "BatchMode=yes",
      "-o",
      "IdentitiesOnly=yes",
      "-i",
      key,
      ...(process.env.THRONE_SSH_PORT ? ["-p", process.env.THRONE_SSH_PORT] : []),
      `${user}@${target}`,
      `for one in ${installs.join(" ")}; do if [ -x "$one" ]; then exec "$one" --version; fi; done; echo none`,
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "inherit" },
  )
  if (ran.exitCode !== 0)
    fail(`deploy: could not ask ${target} which throne it runs; nothing was deployed`)
  const installed = ran.stdout.toString().trim()
  if (installed === "none" || installed === version) return false
  const newer = Bun.semver.order(installed, version) > 0
  if (newer)
    console.error(
      `deploy: NOT INSTALLED: throne ${installed} is installed on ${target}, newer than ${version} (THRONE_DEPLOY_ALLOW_DOWNGRADE=1 installs it anyway)`,
    )
  return newer
}

/** Plans or deploys throne's machine from `checkout`; Alchemy's status. */
export const host = async (
  action: "plan" | "deploy",
  options: { readonly yes?: boolean; readonly checkout?: string } = {},
): Promise<number> => {
  notInCloud(action, "ssh to the machine throne runs on and its secrets")
  const checkout = options.checkout ?? root
  loadDeployEnv(checkout)
  need(
    "THRONE_DOMAIN",
    "CLOUDFLARE_ZONE_ID",
    "CLOUDFLARE_TUNNEL_ID",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "ALCHEMY_STATE_PASSPHRASE",
    "THRONE_ENV_KEYS",
  )
  deployLock()
  if (action === "deploy" && (await newerInstalled(checkout))) return 0
  keepFormerInstall(stageDir("host"), process.env.ALCHEMY_STAGE || "prod")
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
