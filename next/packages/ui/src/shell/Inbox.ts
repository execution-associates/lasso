// The Inbox, opened from the footer's tray: everything that needs the person
// (an agent's question or permission, a bot's ask), one card at a time, in
// Now's order. As in the current lasso's AsksDialog, a sideways swipe, the
// arrow keys or the buttons at the foot move one card; the cards are Now's
// own, so the digits, y and d answer the one on screen, and answering takes it
// out of the list, which brings the next one into its place. Esc closes.
import type { Html } from "@effect/ui/html"
import { idOf, waiting, type Waiting } from "../domain/fleet.ts"
import { Icon } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { AgentCard, AskCard } from "../now/Cards.ts"
import { Badge } from "../ui/Badge.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { Kicker } from "../ui/Kicker.ts"

/** How far a press must travel sideways, in px, to count as a swipe. */
export const swipeDistance = 48

/** A press that went far enough sideways, and more sideways than down: -1 back, 1 on, 0 neither. */
export const swipeOf = (from: { x: number; y: number }, to: { x: number; y: number }): number => {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (Math.abs(dx) < swipeDistance || Math.abs(dx) < Math.abs(dy) * 1.5) return 0
  return dx < 0 ? 1 : -1
}

const keyOf = (one: Waiting) =>
  one.kind === "agent" ? `agent:${idOf(one.terminal)}` : `ask:${one.ask.id}`

/** The footer's tray: the Inbox's door, with how many things wait. */
export const InboxButton = (h: Html.H<AppMessage>, count: number) =>
  h.button
    .class(
      "inbox-button relative gap-1 normal-case tracking-normal",
      buttonClass("quiet"),
      count > 0 ? "text-strong" : "text-muted",
    )
    .attr("type", "button")
    .attr("aria-label", count === 0 ? "Inbox: nothing waiting" : `Inbox: ${count} waiting`)
    .attr("title", "Inbox")
    .on("click", AppMessage.OpenedInbox())
    .children(
      Icon(h, "inbox"),
      count > 0 ? Badge(h, String(count), "accent", "inbox-count") : false,
    )

export const Inbox = (h: Html.H<AppMessage>, model: AppModel) => {
  const all = waiting(model.world)
  const count = all.length
  const at = Math.min(model.focusCard, Math.max(0, count - 1))
  const one = all[at]
  return h.dialog
    .class(
      "inbox dialog m-auto w-dialog max-w-full flex-col overflow-hidden border border-faint bg-surface-deep p-0 text-ink shadow-float open:flex",
      "backdrop:bg-surface-deep/70",
    )
    .attr("aria-labelledby", "inbox-title")
    .modal(true)
    .on("cancel", AppMessage.ClosedInbox())
    .children(
      h.div
        .class("inbox-head flex flex-none items-center gap-3 border-b border-line py-2 pl-4 pr-2")
        .children(
          h.h2
            .id("inbox-title")
            .class("min-w-0 flex-1")
            .children(Kicker(h, "Inbox", count)),
          count > 0 &&
            h.span
              .class("inbox-counter font-mono text-12 tabular text-muted")
              .attr("aria-live", "polite")
              .children(`${at + 1} of ${count}`),
          Button(h, { kind: "quiet", label: "Close", hook: "inbox-close" }).on(
            "click",
            AppMessage.ClosedInbox(),
          ),
        ),
      // The slide: a sideways press moves one card; a vertical one still scrolls the card.
      h.div
        .class(
          "inbox-slide flex min-h-0 flex-1 touch-pan-y flex-col overflow-y-auto p-4 select-none",
        )
        .on("pointerdown", ({ x, y }) => AppMessage.PressedInbox({ x, y }))
        .on("pointerup", ({ x, y }) => AppMessage.ReleasedInbox({ x, y }))
        .children(
          one === undefined
            ? h.div
                .class("inbox-empty flex flex-col items-center gap-3 py-8 text-center")
                .children(
                  h.p
                    .class("flex items-center gap-2 text-16 text-strong")
                    .children(Icon(h, "check"), "Nothing is waiting on you."),
                  h.p
                    .class("text-13 text-muted")
                    .children("Questions from agents and asks from bots land here."),
                )
            : h.div
                .key(keyOf(one))
                .class("inbox-card flex flex-col")
                .children(
                  one.kind === "agent"
                    ? AgentCard(h, model, one.terminal, true)
                    : AskCard(h, model, one.ask, true, true),
                ),
        ),
      count > 0 &&
        h.div
          .class(
            "inbox-foot grid flex-none grid-cols-3 items-center gap-3 border-t border-line px-2 py-1",
          )
          .children(
            h.div.class("flex items-center").children(
              h.button
                .class("inbox-prev", buttonClass("icon"))
                .attr("type", "button")
                .attr("aria-label", "Previous")
                .disabled(at === 0)
                .on("click", AppMessage.MovedInbox({ by: -1 }))
                .children(Icon(h, "left")),
            ),
            h.div.class("inbox-dots flex min-w-0 items-center justify-center gap-1").children(
              count <= 12 &&
                all.map((item, index) =>
                  h.button
                    .key(keyOf(item))
                    .class(
                      "inbox-dot size-mark cursor-pointer",
                      index === at ? "bg-strong" : "bg-badge hover:bg-muted",
                    )
                    .attr("type", "button")
                    .attr("aria-label", `Card ${index + 1}`)
                    .attr("aria-current", index === at ? "true" : undefined)
                    .on("click", AppMessage.WentInbox({ to: index })),
                ),
            ),
            h.div.class("flex items-center justify-end gap-2").children(
              h.span
                .class("inbox-keys font-mono text-11 text-muted max-md:hidden")
                .children("← → · 1-9 · y d · esc"),
              h.button
                .class("inbox-next", buttonClass("icon"))
                .attr("type", "button")
                .attr("aria-label", "Next")
                .disabled(at >= count - 1)
                .on("click", AppMessage.MovedInbox({ by: 1 }))
                .children(Icon(h, "chevron")),
            ),
          ),
    )
}
