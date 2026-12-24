// throne's GitHub release, as the Mac app's resources read and change it with
// `gh`. The release workflow (.github/workflows/release.yml) creates release
// v<version> from its tag, with the Windows and Linux apps and a latest.json
// naming them, without marking it Latest; the Mac app is added from titan.
import { join } from "node:path"
import { attempt, must, output } from "../checkout.ts"
import { lock } from "../lock.ts"

export const REPO = "execution-associates/throne"

const gh = (args: Array<string>) => attempt(["gh", ...args, "--repo", REPO])

export const assets = (tag: string): Array<string> | undefined =>
  gh(["release", "view", tag, "--json", "assets", "-q", ".assets[].name"])
    ?.split("\n")
    .filter(Boolean)

export const latestJson = (tag: string): Record<string, any> | undefined => {
  const text = gh(["release", "download", tag, "--pattern", "latest.json", "--output", "-"])
  try {
    return text ? JSON.parse(text) : undefined
  } catch {
    return undefined
  }
}

/** What release v<version> lacks of the Mac app (its DMG under both names, its update archive, the Mac in latest.json); undefined when there is no such release. */
export const macMissing = (version: string): Array<string> | undefined => {
  const tag = `v${version}`
  const names = assets(tag)
  if (names === undefined) return undefined
  const missing = [
    `Throne-${version}.dmg`,
    "Throne.dmg",
    `Throne-${version}.app.tar.gz`,
    "latest.json",
  ].filter((name) => !names.includes(name))
  if (missing.length === 0) {
    const json = latestJson(tag)
    const platforms = json?.platforms ?? {}
    if (
      !(json?.version === version && "darwin-aarch64" in platforms && "darwin-x86_64" in platforms)
    )
      missing.push("the Mac in latest.json")
  }
  return missing
}

/** Fails unless release v<version> carries the Mac app. */
export const checkMac = (version: string): void => {
  const missing = macMissing(version)
  if (missing === undefined) throw new Error(`no release v${version} on ${REPO}`)
  if (missing.length > 0)
    throw new Error(
      `v${version} lacks the Mac app: ${missing.join(" ")} (mise run desktop:release -- ${version})`,
    )
  console.log(`v${version} carries the Mac app`)
}

/** Waits up to `minutes` for release v<version> to exist. */
export const waitForRelease = async (version: string, minutes = 20): Promise<void> => {
  for (let i = 0; i < minutes * 3; i++) {
    if (gh(["release", "view", `v${version}`]) !== undefined) return
    await Bun.sleep(20_000)
  }
  if (gh(["release", "view", `v${version}`]) === undefined)
    throw new Error(`no release v${version} on ${REPO} after ${minutes} minutes`)
}

/**
 * Attaches the Mac app in `dist` (desktop/dist, as the Mac build left it) to
 * release v<version>, and adds the Mac to the release's latest.json, which the
 * workflow's updater-json job wrote for Windows and Linux.
 */
export const attachMac = async (version: string, dist: string): Promise<void> => {
  const tag = `v${version}`
  await waitForRelease(version)
  const files = [join(dist, `Throne-${version}.dmg`), join(dist, "Throne.dmg")]
  // Links to the newest download under the former name still reach it.
  const formerDmg = join(dist, "Lasso.dmg") // former-name
  await Bun.write(formerDmg, Bun.file(join(dist, "Throne.dmg")))
  files.push(formerDmg)
  const archive = Bun.file(join(dist, "Throne.app.tar.gz"))
  if (await archive.exists()) {
    // Versioned, so an older release's latest.json still names its own archive.
    const versioned = join(dist, `Throne-${version}.app.tar.gz`)
    await Bun.write(versioned, archive)
    files.push(versioned)
    // The updater-json job writes latest.json once, after Windows and Linux are built: wait for it to name both.
    let latest: Record<string, any> | undefined
    for (let i = 0; i < 90; i++) {
      latest = latestJson(tag)
      if (
        latest &&
        "windows-x86_64" in (latest.platforms ?? {}) &&
        "linux-x86_64" in latest.platforms
      )
        break
      latest = undefined
      await Bun.sleep(20_000)
    }
    if (latest === undefined) {
      console.error("the release has no latest.json from the desktop job: writing the Mac's alone")
      latest = {
        version,
        notes: "",
        pub_date: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
        platforms: {},
      }
    }
    const url = `https://github.com/${REPO}/releases/download/${tag}/Throne-${version}.app.tar.gz`
    const signature = (await Bun.file(join(dist, "Throne.app.tar.gz.sig")).text()).trim()
    // One universal app: the same archive serves both Mac architectures.
    for (const platform of [
      "darwin-aarch64",
      "darwin-x86_64",
      "darwin-aarch64-app",
      "darwin-x86_64-app",
    ])
      latest.platforms[platform] = { signature, url }
    await Bun.write(join(dist, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`)
    files.push(join(dist, "latest.json"))
  } else {
    console.error("no update archive (no updater key on the Mac): latest.json left as it is")
  }
  await must(["gh", "release", "upload", tag, ...files, "--clobber", "--repo", REPO], {
    stdin: "ignore",
  })
  console.log(`attached to ${REPO} ${tag}`)
}

/**
 * Marks release v<version> as GitHub's Latest once every download the README
 * links to is attached, so releases/latest/download/<name> never 404s. A
 * release older than the current Latest is left alone. True when it is Latest.
 */
export const markLatest = async (version: string): Promise<boolean> => {
  const tag = `v${version}`
  const names = assets(tag)
  if (names === undefined) throw new Error(`no release ${tag} on ${REPO}`)
  const missing = [
    "Throne.dmg",
    "Throne-windows-x64-setup.exe",
    "Throne-linux-x86_64.AppImage",
    "Throne-linux-amd64.deb",
    "latest.json",
  ].filter((name) => !names.includes(name))
  if (missing.length === 0) {
    const json = latestJson(tag)
    const platforms = json?.platforms ?? {}
    if (
      !(
        json?.version === version &&
        ["darwin-aarch64", "windows-x86_64", "linux-x86_64"].every((p) => p in platforms)
      )
    )
      missing.push("every platform in latest.json")
  }
  if (missing.length > 0)
    throw new Error(`${tag} is not marked Latest: it lacks ${missing.join(" ")}`)

  // One at a time on this host, from the lookup to the edit: two wraps reading
  // the same Latest could otherwise mark the older one last.
  const state = process.env.XDG_STATE_HOME ?? join(process.env.HOME ?? "", ".local/state")
  lock(join(state, "lasso-mark-latest.lock"))
  // A failed lookup stops here: an empty answer would skip the check below and
  // could mark an older release over a newer one.
  const latest = gh(["release", "view", "--json", "tagName", "-q", ".tagName"])
  if (!latest) throw new Error(`could not read ${REPO}'s Latest release: run this again`)
  if (latest === tag) {
    console.log(`${tag} is Latest`)
    return true
  }
  if (Bun.semver.order(latest.replace(/^v/, ""), version) > 0) {
    console.log(`${latest} is Latest and newer than ${tag}: left as it is`)
    return false
  }
  await output(["gh", "release", "edit", tag, "--repo", REPO, "--latest"])
  console.log(`${tag} is Latest`)
  return true
}
