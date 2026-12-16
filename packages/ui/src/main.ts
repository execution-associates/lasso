import "@xterm/xterm/css/xterm.css"
import "./app.css"
import "./fonts.css"
import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { isDesktop, linksToBrowser } from "./desktop.ts"
import { followGlass } from "./glass/follow.ts"
import { AppRoute } from "./routes.ts"
import { followDeploys } from "./shell/fresh.ts"
import { followKeyboard } from "./ui/keyboard.ts"
import { longPressMenus } from "./ui/longPress.ts"
import { focusUnderOutsidePress } from "./ui/pressThrough.ts"

/**
 * The ask a notification opened this page at (`/now?ask=…`, askLink): in the
 * Inbox's carousel on a desk (the desktop app, or Now wide enough for its two
 * columns), else in Now's own, on a phone.
 */
const openAsk = () => {
  const id = new URLSearchParams(location.search).get("ask")
  if (!id) return {}
  const desk = isDesktop() || matchMedia("(min-width: 1200px)").matches
  return { openAsk: { id, in: desk ? ("inbox" as const) : ("now" as const) } }
}

const props = Router.currentRoute(AppRoute).pipe(
  Effect.map((route) => ({ route, now: Date.now(), ...openAsk() })),
)

const Main = BrowserHost.mount(App, props, document.getElementById("app")!).pipe(
  Layer.provide(BrowserRouter.layer({ routes: AppRoute })),
)

focusUnderOutsidePress()
followKeyboard()
longPressMenus()
followDeploys()
followGlass()
linksToBrowser()
Layer.launch(Main).pipe(Effect.runFork)
