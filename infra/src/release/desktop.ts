// The Mac app's build, run from titan: the sources go to the Mac, which
// builds, signs and notarizes it (desktop/scripts/release-mac.ts, over ssh),
// and its DMG and update archive come back into desktop/dist. Only one run
// builds on the Mac at a time (macLock); another waits for it. No runner on
// the Mac listens to GitHub: throne's repo is public, and a fork's workflow
// must never reach a logged-in Mac.
import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { must, tree } from "../checkout.ts"
import { MAC, macEnv, macLock, macUnlock, quote, remoteDir, ssh, syncMac } from "../mac.ts"

/** Builds Throne <version> on the Mac into `root`/desktop/dist; that folder. */
/** The file in desktop/dist that names the tree a finished build came from. */
export const builtTree = ".built-tree"

export const buildMac = async (root: string, version: string): Promise<string> => {
  const remote = remoteDir("desktop")
  await macLock("desktop")
  await syncMac(root, "desktop")
  // fnox decrypts with the Mac's ssh key.
  const code = await ssh(
    `set -o pipefail; ${macEnv("desktop")}; export FNOX_AGE_KEY_FILE=$HOME/.ssh/id_ed25519; cd ${quote(`${remote}/desktop`)} && bun scripts/release-mac.ts ${quote(version)}`,
  )
  if (code !== 0) throw new Error(`the Mac build on ${MAC} failed (exit ${code})`)
  const dist = join(root, "desktop/dist")
  rmSync(dist, { recursive: true, force: true })
  mkdirSync(dist, { recursive: true })
  await must(["rsync", "-a", `${MAC}:${remote}/desktop/dist/`, `${dist}/`], { stdin: "ignore" })
  macUnlock()
  // The same DMG under a name without the version, so the download link the
  // README uses, releases/latest/download/Throne.dmg, always reaches the newest.
  await Bun.write(join(dist, "Throne.dmg"), Bun.file(join(dist, `Throne-${version}.dmg`)))
  // Written last: it says which tree this whole build came from (builtAlready).
  await Bun.write(join(dist, builtTree), tree(root) ?? "")
  console.log(`copied to ${dist}`)
  return dist
}
