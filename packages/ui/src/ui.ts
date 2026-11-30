// Small view functions every screen shares. Pure: they take `h` and data
// and return builders, so any component's view can use them.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Attention, BotState } from "./domain/fleet.ts"
import { AppMessage } from "./messages.ts"
import { Tip } from "./ui/Tip.ts"
import { buttonClass } from "./ui/Button.ts"
import { HeaderBar } from "./ui/HeaderBar.ts"
import { Segmented } from "./ui/Segmented.ts"

/** What a mark can say: an agent's attention, a bot's state, or a plain terminal. */
export type MarkKind = Attention | BotState | "terminal" | "parked" | "ask"

const markWords: Record<MarkKind, string> = {
  "needs-you": "needs you",
  working: "working",
  done: "done",
  error: "error",
  quiet: "quiet",
  running: "running",
  stopped: "stopped",
  starting: "starting",
  terminal: "terminal",
  parked: "agent",
  ask: "ask",
}

/**
 * A status mark: a small square drawn in CSS, its colour and motion from
 * `kind`, with its meaning as hidden text for a screen reader.
 */
export const Mark = <M>(h: Html.H<M>, kind: MarkKind, spoken = true) =>
  h.span
    .class("mark")
    .attr("data-kind", kind)
    .children(spoken ? h.span.class("visually-hidden").children(markWords[kind]) : false)

/** Three small squares: the "more" control, drawn rather than typed. */
export const Dots = <M>(h: Html.H<M>) => h.span.class("dots").attr("aria-hidden", "true")

const words = ["Nothing", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"]

/** A count as a word, capitalised, for a sentence's first beat. */
export const countWord = (n: number): string => words[n] ?? String(n)

/** A view's header: the HeaderBar primitive (ui/HeaderBar.ts). */
export const Bar = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string
    readonly meta?: ReadonlyArray<string>
    readonly back?: { readonly href: string; readonly label: string } | null
    readonly controls?: View.Children<M, never>
    readonly rename?: Parameters<typeof HeaderBar<M>>[1]["rename"]
  },
) =>
  HeaderBar(h, {
    title: options.title,
    ...(options.rename ? { rename: options.rename } : {}),
    ...(options.meta ? { meta: options.meta } : {}),
    back: options.back ?? null,
    ...(options.controls ? { controls: options.controls } : {}),
  })

/** A small segmented toggle of links, for the views of one thing. */
export const Seg = <M>(
  h: Html.H<M>,
  label: string,
  items: ReadonlyArray<{
    readonly href: string
    readonly label: string
    readonly on: boolean
    readonly count?: number
  }>,
) => Segmented(h, { label, items })

/** The "⋯" button that opens a thing's menu at the button: a 28px square in the button family. */
export const MoreButton = <M>(
  h: Html.H<M>,
  label: string,
  open: (x: number, y: number) => M,
  extra?: string,
) =>
  h.button
    // Lighter than the boxed icon buttons: a row's ⋯ is 24px in a 30px row, with
    // no border, and only a soft fill on hover, so it never reads as a box
    // the height of its row.
    .class(
      "more inline-grid h-6 w-8 flex-none cursor-pointer place-items-center rounded-input text-muted",
      "hover:bg-hover hover:text-strong focus-visible:text-strong",
      extra ?? false,
    )
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("aria-haspopup", "menu")
    .on("click", ({ x, y }) => open(x, y))
    .children(Dots(h))

/** A plus drawn in CSS, for "New agent". */
export const Plus = <M>(h: Html.H<M>) => h.span.class("plus").attr("aria-hidden", "true")

/**
 * The square "+" that opens the new-agent dialog, with its shortcut in a
 * tooltip. It is the same everywhere: the rail's foot, its folded strip,
 * and the app bars of Now and Agents on a phone. 28px, the button family.
 * `place` tells its tooltip apart from the other buttons'.
 */
export const NewAgentButton = (h: Html.H<AppMessage>, tip: string | null, place: string) =>
  Tip(h, {
    id: `new-agent:${place}`,
    shown: tip,
    onOpen: AppMessage.OpenedTip({ id: `new-agent:${place}` }),
    onClose: AppMessage.ClosedTip({ id: `new-agent:${place}` }),
    align: "end",
    trigger: (tooltip) =>
      tooltip
        .trigger(h.button.class("new-agent", buttonClass("icon"), "border-outline text-strong"))
        .attr("type", "button")
        .attr("aria-label", "New agent")
        .attr("aria-keyshortcuts", "Meta+O Control+O")
        .on("click", AppMessage.OpenedCreator({ kind: "last", path: "" }))
        .children(Plus(h)),
    content: ["New agent · ", h.kbd.children("⌘O")],
  })

export { Switch } from "./ui/Switch.ts"
