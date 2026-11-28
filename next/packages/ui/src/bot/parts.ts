// The bot page's small view functions that the primitives in ui/ do not
// hold: the app's own (ui.ts), copied here generic over the message type so
// the bot's components do not depend on the shell's messages. Pure: `h` and
// data in, builders out.
import type { Html } from "@effect/ui/html"
import { buttonClass } from "../ui/Button.ts"

export type MarkKind = "needs-you" | "working" | "running" | "stopped" | "starting" | "quiet"

const markWords: Record<MarkKind, string> = {
  "needs-you": "needs you",
  working: "working",
  running: "running",
  stopped: "stopped",
  starting: "starting",
  quiet: "quiet",
}

/** A status mark: a small square drawn in CSS, with its meaning as hidden text. */
export const Mark = <M>(h: Html.H<M>, kind: MarkKind) =>
  h.span
    .class("mark")
    .attr("data-kind", kind)
    .children(h.span.class("visually-hidden").children(markWords[kind]))

/** The "⋯" button that opens a thing's menu at the button: a 28px square in the button family. */
export const MoreButton = <M>(
  h: Html.H<M>,
  label: string,
  open: (x: number, y: number) => M,
  extra?: string,
) =>
  h.button
    .class("more", extra ?? false, buttonClass("icon"))
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("aria-haspopup", "menu")
    .on("click", ({ x, y }) => open(x, y))
    .children(h.span.class("dots").attr("aria-hidden", "true"))

/** A section that is not on the server yet: what it will hold, and that it is coming. */
export const NotYet = <M>(h: Html.H<M>, what: string) =>
  h.p
    .class("empty not-yet text-13 italic text-muted")
    .attr("role", "note")
    .children(`${what}: not available yet.`)

/** A muted line of state: reading, or nothing there yet. */
export const emptyClass = "empty text-13 text-muted"

/** Why something was refused: the server's words. */
export const errorClass = "text-13 text-bad"

/** A middle dot between the parts of one line. */
export const Sep = <M>(h: Html.H<M>) =>
  h.span.class("sep mx-2 text-muted").attr("aria-hidden", "true").children("·")
