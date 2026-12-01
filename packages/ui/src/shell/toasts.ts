// New asks as they arrive. One from the agent or bot on screen shows on its
// page when the page draws it: inline in its chat, or a bot's in its Threads
// sidebar. Any other, an agent's shown as its terminal included, raises a
// toast at the corner of the screen, whose Open shows the ask in the Inbox's
// carousel, on that agent's asks alone when an agent asked it.
import type { Html } from "@effect/ui/html"
import { type Ask, askerOf } from "../domain/chat.ts"
import { agentById } from "../domain/fleet.ts"
import { Icon } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, botViewOf, type Toast, viewOf } from "../model.ts"
import { placeOf } from "../routes.ts"
import { Button } from "../ui/Button.ts"

/** How long a toast stays while the page is in view. */
export const toastFor = "8 seconds"

/** How many toasts show at once: the newest. */
const shownToasts = 3

/** Asks open now that were not held before: what just arrived. */
export const freshAsks = (
  before: ReadonlyArray<Ask>,
  after: ReadonlyArray<Ask>,
): ReadonlyArray<Ask> => {
  const known = new Set(before.map((ask) => ask.id))
  return after.filter((ask) => ask.state === "open" && !known.has(ask.id))
}

/**
 * Where a new ask shows. `shown`: on screen already (the Inbox is open, or
 * its asker's chat draws it, or it mirrors a dialog the asker's page shows).
 * `sidebar`: its bot's page is on screen without it, so the page's sidebar
 * opens on its Threads. `toast`: anywhere else.
 */
export const arrivalOf = (model: AppModel, ask: Ask): "shown" | "sidebar" | "toast" => {
  if (model.inbox) return "shown"
  const place = placeOf(model.route)
  if (place.kind === "agent" && ask.agent !== undefined) {
    const terminal = agentById(model.world, place.id)
    if (terminal === undefined || terminal.address !== ask.agent.address) return "toast"
    // A mirrored dialog is on the page either way: in the terminal, or as the chat's card.
    if (ask.agent.source === "hook") return "shown"
    return viewOf(model, terminal) === "chat" ? "shown" : "toast"
  }
  if (place.kind === "bot" && ask.agent === undefined && ask.bot === place.name) {
    // The chat draws an ask in its own thread, and pins the rest (filed on the
    // main thread, never listed) above the session.
    const listed = model.world.threads.some(
      (thread) => thread.id === ask.thread_id && thread.bot === ask.bot && thread.kind !== "main",
    )
    const inline =
      place.tab === "threads" &&
      botViewOf(model, place.name) === "threads" &&
      (place.thread === null
        ? !listed
        : place.thread === ask.thread_id || place.thread === ask.discussion_thread_id)
    if (inline) return "shown"
    // A phone's sidebar is a sheet over the whole page: a toast says it instead.
    return (place.tab === "threads" || place.tab === "terminal") && !model.narrow
      ? "sidebar"
      : "toast"
  }
  return "toast"
}

/** The toasts still worth showing: their asks still open. */
export const liveToasts = (model: AppModel): ReadonlyArray<{ toast: Toast; ask: Ask }> =>
  model.toasts.flatMap((toast) => {
    const ask = model.world.asks.find((one) => one.id === toast.ask && one.state === "open")
    return ask === undefined ? [] : [{ toast, ask }]
  })

/** The toast stack, newest at the foot, at the corner over the main area. */
export const Toasts = (h: Html.H<AppMessage>, model: AppModel) => {
  const live = liveToasts(model)
  const shown = live.slice(-shownToasts)
  const more = live.length - shown.length
  return h.div
    .class(
      "toasts pointer-events-none absolute bottom-3 right-4 z-30 flex flex-col items-end gap-2",
      "max-md:bottom-auto max-md:top-3 max-md:left-3 max-md:right-3",
    )
    .attr("role", "region")
    .attr("aria-label", "New asks")
    .attr("aria-live", "polite")
    .children(
      more > 0 &&
        h.button
          .class(
            "toast-more pointer-events-auto cursor-pointer border border-faint bg-surface-deep px-3 py-1 text-12 text-muted shadow-float hover:text-strong",
          )
          .attr("type", "button")
          .on("click", AppMessage.OpenedInbox())
          .children(`${more} more in the Inbox`),
      ...shown.map(({ toast, ask }) =>
        h.div
          .key(`toast-${toast.n}`)
          .class(
            "toast pointer-events-auto flex w-full items-start gap-3 border border-faint bg-surface-deep py-2 pl-3 pr-2 text-13 shadow-float",
          )
          .attr("data-ask", ask.id)
          .children(
            h.span.class("flex-none pt-px text-accent").children(Icon(h, "asks")),
            h.button
              .class("toast-body flex min-w-0 flex-1 cursor-pointer flex-col items-start text-left")
              .attr("type", "button")
              .attr("title", "Open it in the Inbox")
              .on("click", AppMessage.OpenedToast({ n: toast.n, ask: ask.id }))
              .children(
                h.span
                  .class("toast-who max-w-full truncate text-12 font-medium text-muted")
                  .children(`${askerOf(ask) || "A bot"} asks`),
                h.span
                  .class("toast-question line-clamp-2 text-strong wrap-anywhere")
                  .children(ask.question),
              ),
            h.span.class("flex flex-none items-center gap-1").children(
              h.button
                .class(
                  "toast-open inline-flex h-control cursor-pointer items-center px-1 text-13 text-accent underline underline-offset-4 hover:text-strong",
                )
                .attr("type", "button")
                .on("click", AppMessage.OpenedToast({ n: toast.n, ask: ask.id }))
                .children("Open"),
              Button(h, {
                kind: "quiet",
                icon: "close",
                hook: "toast-close",
                ariaLabel: "Dismiss",
              }).on("click", AppMessage.ClosedToast({ n: toast.n })),
            ),
          ),
      ),
    )
}
