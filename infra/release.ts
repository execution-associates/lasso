// Alchemy for throne's app releases, run on titan: the stack's `mac` target
// (the Mac app on GitHub release v<version>) and `ios` target (the iPhone app
// on TestFlight), both built on the Mac over ssh (infra/src/release/). Each is
// idempotent per version: running a published version again changes nothing,
// and one a run left half done is finished.
//
//   bun infra/release.ts mac [version]              build, sign and notarize on the Mac, attach to
//                                                   release v<version>, mark it Latest   (bun run desktop:release)
//   bun infra/release.ts mac [version] --plan       what that would do
//   bun infra/release.ts mac [version] --no-upload  only the build, into desktop/dist
//   bun infra/release.ts check-mac [version]        fails unless the release carries the Mac app
//   bun infra/release.ts mark-latest [version]      marks it Latest once every download is attached
//   bun infra/release.ts ios                        build, sign, upload to TestFlight and wait for
//                                                   Apple to process it                   (bun run mobile:release)
//   bun infra/release.ts ios --plan | --no-upload   what that would do | a signed archive only
//   bun infra/release.ts ios builds                 recent builds, their state, and which TestFlight groups have the newest
//   bun infra/release.ts ios wait <build>           wait until Apple has processed that build
//
// The version defaults to package.json's. The iPhone build number is the UTC
// time (YYYYMMDDHHMM), so every upload is new and higher (THRONE_BUILD_NUMBER
// overrides it, to retry within the same minute). The release workflow creates
// each GitHub release from its tag without marking it Latest; the Mac release
// waits for the release to exist, and for Windows and Linux to be named in
// latest.json (gh workflow run release.yml --ref v<version>).
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fail, main, notInCloud, root } from "./src/checkout.ts"
import { lock } from "./src/lock.ts"
import { buildMac } from "./src/release/desktop.ts"
import { checkMac, markLatest } from "./src/release/github.ts"
import { asc, BUNDLE_ID, buildIos, buildNumber, waitFor } from "./src/release/ios.ts"
import { alchemy, stageDir } from "./src/stage.ts"

const committed = (): string => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version

const stack = (target: "mac" | "ios", version: string, plan: boolean) => {
  const dir = stageDir(target)
  lock(`${dir}.lock`, () =>
    console.error(`release: another ${target} release is running; waiting for it`),
  )
  return alchemy({
    target,
    stage: target,
    dir,
    action: plan ? "plan" : "deploy",
    yes: true,
    checkout: root,
    env: { THRONE_RELEASE_VERSION: version },
  })
}

main(async () => {
  notInCloud("release", "ssh to the Mac (minime) and its signing keys")
  const [what, ...rest] = process.argv.slice(2)
  const flags = rest.filter((a) => a.startsWith("--"))
  const words = rest.filter((a) => !a.startsWith("--"))
  const version = words[0] ?? committed()
  switch (what) {
    case "mac":
      if (flags.includes("--no-upload")) {
        await buildMac(root, version)
        return 0
      }
      return stack("mac", version, flags.includes("--plan"))
    case "check-mac":
      checkMac(version)
      return 0
    case "mark-latest":
      await markLatest(version)
      return 0
    case "ios": {
      if (words[0] === "builds") {
        for (const args of [
          ["builds", BUNDLE_ID],
          ["groups", BUNDLE_ID],
        ])
          console.log(asc(root, args).out)
        return 0
      }
      if (words[0] === "wait") {
        await waitFor(root, words[1] ?? fail("usage: bun infra/release.ts ios wait <build>", 2))
        return 0
      }
      if (words.length > 0)
        fail("usage: bun infra/release.ts ios [--plan|--no-upload|builds|wait <build>]", 2)
      if (flags.includes("--no-upload")) {
        await buildIos(root, committed(), buildNumber(), false)
        return 0
      }
      return stack("ios", committed(), flags.includes("--plan"))
    }
    default:
      return fail(
        "usage: bun infra/release.ts mac|check-mac|mark-latest [version] | ios … (see its header)",
        2,
      )
  }
})
