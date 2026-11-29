import "./app.css"
import { Router } from "@effect/ui"
import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { hashHistory } from "./hashHistory.ts"
import { AppRoute } from "./routes.ts"

// The route lives in the fragment (`#/now`): the prototype is one static
// file, perhaps in a sandboxed frame. The real app mounts the same App with
// `BrowserRouter.layer({ routes: AppRoute })` and paths in the URL.
AppRoute.setBase("#")

const props = Router.currentRoute(AppRoute).pipe(
  Effect.map((route) => ({ route, now: Date.now() })),
)

const Main = BrowserHost.mount(App, props, document.getElementById("app")!).pipe(
  Layer.provide(
    Router.make({
      routes: AppRoute,
      history: hashHistory(window),
      onSettled: (settled) => {
        if (settled.scroll && !settled.quiet) window.scrollTo(0, 0)
      },
    }),
  ),
)

Layer.launch(Main).pipe(Effect.runFork)
