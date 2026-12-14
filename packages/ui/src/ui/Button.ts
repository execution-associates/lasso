// Every button: one height (28px), one border family, a badge slot. Callers
// chain what they need after it: .on("click", …), .disabled(…), .attr(…).
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "../icons.ts"
import { Badge, type BadgeTone } from "./Badge.ts"
import { cx } from "./cx.ts"
import { Spinner } from "./Spinner.ts"

/** `danger`: a secondary in the bad colour, for what cannot be undone (Delete bot…). */
export type ButtonKind = "primary" | "secondary" | "danger" | "quiet" | "icon" | "link"

/**
 * `wrap`: a label of any length (an ask's option) takes as many lines as it
 * needs inside its row, breaking a word only when one cannot fit; at least
 * 28px tall, never wider than the row.
 */
export const buttonClass = (kind: ButtonKind = "secondary", pressed = false, wrap = false) =>
  cx(
    "control inline-flex items-center justify-center gap-2 font-sans font-medium cursor-pointer",
    kind === "primary" && "control-primary",
    (kind === "secondary" || kind === "icon") && "control-raised",
    wrap
      ? "min-w-0 max-w-full whitespace-normal wrap-anywhere text-left"
      : "flex-none whitespace-nowrap",
    "disabled:cursor-default disabled:opacity-50",
    kind !== "link" && (wrap ? "min-h-control py-1" : "h-control"),
    kind !== "link" && "rounded-control border text-12",
    kind === "primary" &&
      "border-strong bg-strong px-3 text-surface enabled:hover:border-accent enabled:hover:bg-accent",
    kind === "secondary" &&
      "border-faint px-3 text-ink enabled:hover:border-outline enabled:hover:text-strong",
    kind === "danger" && "border-bad px-3 text-bad enabled:hover:bg-bad enabled:hover:text-surface",
    kind === "quiet" && "border-transparent px-2 text-muted enabled:hover:text-strong",
    kind === "icon" && "size-control border-faint p-0 text-ink enabled:hover:text-accent",
    kind === "link" &&
      "p-0 text-12 text-muted underline decoration-faint underline-offset-4 hover:text-accent hover:decoration-current",
    pressed && "bg-here text-strong",
  )

export interface ButtonOptions<M> {
  readonly kind?: ButtonKind
  readonly label?: View.Input<M, never>
  readonly icon?: IconName
  readonly badge?: { readonly text: string; readonly tone?: BadgeTone } | undefined
  /** A toggle's pressed state: drawn like the segmented control's selected item. */
  readonly pressed?: boolean
  readonly type?: "button" | "submit"
  /** A name for tests and other hooks; carries no style. */
  readonly hook?: string
  readonly ariaLabel?: string
  /**
   * Waiting on its answer: disabled, a spinner in its icon's place, and the
   * label the caller gives for it ("Saving…").
   */
  readonly pending?: boolean
}

const content = <M>(
  h: Html.H<M>,
  options: ButtonOptions<M>,
): ReadonlyArray<View.Input<M, never>> => [
  options.pending ? Spinner(h) : options.icon ? Icon(h, options.icon) : false,
  options.label ?? false,
  options.badge ? Badge(h, options.badge.text, options.badge.tone, "button-badge") : false,
]

export const Button = <M>(h: Html.H<M>, options: ButtonOptions<M>) => {
  const button = h.button
    .class(options.hook ?? false, buttonClass(options.kind, options.pressed === true))
    .attr("type", options.type ?? "button")
    .attr("aria-label", options.ariaLabel)
    .attr("aria-busy", options.pending ? "true" : undefined)
    .attr(
      "aria-pressed",
      options.pressed === undefined ? undefined : options.pressed ? "true" : "false",
    )
    .children(...content(h, options))
  return options.pending ? button.disabled(true) : button
}

/** A link drawn as a button (a toggle that navigates, an "Open"). */
export const ButtonLink = <M>(h: Html.H<M>, href: string, options: ButtonOptions<M>) =>
  h.a
    .class(
      options.hook ?? false,
      buttonClass(options.kind, options.pressed === true),
      "no-underline",
    )
    .attr("href", href)
    .attr("aria-label", options.ariaLabel)
    .attr(
      "aria-pressed",
      options.pressed === undefined ? undefined : options.pressed ? "true" : "false",
    )
    .children(...content(h, options))

/**
 * A Claude Code session's own page on claude.ai, for one with remote control
 * on: a link out, in a new tab. On a phone the icon alone.
 */
export const RemoteLink = <M>(h: Html.H<M>, url: string) =>
  h.a
    .class("remote-link no-underline", buttonClass("icon"))
    .attr("href", url)
    .attr("target", "_blank")
    .attr("rel", "noopener noreferrer")
    .attr("aria-label", "Open in claude.ai")
    .attr("title", "Open in claude.ai")
    .children(Icon(h, "external"))

/** An agent's or a bot's header menu: a boxed icon button that opens the menu at itself. */
export const HeaderMenuButton = <M>(
  h: Html.H<M>,
  label: string,
  open: (x: number, y: number) => M,
) =>
  Button(h, { kind: "icon", icon: "menu", hook: "more header-menu", ariaLabel: label })
    .attr("aria-haspopup", "menu")
    .attr("title", "Actions")
    .on("click", ({ x, y }) => open(x, y))
