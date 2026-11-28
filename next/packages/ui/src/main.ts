import "@xterm/xterm/css/xterm.css"
import "./app.css"
import "./lasso.css"
import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { AppRoute } from "./routes.ts"

const props = Router.currentRoute(AppRoute).pipe(
  Effect.map((route) => ({ route, now: Date.now() })),
)

const Main = BrowserHost.mount(App, props, document.getElementById("app")!).pipe(
  Layer.provide(BrowserRouter.layer({ routes: AppRoute })),
)

Layer.launch(Main).pipe(Effect.runFork)
