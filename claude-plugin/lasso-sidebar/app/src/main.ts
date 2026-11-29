// The bundle's entry, what the mod calls: `start` mounts the sidebar on a
// fresh host, with lasso reached through the request function the mod gives.
import { Renderer } from "@effect/ui"
import { Effect, Fiber, Layer } from "effect"
import { fire, makeHost, makeRoot, type Wire } from "./host.ts"
import { layers, type Request } from "./lasso.ts"
import { Sidebar } from "./sidebar.ts"

export { fire }
export type { Request, Wire }

export const start = (request: Request, onCommit: (tree: Wire[]) => void, onError: (e: unknown) => void) => {
  const root = makeRoot()
  let mounted: { setProps: (p: { columns: number }) => void } | undefined
  let columns = 48
  const program = Effect.gen(function*() {
    mounted = yield* Renderer.mount(Sidebar, { columns }, root)
    return yield* Effect.never
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(Renderer.layer(makeHost(root, onCommit)), layers(request)))
  )
  // The untyped `h.el` vocabulary leaves the host marker as `any`.
  const fiber = Effect.runFork(program as Effect.Effect<never>)
  fiber.addObserver((exit) => {
    if (exit._tag === "Failure") onError(exit.cause)
  })
  return {
    // The pane's width, as the surface reports it on each draw.
    setColumns: (n: number) => {
      if (n === columns) return
      columns = n
      mounted?.setProps({ columns })
    },
    stop: () => void Effect.runFork(Fiber.interrupt(fiber))
  }
}
