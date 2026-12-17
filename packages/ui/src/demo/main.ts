// The demo's entry: mounts lasso's real app against an in-memory synthetic
// lasso (see mock.ts) at any static host path. The route lives in the URL
// fragment so every screen is reloadable from static hosting without a
// rewrite rule.
import "@xterm/xterm/css/xterm.css"
import "../app.css"
import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "../App.ts"
import { builtInThemes } from "../domain/themes.ts"
import { followGlass } from "../glass/follow.ts"
import { followKeyboard } from "../ui/keyboard.ts"
import { longPressMenus } from "../ui/longPress.ts"
import { focusUnderOutsidePress } from "../ui/pressThrough.ts"
import { AppRoute } from "../routes.ts"
import { installDemo } from "./mock.ts"

// The demo ships no wallpaper files: let every built-in theme paint its colour
// and texture instead of pointing at images the demo's host does not carry.
for (const theme of builtInThemes) {
  const writable = theme as unknown as { wallpapers: Array<unknown>; backdrop: string }
  writable.wallpapers = []
  writable.backdrop = "none"
}

installDemo()

const props = Router.currentRoute(AppRoute).pipe(
  Effect.map((route) => ({ route, now: Date.now() })),
)

const Main = BrowserHost.mount(App, props, document.getElementById("app")!).pipe(
  Layer.provide(BrowserRouter.layerHash({ routes: AppRoute })),
)

focusUnderOutsidePress()
followKeyboard()
longPressMenus()
followGlass()
Layer.launch(Main).pipe(Effect.runFork)
