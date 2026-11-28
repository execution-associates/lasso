import { Fleet, type Terminal } from "@lasso/protocol"
import { Effect, Queue, Schema, Stream } from "effect"

export { Fleet, type Terminal }

const decodeFleet = Schema.decodeUnknownSync(Fleet)

/** The server's fleet, whole on every change, for as long as it is read. */
export const fleetChanges: Stream.Stream<Fleet> = Stream.callback<Fleet>(
  Effect.fnUntraced(function* (queue) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const source = new EventSource("/api/fleet")
        source.onmessage = (event) => {
          try {
            Queue.offerUnsafe(queue, decodeFleet(JSON.parse(event.data)))
          } catch {
            // A frame that does not decode is skipped; the next one is whole.
          }
        }
        return source
      }),
      (source) => Effect.sync(() => source.close()),
    )
  }),
)

/** What the dot beside a terminal says. */
export type Attention = "needs-you" | "working" | "done" | "error" | "quiet"

export const attention = (terminal: Terminal): Attention => {
  switch (terminal.status?.state) {
    case "blocked":
      return "needs-you"
    case "working":
      return "working"
    case "done":
      return "done"
    case "error":
      return "error"
    default:
      return "quiet"
  }
}

/** The project a terminal belongs to: its label, else its folder's name. */
export const projectOf = (terminal: Terminal): string =>
  terminal.labels["lasso.project"] ??
  terminal.cwd
    ?.split("/")
    .filter((part) => part !== "")
    .at(-1) ??
  "home"

export const titleOf = (terminal: Terminal): string =>
  terminal.name ?? (terminal.title !== "" ? terminal.title : (terminal.program ?? terminal.address))

export interface Project {
  readonly name: string
  readonly terminals: ReadonlyArray<Terminal>
}

export const byProject = (terminals: ReadonlyArray<Terminal>): ReadonlyArray<Project> => {
  const groups = new Map<string, Array<Terminal>>()
  for (const terminal of terminals) {
    if (!terminal.live) continue
    const name = projectOf(terminal)
    const group = groups.get(name)
    if (group) group.push(terminal)
    else groups.set(name, [terminal])
  }
  return [...groups].map(([name, list]) => ({ name, terminals: list }))
}
