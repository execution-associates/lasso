// Runs ON THE MAC (mobile/scripts/dev-ios.ts runs it over ssh): a Debug build
// for the Simulator, on this folder's own simulator.
//
//   bun scripts/simulator.ts open    build, install and open the app        (from mobile/)
//   bun scripts/simulator.ts test    build, install, then the UI tests (ios/UITests) with the software keyboard
//   bun scripts/simulator.ts clean   remove the build output and this folder's simulator
//
// THRONE_TEST_SERVER (an https or tailnet address the Mac reaches) lets the
// tests open a real throne; without it they cover the connect page only.
import { existsSync, mkdirSync, rmSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { $ } from "bun"

const mobile = resolve(import.meta.dir, "..")
$.cwd(mobile)
process.chdir(mobile)

const BUNDLE_ID = "com.orangecountyai.Lasso.ios"
const folder = basename(resolve(mobile, ".."))
// A simulator cannot read an app off a removable drive (macOS waits for a
// permission nobody can give), so its build always goes to the internal disk,
// about 0.3 GB, wherever THRONE_MOBILE_MAC_DIR points.
const DERIVED = `${process.env.HOME}/Library/Caches/throne-mobile/${folder}`
const OUT = join(mobile, "build/simulator")
const TOOLS = join(mobile, "build/tools")
const SIM_NAME = `throne-mobile (${folder})`
const XCODEGEN_VERSION = "2.46.0"
const XCODEGEN_SHA256 = "4d9e34b62172d645eed6457cac13fc222569974098ef4ee9c3368bedf0196806"
mkdirSync(OUT, { recursive: true })
mkdirSync(DERIVED, { recursive: true })

interface Device {
  readonly name: string
  readonly udid: string
  readonly deviceTypeIdentifier: string
}
const devices = async (available: boolean): Promise<Record<string, Array<Device>>> =>
  (await $`xcrun simctl list devices ${available ? ["available"] : []} -j`.json()).devices

// This folder's simulator, made on first use as the newest iPhone Pro the Mac
// has; simulators it did not make are never touched.
const sim = async (): Promise<string> => {
  const all = await devices(true)
  const mine = Object.values(all)
    .flat()
    .find((d) => d.name === SIM_NAME)
  if (mine) return mine.udid
  const phones = Object.entries(all).flatMap(([runtime, ds]) =>
    runtime.includes("iOS")
      ? ds.filter((d) => d.name.startsWith("iPhone")).map((d) => [runtime, d] as const)
      : [],
  )
  if (phones.length === 0) throw new Error("no available iPhone simulator")
  const pro = phones.filter(([, d]) => d.name.endsWith(" Pro"))
  const [runtime, device] = (pro.length > 0 ? pro : phones)
    .slice()
    .sort(([ra, da], [rb, db]) =>
      ra === rb ? da.name.localeCompare(db.name) : ra.localeCompare(rb),
    )
    .at(-1)!
  return (
    await $`xcrun simctl create ${SIM_NAME} ${device.deviceTypeIdentifier} ${runtime}`.text()
  ).trim()
}

const shown = (log: string, pattern: RegExp, last?: number) => {
  const seen = new Set<string>()
  const lines = Bun.spawnSync(["cat", log])
    .stdout.toString()
    .split("\n")
    .filter((line) => pattern.test(line) && !seen.has(line) && seen.add(line))
  for (const line of last ? lines.slice(-last) : lines) console.log(line)
}

// Signed ad hoc, so the app carries its entitlements (aps-environment): the
// simulator then hands it a real APNs token, as a phone does.
const build = async () => {
  await $`bun install --frozen-lockfile`.quiet()
  await $`bunx cap sync ios`.quiet()
  const log = join(OUT, "build.log")
  const ran =
    await $`xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator -destination ${"generic/platform=iOS Simulator"} -derivedDataPath ${DERIVED} CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= build &> ${log}`.nothrow()
  shown(log, /error:|warning: .*(deprecated|Sendable)|\*\* BUILD/, 40)
  if (ran.exitCode !== 0) {
    console.error(`the build failed; the whole log is on the Mac: ${log}`)
    process.exit(ran.exitCode)
  }
}

const boot = async (udid: string) => {
  await $`xcrun simctl boot ${udid}`.nothrow().quiet()
  await $`xcrun simctl bootstatus ${udid} -b`.quiet()
}

const install = async (): Promise<string> => {
  const udid = await sim()
  await boot(udid)
  await $`xcrun simctl install ${udid} ${join(DERIVED, "Build/Products/Debug-iphonesimulator/App.app")}`
  return udid
}

const xcodegen = async (args: Array<string>, cwd: string) => {
  const dir = join(TOOLS, `xcodegen-${XCODEGEN_VERSION}`)
  const bin = join(dir, "xcodegen/bin/xcodegen")
  if (!existsSync(bin)) {
    mkdirSync(dir, { recursive: true })
    const zip = `${dir}.zip`
    await $`curl -fsSL -o ${zip} ${`https://github.com/yonaskolb/XcodeGen/releases/download/${XCODEGEN_VERSION}/xcodegen.zip`}`
    const sum = (await $`shasum -a 256 ${zip}`.text()).split(" ")[0]
    if (sum !== XCODEGEN_SHA256) {
      rmSync(zip, { force: true })
      throw new Error("xcodegen.zip checksum mismatch")
    }
    await $`unzip -q ${zip} -d ${dir}`
    rmSync(zip, { force: true })
  }
  await $`${bin} ${args}`.cwd(cwd)
}

switch (process.argv[2] ?? "open") {
  case "open": {
    await build()
    const udid = await install()
    await $`xcrun simctl launch ${udid} ${BUNDLE_ID}`.quiet()
    await $`open ${`${process.env.DEVELOPER_DIR}/Applications/Simulator.app`} --args -CurrentDeviceUDID ${udid}`.nothrow()
    console.log(`Throne (debug) is open in the simulator "${SIM_NAME}"`)
    break
  }
  case "test": {
    await build()
    // The software keyboard appears only with the hardware keyboard disconnected.
    await $`defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false`
    // A fresh install: the tests start on the connect page, with nothing saved.
    const fresh = await sim()
    await boot(fresh)
    await $`xcrun simctl uninstall ${fresh} ${BUNDLE_ID}`.nothrow().quiet()
    const udid = await install()
    await xcodegen(["generate", "--quiet"], join(mobile, "ios/UITests"))
    const log = join(OUT, "test.log")
    // TEST_RUNNER_<NAME> reaches the test process as <NAME>.
    const ran =
      await $`xcodebuild test -project ios/UITests/UITests.xcodeproj -scheme ThroneUITests -destination ${`id=${udid}`} -derivedDataPath ${join(DERIVED, "tests")} -test-timeouts-enabled YES -default-test-execution-time-allowance 180 &> ${log}`
        .env({
          ...process.env,
          TEST_RUNNER_APP_BUNDLE_ID: BUNDLE_ID,
          TEST_RUNNER_THRONE_TEST_SERVER: process.env.THRONE_TEST_SERVER ?? "",
        })
        .nothrow()
    Bun.spawnSync(
      ["grep", "-E", "FRAMES|error:|Test Case .*(passed|failed|skipped)|\\*\\* TEST", log],
      {
        stdout: "inherit",
      },
    )
    if (ran.exitCode !== 0) console.error(`the tests failed; the whole log is on the Mac: ${log}`)
    process.exit(ran.exitCode)
  }
  case "clean": {
    rmSync(DERIVED, { recursive: true, force: true })
    rmSync(OUT, { recursive: true, force: true })
    const mine = Object.values(await devices(false))
      .flat()
      .find((d) => d.name === SIM_NAME)
    if (mine) {
      await $`xcrun simctl shutdown ${mine.udid}`.nothrow().quiet()
      await $`xcrun simctl delete ${mine.udid}`
    }
    break
  }
  default:
    console.error("usage: bun scripts/simulator.ts open | test | clean")
    process.exit(2)
}
