// Runs ON THE MAC (infra/src/release/ios.ts runs it over ssh): installs the
// Capacitor packages, copies the connect page into the iOS project, archives a
// Release build signed for the App Store, and uploads it to TestFlight.
//
//   bun scripts/release-ios.ts <version> <build> [--no-upload]     (from mobile/)
//
// Reads the signing keychain's password, one line, on stdin (ios.ts streams
// it from 1Password), so it is never an argument or in a file.
//
// Signing is manual, with what is already on the Mac (nothing here creates or
// changes a certificate, a profile or the keychain search list): the identity
// "Apple Distribution: Stephan Fitzpatrick (<team>)" in
// ~/Library/Keychains/throne-ios-signing.keychain-db, and the App Store
// profile "Lasso iOS App Store" for com.orangecountyai.Lasso.ios. The
// project's Release configuration names both (on the App target only: a
// setting on the xcodebuild command line would reach Capacitor's Swift
// packages too, which take no profile). The upload uses the App Store Connect
// API key from fnox (RECAP_ASC_KEY_ID, RECAP_ASC_ISSUER_ID, RECAP_ASC_KEY_P8),
// the key desktop/scripts/release-mac.ts notarizes with.
//
// Writes build/Throne.xcarchive and keeps xcodebuild's logs in build/logs.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { $ } from "bun"

const mobile = resolve(import.meta.dir, "..")
$.cwd(mobile)
process.chdir(mobile)

const usage = "usage: bun scripts/release-ios.ts <version> <build> [--no-upload]"
const [version, build, flag] = process.argv.slice(2)
if (!version || !build) {
  console.error(usage)
  process.exit(2)
}
const upload = flag !== "--no-upload"
const want = (await Bun.file("../package.json").json()).version
const stop = (message: string): never => {
  console.error(message)
  process.exit(1)
}
if (version !== want) stop(`package.json says ${want}, not ${version}`)
if (!/^[0-9]+$/.test(build)) stop(`the build number must be digits, not ${build}`)

const TEAM = (await Bun.file("ios/App/App.xcodeproj/project.pbxproj").text()).match(
  /DEVELOPMENT_TEAM = ([A-Z0-9]+);/,
)?.[1]
if (!TEAM) stop("no DEVELOPMENT_TEAM in ios/App/App.xcodeproj")
const BUNDLE_ID = "com.orangecountyai.Lasso.ios"
const IDENTITY = `Apple Distribution: Stephan Fitzpatrick (${TEAM})`
const KEYCHAIN = `${process.env.HOME}/Library/Keychains/throne-ios-signing.keychain-db`
const PROFILE_NAME = "Lasso iOS App Store"
const PROFILES = `${process.env.HOME}/Library/MobileDevice/Provisioning Profiles`

const out = join(mobile, "build")
const logs = join(out, "logs")
const archive = join(out, "Throne.xcarchive")
mkdirSync(logs, { recursive: true })
process.umask(0o077)
const work = mkdtempSync(join(out, ".release."))
process.on("exit", () => rmSync(work, { recursive: true, force: true }))
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => process.exit(130))

// xcodebuild with its whole log kept and the lines that matter shown. A log
// that somehow holds key material is deleted.
const xb = async (name: string, args: Array<string>) => {
  const log = join(logs, `${name}.log`)
  const ran = await $`xcodebuild ${args} &> ${log}`.nothrow()
  const text = await Bun.file(log).text()
  const seen = new Set<string>()
  const lines = text
    .split("\n")
    .filter((line) =>
      /error:|[Pp]rovisioning|agreement|\*\* [A-Z ]+ (SUCCEEDED|FAILED) \*\*|[Uu]pload/.test(line),
    )
    .filter((line) => !seen.has(line) && seen.add(line))
  for (const line of lines.slice(-40)) console.log(line)
  if (text.includes("PRIVATE KEY")) {
    rmSync(log, { force: true })
    console.error(`key material in ${log}: deleted`)
  }
  if (ran.exitCode !== 0)
    stop(`xcodebuild failed (${ran.exitCode}); the whole log is on the Mac: ${log}`)
}

// 1. The signing identity: its keychain locks on a logout or reboot.
const password = (await Bun.stdin.text()).split("\n")[0] ?? ""
if (!password) stop("no signing keychain password on stdin")
if (!(await Bun.file(KEYCHAIN).exists())) stop(`the signing keychain ${KEYCHAIN} is missing`)
if ((await $`security unlock-keychain -p ${password} ${KEYCHAIN}`.nothrow()).exitCode !== 0)
  stop("the signing keychain would not unlock (LASSO_IOS_SIGNING_KEYCHAIN in 1Password?)")
if (
  !(await $`security find-identity -v -p codesigning ${KEYCHAIN}`.text()).includes(`"${IDENTITY}"`)
)
  stop(`no valid "${IDENTITY}" in ${KEYCHAIN}`)

// 2. The profile: App Store, this bundle, this certificate, not expired.
const certSha = (
  await $`security find-certificate -c ${IDENTITY} -p ${KEYCHAIN} | openssl x509 -noout -fingerprint -sha1`.text()
)
  .split("=")[1]!
  .trim()
  .replaceAll(":", "")
let found = ""
for (const name of readdirSync(PROFILES).filter((n) => n.endsWith(".mobileprovision"))) {
  const plist = join(work, "profile.plist")
  if (
    (await $`security cms -D -i ${join(PROFILES, name)} > ${plist}`.nothrow().quiet()).exitCode !==
    0
  )
    continue
  const profile = await $`/usr/libexec/PlistBuddy -c ${"Print :Name"} ${plist}`.nothrow().quiet()
  if (profile.text().trim() === PROFILE_NAME) {
    found = plist
    break
  }
}
if (!found) stop(`the profile "${PROFILE_NAME}" is not installed in ${PROFILES}`)
// plistlib reads the profile's dates and certificates as Python has always read them here.
const check = `
import datetime, hashlib, plistlib, sys
path, sha, appid = sys.argv[1:4]
p = plistlib.load(open(path, "rb"))
problems = []
if p.get("Entitlements", {}).get("application-identifier") != appid:
    problems.append(f"it is for {p.get('Entitlements', {}).get('application-identifier')}, not {appid}")
if p.get("ProvisionedDevices") or p.get("ProvisionsAllDevices"):
    problems.append("it is not an App Store profile")
if sha.upper() not in [hashlib.sha1(c).hexdigest().upper() for c in p.get("DeveloperCertificates", [])]:
    problems.append("it does not include the keychain's distribution certificate")
days = (p["ExpirationDate"] - datetime.datetime.utcnow()).days
if days < 0:
    problems.append("it has expired")
if problems:
    sys.exit("the profile is unusable: " + "; ".join(problems))
print(f"profile:  {p['Name']} ({p['UUID']}), expires in {days} days")
if days < 30:
    print(f"WARNING   the profile expires in {days} days: renew it (docs/development.md, The iPhone app)")
`
await $`/usr/bin/python3 -c ${check} ${found} ${certSha} ${`${TEAM}.${BUNDLE_ID}`}`

// 3. The web side: Capacitor's packages and the connect page in the project.
await $`bun install --frozen-lockfile`
await $`bunx cap sync ios`

// 4. The archive. Version and build number are the only settings given here.
rmSync(archive, { recursive: true, force: true })
console.log(`archiving Throne ${version} (${build})`)
await xb("archive", [
  "-project",
  "ios/App/App.xcodeproj",
  "-scheme",
  "App",
  "-configuration",
  "Release",
  "-destination",
  "generic/platform=iOS",
  "-derivedDataPath",
  join(out, "DerivedData"),
  "-archivePath",
  archive,
  `MARKETING_VERSION=${version}`,
  `CURRENT_PROJECT_VERSION=${build}`,
  "archive",
])
const app = join(archive, "Products/Applications/App.app")
const read = async (key: string) =>
  (await $`/usr/libexec/PlistBuddy -c ${`Print :${key}`} ${join(app, "Info.plist")}`.text()).trim()
const got = `${await read("CFBundleShortVersionString")} (${await read("CFBundleVersion")})`
if (got !== `${version} (${build})`) stop(`the archive is ${got}, not ${version} (${build})`)
await $`codesign --verify --strict ${app}`
const authority = (await $`codesign -dvv ${app} 2>&1`.nothrow().text())
  .split("\n")
  .find((line) => line.startsWith("Authority=Apple Distribution"))
console.log(`signed:   ${authority ?? ""}`)
console.log(`archived: Throne ${got} at ${archive}`)
if (!upload) process.exit(0)

// 5. Export and upload, with the API key in a mode-600 file for this run only.
const p8 = join(work, "AuthKey.p8")
writeFileSync(p8, await $`fnox get RECAP_ASC_KEY_P8`.text(), { mode: 0o600 })
if (!(await Bun.file(p8).text()).includes("BEGIN PRIVATE KEY"))
  stop("RECAP_ASC_KEY_P8 in fnox is not a PEM key")
const keyId = (await $`fnox get RECAP_ASC_KEY_ID`.text()).trim()
const issuer = (await $`fnox get RECAP_ASC_ISSUER_ID`.text()).trim()
writeFileSync(
  join(work, "ExportOptions.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>upload</string>
	<key>signingStyle</key><string>manual</string>
	<key>signingCertificate</key><string>Apple Distribution</string>
	<key>teamID</key><string>${TEAM}</string>
	<key>provisioningProfiles</key>
	<dict>
		<key>${BUNDLE_ID}</key><string>${PROFILE_NAME}</string>
	</dict>
	<key>uploadSymbols</key><true/>
	<key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
`,
)
await xb("upload", [
  "-exportArchive",
  "-archivePath",
  archive,
  "-exportOptionsPlist",
  join(work, "ExportOptions.plist"),
  "-exportPath",
  join(work, "export"),
  "-authenticationKeyPath",
  p8,
  "-authenticationKeyID",
  keyId,
  "-authenticationKeyIssuerID",
  issuer,
])
console.log(`uploaded: Throne ${got}`)
