import "@xterm/xterm/css/xterm.css"
import "./app.css"
import "./fonts.css"
import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { linksToBrowser } from "./desktop.ts"
import { followGlass } from "./glass/follow.ts"
import { AppRoute } from "./routes.ts"
import { followDeploys } from "./shell/fresh.ts"
import { followKeyboard } from "./ui/keyboard.ts"
import { longPressMenus } from "./ui/longPress.ts"
import { focusUnderOutsidePress } from "./ui/pressThrough.ts"

const props = Router.currentRoute(AppRoute).pipe(
  Effect.map((route) => ({ route, now: Date.now() })),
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
