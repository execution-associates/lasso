// A tooltip: the ui-kit's headless Tooltip with throne's look. Its popup
// sits in the top layer, so nothing it opens over (the main view beside
// the rail, a footer's edge) can cover or clip it, and the kit keeps it on
// screen. Hover waits a moment, keyboard focus opens it at once, and
// Escape, a press or leaving closes it. A touch screen has no hover, so a
// tip meant for one opens on a tap instead (`tap`). Which tip shows is the
// App's one `tip` field, so opening one closes the last.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Tooltip } from "@effect/ui-kit"
import { Glass } from "./Glass.ts"

export type TooltipParts = Parameters<Parameters<typeof Tooltip>[1]["view"]>[0]

export interface TipOptions<Msg> {
  /** Distinguishes this tip from every other on the page. */
  readonly id: string
  /** The tip that shows now, from the App's model. */
  readonly shown: string | null
  readonly onOpen: Msg
  readonly onClose: Msg
  readonly side?: "top" | "bottom"
  readonly align?: "start" | "center" | "end"
  /** The control the tip is about: apply `tooltip.trigger` to its builder. */
  readonly trigger: (tooltip: TooltipParts) => View.Content<Msg, never>
  readonly content: View.Input<Msg, never>
  /** Classes for the popup, after the plate's own. */
  readonly popupClass?: string
  /**
   * A tap on the trigger opens the tip and a second closes it, where the
   * kit's own click only closes it. Pressing anywhere else still closes it.
   */
  readonly tap?: boolean
}

export const tipPopupClass =
  "tip-popup flex items-center gap-2 rounded-control border border-faint bg-surface-deep px-2 py-1 font-sans text-12 font-normal normal-case tracking-normal whitespace-nowrap text-ink shadow-float"

export const Tip = <Msg>(h: Html.H<Msg>, options: TipOptions<Msg>) =>
  Tooltip(h, {
    key: options.id,
    props: {
      open: options.shown === options.id,
      side: options.side ?? "top",
      align: options.align ?? "center",
      sideOffset: 8,
      collisionPadding: 8,
      delay: 300,
      disableHoverablePopup: true,
      closeOnClick: options.tap !== true,
    },
    onEmit: {
      RequestedOpen: () => options.onOpen,
      RequestedClose: () => options.onClose,
    },
    view: (tooltip) =>
      h.span.class("tip-anchor contents").children(
        options.tap === true
          ? options.trigger({
              ...tooltip,
              trigger: (builder) =>
                tooltip
                  .trigger(builder)
                  .on("click", options.shown === options.id ? options.onClose : options.onOpen),
            })
          : options.trigger(tooltip),
        tooltip
          .positioner(h.div.class("tip-positioner z-30"))
          .children(
            tooltip
              .popup(h.div.class(tipPopupClass, options.popupClass ?? false))
              .children(Glass(h, "chip"), options.content),
          ),
      ),
  })
