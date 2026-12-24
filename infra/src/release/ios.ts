// The iPhone app's build, run from titan: the sources go to the Mac, which
// archives a Release build signed for the App Store and uploads it to
// TestFlight (mobile/scripts/release-ios.ts, over ssh); then Apple processes
// it. No runner on the Mac listens to GitHub, as for the desktop app.
import { join } from "node:path"
import { MAC, macEnv, quote, remoteDir, ssh, syncMac } from "../mac.ts"

export const BUNDLE_ID = "com.orangecountyai.Lasso.ios"
/**
 * The 1Password item holding the signing keychain's password and the App Store
 * Connect API key (the same key desktop/scripts/release-mac.ts notarizes with).
 */
export const ITEM = process.env.THRONE_ASC_ITEM || "op://titan/a6a2t5ez6pao5zzwmvbea4tbyu"

/** mobile/scripts/asc.py, read-only App Store Connect checks, with the API key from 1Password: its output and status. */
export const asc = (
  root: string,
  args: Array<string>,
): { readonly out: string; readonly code: number } => {
  const ran = Bun.spawnSync(
    ["op", "run", "--", "uv", "run", "--quiet", join(root, "mobile/scripts/asc.py"), ...args],
    {
      env: {
        ...process.env,
        ASC_KEY_ID: `${ITEM}/RECAP_ASC_KEY_ID`,
        ASC_ISSUER_ID: `${ITEM}/RECAP_ASC_ISSUER_ID`,
        ASC_KEY_P8: `${ITEM}/RECAP_ASC_KEY_P8`,
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  return { out: `${ran.stdout.toString()}${ran.stderr.toString()}`.trim(), code: ran.exitCode }
}

/** The newest build of marketing version <version> that Apple has processed, or undefined. */
export const processedBuild = (root: string, version: string): string | undefined => {
  const { out, code } = asc(root, ["version", BUNDLE_ID, version])
  if (code === 0) return out.match(/^OK (\d+) VALID/)?.[1]
  if (code === 22) return undefined
  throw new Error(`App Store Connect: ${out}`)
}

/** Waits until Apple has processed <build> (it may not list it at first) before TestFlight offers it to testers. */
export const waitFor = async (root: string, build: string): Promise<void> => {
  console.log(`waiting for App Store Connect to process ${build}`)
  for (let i = 0; i < 60; i++) {
    const { out } = asc(root, ["builds", BUNDLE_ID])
    const state = out.match(new RegExp(`(?:OK |; )${build} ([A-Z_]+)`))?.[1]
    if (state === "VALID") {
      console.log(`build ${build} is ready in TestFlight`)
      return
    }
    if (state === "INVALID" || state === "FAILED")
      throw new Error(`App Store Connect rejected ${build}: ${out}`)
    await Bun.sleep(30_000)
  }
  throw new Error(
    `${build} is still not processed after 30 minutes; check with: mise run mobile:release -- builds`,
  )
}

/** The build number of a new upload: the UTC time (YYYYMMDDHHMM), so every upload is new and higher. */
export const buildNumber = (): string =>
  process.env.THRONE_BUILD_NUMBER || new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12)

/** Builds, signs and (unless `upload` is false) uploads Throne <version> (<build>) from the Mac. */
export const buildIos = async (
  root: string,
  version: string,
  build: string,
  upload: boolean,
): Promise<void> => {
  const remote = remoteDir("mobile")
  await syncMac(root, "mobile")
  // The keychain's password goes over ssh's stdin, never on a command line;
  // fnox on the Mac decrypts the API key with the Mac's ssh key.
  const password = Bun.spawnSync(["op", "read", `${ITEM}/LASSO_IOS_SIGNING_KEYCHAIN`], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  })
  if (password.exitCode !== 0)
    throw new Error("could not read the signing keychain's password from 1Password")
  const code = await ssh(
    `set -o pipefail; ${macEnv("mobile")}; export FNOX_AGE_KEY_FILE=$HOME/.ssh/id_ed25519; cd ${quote(`${remote}/mobile`)} && bun scripts/release-ios.ts ${quote(version)} ${quote(build)}${upload ? "" : " --no-upload"}`,
    password.stdout,
  )
  if (code !== 0) throw new Error(`the iPhone build on ${MAC} failed (exit ${code})`)
}
