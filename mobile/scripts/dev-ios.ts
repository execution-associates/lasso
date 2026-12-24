// Builds Throne for the iOS Simulator on the Mac (Debug, unsigned), installs it
// on the Mac's own simulator for this app and opens it there, for trying a
// change. Run on titan:
//
//   bun mobile/scripts/dev-ios.ts          (mise run mobile:dev)
//   bun mobile/scripts/dev-ios.ts test     the UI tests (mobile/ios/UITests) against the installed app;
//                                          THRONE_TEST_SERVER=<address> also opens that throne (mise run dev serves one)
//
// THRONE_MAC picks the Mac (default minime); THRONE_MOBILE_MAC_DIR the folder there.
import { main, root } from "../../infra/src/checkout.ts"
import { macEnv, quote, remoteDir, ssh, syncMac } from "../../infra/src/mac.ts"

main(async () => {
  const what = process.argv[2] ?? "open"
  await syncMac(root, "mobile")
  return ssh(
    `${macEnv("mobile")}; set -euo pipefail; cd ${quote(`${remoteDir("mobile")}/mobile`)}; THRONE_TEST_SERVER=${quote(process.env.THRONE_TEST_SERVER ?? "")} bun scripts/simulator.ts ${quote(what)}`,
  )
})
