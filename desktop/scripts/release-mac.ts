// Runs ON THE MAC (infra/src/release/desktop.ts runs it over ssh): builds
// Throne for Apple silicon and Intel in one app, signs it with the Developer
// ID, notarizes and staples it, does the same for its DMG, and signs the
// update archive.
//
//   bun scripts/release-mac.ts <version>      (from desktop/)
//
// Writes dist/Throne-<version>.dmg, dist/Throne.app.tar.gz and its .sig.
//
// The identity goes into a keychain made for this run and notarization uses
// an App Store Connect API key, so the login keychain is never needed and it
// works over ssh. Secrets come from fnox by name:
//   RECAP_SIGN_P12_B64, RECAP_SIGN_P12_PASSWORD   the Developer ID .p12 (base64) and its password
//   RECAP_ASC_KEY_ID, RECAP_ASC_ISSUER_ID, RECAP_ASC_KEY_P8   the notary API key
//   THRONE_DESKTOP_UPDATER_KEY, THRONE_DESKTOP_UPDATER_PASSWORD   the updater's signing key
// The certificate and the notary key are Recap's (the same team).
import { randomBytes } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { $ } from "bun"

const desktop = resolve(import.meta.dir, "..")
$.cwd(desktop)
process.chdir(desktop)

const version = process.argv[2]
if (!version) {
  console.error("usage: bun scripts/release-mac.ts <version>")
  process.exit(2)
}
const want = (await Bun.file("../package.json").json()).version
if (version !== want) {
  console.error(`package.json says ${want}, not ${version}`)
  process.exit(1)
}

const fnox = async (name: string) => (await $`fnox get ${name}`.text()).trim()

const work = mkdtempSync(join(tmpdir(), "throne-release-"))
const keychain = `${process.env.HOME}/Library/Keychains/throne-tauri-release-${process.pid}.keychain-db`
const original = (await $`security list-keychains -d user`.text())
  .split("\n")
  .map((line) => line.trim().replaceAll('"', ""))
  .filter(Boolean)
const cleanup = () => {
  Bun.spawnSync(["security", "list-keychains", "-d", "user", "-s", ...original], {
    stdout: "ignore",
    stderr: "ignore",
  })
  Bun.spawnSync(["security", "delete-keychain", keychain], { stdout: "ignore", stderr: "ignore" })
  rmSync(work, { recursive: true, force: true })
}
process.on("exit", cleanup)
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => process.exit(130))

try {
  // 1. The Developer ID identity, in a keychain that exists for this run only.
  const password = randomBytes(20).toString("hex")
  writeFileSync(join(work, "id.p12"), Buffer.from(await fnox("RECAP_SIGN_P12_B64"), "base64"), {
    mode: 0o600,
  })
  await $`security create-keychain -p ${password} ${keychain}`
  await $`security set-keychain-settings -lut 21600 ${keychain}`
  await $`security unlock-keychain -p ${password} ${keychain}`
  const p12Password = await fnox("RECAP_SIGN_P12_PASSWORD")
  await $`security import ${join(work, "id.p12")} -k ${keychain} -P ${p12Password} -T /usr/bin/codesign -T /usr/bin/security`.quiet()
  await $`security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${password} ${keychain}`.quiet()
  await $`security list-keychains -d user -s ${keychain} ${original}`
  const identity = (await $`security find-identity -v -p codesigning ${keychain}`.text()).match(
    /"(Developer ID Application: [^"]*)"/,
  )?.[1]
  if (!identity) throw new Error("no Developer ID Application identity in RECAP_SIGN_P12_B64")

  // 2. The notary key, and the updater's key when there is one.
  const p8 = join(work, "AuthKey.p8")
  writeFileSync(p8, await fnox("RECAP_ASC_KEY_P8"), { mode: 0o600 })
  const env: Record<string, string> = {
    APPLE_SIGNING_IDENTITY: identity,
    APPLE_API_KEY: await fnox("RECAP_ASC_KEY_ID"),
    APPLE_API_ISSUER: await fnox("RECAP_ASC_ISSUER_ID"),
    APPLE_API_KEY_PATH: p8,
  }
  // The version by value: Cargo judges package.json by its time, which rsync
  // carries over from another checkout, and could reuse the last release's build.
  const config: Array<string> = ["--config", JSON.stringify({ version })]
  const updater = await $`fnox get THRONE_DESKTOP_UPDATER_KEY`.nothrow().quiet()
  if (updater.exitCode === 0 && updater.text().trim() !== "") {
    env.TAURI_SIGNING_PRIVATE_KEY = updater.text().trim()
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = await fnox("THRONE_DESKTOP_UPDATER_PASSWORD")
  } else {
    console.error("no THRONE_DESKTOP_UPDATER_KEY in fnox: building without the update archive")
    config.push("--config", "tauri.no-updater.conf.json")
  }
  Object.assign(process.env, env)

  // 3. Build both architectures into one app; Tauri signs it (hardened
  //    runtime), notarizes it and staples the ticket.
  const bundle = "src-tauri/target/universal-apple-darwin/release/bundle"
  // An earlier release's DMG and update archive stay in the target folder;
  // none of them may be taken for this one's.
  rmSync(`${bundle}/dmg`, { recursive: true, force: true })
  rmSync(`${bundle}/macos`, { recursive: true, force: true })
  await $`cargo tauri build --target universal-apple-darwin --bundles app,dmg ${config}`
    .cwd(`${desktop}/src-tauri`)
    .env(process.env)
  const app = `${bundle}/macos/Throne.app`
  await $`xcrun stapler validate ${app}`
  // An app that thinks it is older than its release reinstalls it at every launch.
  const says = (await $`${app}/Contents/MacOS/throne-desktop --version`.text()).trim()
  if (says !== version) throw new Error(`the built app says it is ${says}, not ${version}`)

  // 4. The DMG: signed, notarized and stapled too, so it opens without a warning.
  mkdirSync("dist", { recursive: true })
  for (const name of readdirSync("dist"))
    if (name.endsWith(".dmg") || name === "Throne.app.tar.gz" || name === "Throne.app.tar.gz.sig")
      rmSync(join("dist", name), { force: true })
  const dmg = `dist/Throne-${version}.dmg`
  const built = readdirSync(`${bundle}/dmg`).find(
    (name) => name.startsWith(`Throne_${version}_`) && name.endsWith(".dmg"),
  )
  if (!built) throw new Error(`no Throne_${version}_*.dmg in ${bundle}/dmg`)
  copyFileSync(`${bundle}/dmg/${built}`, dmg)
  // Tauri signs the DMG too; sign it again so the copy is ours to notarize.
  await $`codesign --force --sign ${identity} --keychain ${keychain} --timestamp ${dmg}`
  await $`xcrun notarytool submit ${dmg} --key ${p8} --key-id ${env.APPLE_API_KEY} --issuer ${env.APPLE_API_ISSUER} --wait`
  await $`xcrun stapler staple ${dmg}`
  await $`spctl --assess --type open --context context:primary-signature -v ${dmg}`
  await $`spctl --assess --type execute -v ${app}`

  // 5. The update archive the updater downloads, and its signature.
  if (existsSync(`${bundle}/macos/Throne.app.tar.gz`)) {
    copyFileSync(`${bundle}/macos/Throne.app.tar.gz`, "dist/Throne.app.tar.gz")
    copyFileSync(`${bundle}/macos/Throne.app.tar.gz.sig`, "dist/Throne.app.tar.gz.sig")
  }
  console.log(`released ${dmg} (${identity})`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
