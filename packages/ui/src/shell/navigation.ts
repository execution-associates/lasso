import { Mount } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"
import { AppRoute, type Place, placeOf } from "../routes.ts"

// Follow the phone tabs left to right. A detail opens one step beyond its
// list, so Back moves in the opposite direction.
const position = {
  now: 0,
  bots: 1,
  bot: 2,
  agents: 3,
  agent: 4,
  parked: 4,
  docs: 5,
  doc: 6,
  plan: 7,
  review: 8,
  area: 8,
  project: 9,
  task: 10,
  jobs: 11,
  webhooks: 11,
  job: 12,
  jobNew: 12,
  run: 13,
  log: 14,
  settings: 15,
} satisfies Record<Place["kind"], number>

/** Animate the existing viewport, without remounting its terminal or taking
 * snapshots of a running session. Only a change of destination triggers it. */
export const PageMotion = Mount.makeStream(
  "PageMotion",
  { args: { destination: Schema.String, position: Schema.Number } },
  (node: HTMLElement, initial, changes) => {
    let last = initial
    let motion: Animation | undefined
    return changes.pipe(
      Stream.tap((next) =>
        Effect.sync(() => {
          if (next.destination === last.destination) return
          const direction = Math.sign(next.position - last.position)
          const settings =
            (next.position === position.settings) !== (last.position === position.settings)
          last = next
          motion?.cancel()
          if (
            !node.animate ||
            !window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches
          )
            return
          const phone = window.matchMedia("(width < 860px)").matches
          if (settings) {
            // Settings rises from the gear. On return, the workspace comes back
            // into focus. Switching between settings sections stays a short fade.
            const origin = phone ? "90% 100%" : "0% 100%"
            motion = node.animate(
              [
                {
                  opacity: 0.35,
                  transformOrigin: origin,
                  transform:
                    direction > 0
                      ? "translateY(14px) scale(0.985)"
                      : "translateY(-8px) scale(1.008)",
                },
                { opacity: 1, transformOrigin: origin, transform: "none" },
              ],
              { duration: direction > 0 ? 240 : 190, easing: "cubic-bezier(0.18, 0.84, 0.24, 1)" },
            )
            return
          }
          const offset = phone ? direction * 12 : 0
          motion = node.animate(
            [
              { opacity: 0.76, translate: `${offset}px 0` },
              { opacity: 1, translate: "0 0" },
            ],
            { duration: offset ? 190 : 130, easing: "cubic-bezier(0.18, 0.84, 0.24, 1)" },
          )
        }),
      ),
      Stream.drain,
      Stream.ensuring(Effect.sync(() => motion?.cancel())),
    )
  },
)

export const pageMotion = (route: AppRoute) => {
  const place = placeOf(route)
  return PageMotion({
    // A row of Settings opens where it is: only another section is somewhere else.
    destination:
      place.kind === "settings" ? `/settings/${place.section ?? ""}` : AppRoute.print(route),
    position: position[place.kind],
  })
}
