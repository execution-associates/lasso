// The Mac the desktop and iPhone apps are built on, as the tools run on titan
// reach it: which Mac, which folder there, how the app's sources are copied to
// it, and the lock that keeps one Mac build at a time. The folder there
// mirrors the repository's shape (package.json for the version, desktop/ or
// mobile/ for the app).
import { spawnSync } from "node:child_process"
import { hostname } from "node:os"
import { must } from "./checkout.ts"

export const MAC = process.env.LASSO_MAC || "minime"

export type App = "desktop" | "mobile"

/** On the external drive: the Mac's own disk is small (cargo targets, archives and derived data are big). */
export const remoteDir = (app: App): string =>
  app === "desktop"
    ? process.env.LASSO_MAC_DIR || "/Volumes/External/minime/src/lasso-tauri"
    : process.env.LASSO_MOBILE_MAC_DIR || "/Volumes/External/minime/src/lasso-mobile"

/**
 * What a non-login ssh shell on the Mac lacks: rustup's cargo, bun (from
 * ~/.bun, as new as the lockfile needs), Homebrew's gh and fnox, mise's shims.
 * The iPhone app also names the Xcode to build with: xcode-select there
 * points at the Command Line Tools, which cannot build for iOS, and is never
 * changed.
 */
export const macEnv = (app: App): string =>
  app === "desktop"
    ? 'export PATH="$HOME/.cargo/bin:$HOME/.bun/bin:/opt/homebrew/bin:$HOME/.local/share/mise/shims:$PATH"'
    : `export PATH="$HOME/.bun/bin:/opt/homebrew/bin:$HOME/.local/share/mise/shims:$PATH"
export DEVELOPER_DIR="\${DEVELOPER_DIR:-$(ls -d /Volumes/External/Applications/Xcode*.app /Applications/Xcode*.app 2>/dev/null | sort -V | tail -1)/Contents/Developer}"`

export const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/** Runs a command line on the Mac, with this process's terminal; its exit status. */
export const ssh = async (script: string, stdin?: string | Uint8Array): Promise<number> => {
  const child = Bun.spawn(["ssh", MAC, script], {
    stdin:
      stdin === undefined
        ? "ignore"
        : new Blob([typeof stdin === "string" ? stdin : new Uint8Array(stdin)]),
    stdout: "inherit",
    stderr: "inherit",
  })
  return await child.exited
}

const sshSync = (script: string) =>
  spawnSync("ssh", [MAC, script], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" })

/** Copies `app`'s sources and package.json to the Mac; what is made there stays. */
export const syncMac = async (root: string, app: App): Promise<void> => {
  const remote = remoteDir(app)
  await must(["ssh", MAC, `mkdir -p ${quote(remote)}`], { stdin: "ignore" })
  const excludes =
    app === "desktop"
      ? ["/desktop/src-tauri/target/", "/desktop/src-tauri/gen/"]
      : [
          "/mobile/node_modules/",
          "/mobile/ios/App/App/public/",
          "/mobile/ios/App/CapApp-SPM/symlinks/",
          "/mobile/ios/DerivedData/",
          "/mobile/build/",
          "/mobile/dist/",
        ]
  await must(
    [
      "rsync",
      "-a",
      "--delete",
      ...excludes.flatMap((path) => ["--exclude", path]),
      "--include",
      "/package.json",
      "--include",
      `/${app}/***`,
      "--exclude",
      "*",
      `${root}/`,
      `${MAC}:${remote}/`,
    ],
    { stdin: "ignore" },
  )
}

let held: string | undefined
const letGo = () => {
  if (held === undefined) return
  sshSync(`rm -rf ${quote(held)}`)
  held = undefined
}
let watching = false
const watch = () => {
  if (watching) return
  watching = true
  process.on("exit", letGo)
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => {
      letGo()
      process.exit(130)
    })
}

/**
 * One Mac build at a time: every run shares the folder there, and a second
 * run's rsync --delete and cleanup remove the first one's DMG mid-notarization.
 * Waits up to an hour for the holder; a lock older than 90 minutes is a run
 * that died. The lock goes at macUnlock or when this process ends.
 */
export const macLock = async (app: App = "desktop"): Promise<void> => {
  const remote = remoteDir(app)
  const lock = `${remote}.lock`
  const parent = remote.slice(0, remote.lastIndexOf("/"))
  // Missing means the external drive is not mounted, which waiting does not fix.
  if (sshSync(`test -d ${quote(parent)}`).status !== 0)
    throw new Error(`${MAC}: ${parent} is missing (or ${MAC} is unreachable)`)
  for (let i = 0; i < 120; i++) {
    const made = sshSync(`mkdir ${quote(lock)} 2>/dev/null`)
    if (made.status === 0) {
      held = lock
      watch()
      sshSync(
        `echo ${quote(`host=${hostname()} pid=${process.pid} started=`)}$(date +%s) >${quote(`${lock}/owner`)}`,
      )
      return
    }
    if (made.status === 255) throw new Error(`cannot reach ${MAC}`)
    sshSync(`find ${quote(lock)} -maxdepth 0 -mmin +90 -exec rm -rf {} + 2>/dev/null; true`)
    const owner = sshSync(`cat ${quote(`${lock}/owner`)} 2>/dev/null`).stdout?.trim() ?? ""
    console.error(`another Mac build holds ${MAC}:${lock} (${owner}): waiting`)
    await Bun.sleep(30_000)
  }
  throw new Error("the Mac build lock was held for an hour: giving up")
}

/** Lets go of the Mac once its files are back here, so waiting on GitHub does not hold up the next Mac build. */
export const macUnlock = (): void => letGo()
