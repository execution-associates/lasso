// Builds the desktop app on the Mac (a debug build, ad-hoc signed) and opens
// it there, for trying a change. Run on titan:
//
//   bun desktop/scripts/dev-mac.ts        (bun run desktop:dev)
//
// THRONE_MAC picks the Mac (default minime); THRONE_MAC_DIR the folder there.
import { main, notInCloud, root } from "../../infra/src/checkout.ts"
import { MAC, macEnv, macLock, quote, remoteDir, ssh, syncMac } from "../../infra/src/mac.ts"

main(async () => {
  notInCloud("desktop:dev", "ssh to the Mac (minime)")
  await macLock("desktop")
  await syncMac(root, "desktop")
  const code =
    await ssh(`${macEnv("desktop")}; set -e; cd ${quote(`${remoteDir("desktop")}/desktop/src-tauri`)}
  osascript -e 'quit app "Throne"' >/dev/null 2>&1 || true
  cargo tauri build --debug --bundles app --config tauri.no-updater.conf.json
  open target/debug/bundle/macos/Throne.app`)
  if (code !== 0) return code
  console.log(`Throne (debug) is open on ${MAC}`)
})
