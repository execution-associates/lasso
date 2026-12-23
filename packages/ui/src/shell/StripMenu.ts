// The folded rail's menus: one icon for related things, whose menu of them
// opens under the pointer (or on a press or Enter). Which one
// is open is the App's one `tip` field, so a menu and a tooltip never both show.
import type { Html } from "@effect/ui/html"
import { Menu } from "@effect/ui-kit"
import { Icon, type IconName } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { buttonClass } from "../ui/Button.ts"
import { Glass } from "../ui/Glass.ts"
import { Mark, type MarkKind } from "../ui.ts"
import { menuMargin } from "./Menu.ts"

export interface StripItem {
  readonly id: string
  readonly href: string
  readonly label: string
  /** Its mark's kind, as its row in the rail has it; or a place's icon. */
  readonly mark?: MarkKind
  readonly icon?: IconName
  readonly here: boolean
  /** What a place counts, and how loud. */
  readonly count?: { readonly n: number; readonly tone: string }
}

/** A menu's items under one heading; a group with none is left out. */
export interface StripGroup {
  readonly heading?: string
  readonly items: ReadonlyArray<StripItem>
  /**
   * A list that comes and goes while the menu is open: it scrolls in a box of
   * one height, saying this when empty, so the menu's rows never move.
   */
  readonly scroll?: string
}

export const StripMenu = (
  h: Html.H<AppMessage>,
  model: AppModel,
  section: string,
  label: string,
  icon: IconName,
  groups: ReadonlyArray<StripGroup>,
  /** The mark on the icon's corner, while something inside wants a look. */
  dot?: MarkKind | "plan-at_risk",
  /** The page on screen is one of its places. */
  here = false,
) => {
  const shown = groups.filter((group) => group.items.length > 0 || group.scroll !== undefined)
  const items = shown.flatMap((group) => group.items)
  const id = `strip:${section}`
  const scrolls = shown.some((group) => group.scroll !== undefined)
  return Menu(h, {
    key: id,
    props: {
      open: model.tip === id,
      items: items.map((item) => ({ value: item.id, label: item.label })),
      openOnHover: true,
      modal: false,
      closeDelay: 150,
      side: "right",
      align: "start",
      sideOffset: 8,
      collisionPadding: menuMargin,
    },
    onEmit: {
      RequestedOpen: () => AppMessage.OpenedTip({ id }),
      RequestedClose: () => AppMessage.ClosedTip({ id }),
      Picked: () => AppMessage.ClosedTip({ id }),
      RequestedQuery: () => undefined,
      Highlighted: () => undefined,
      Settled: () => undefined,
    },
    view: (menu) => {
      const rows = (group: StripGroup) =>
        group.items.map((item) =>
          menu
            .linkItem({
              element: h.a
                .key(item.id)
                .class(
                  "menu-item flex h-menu-item w-full items-center gap-3 px-4 text-13 no-underline cursor-pointer outline-none",
                  "data-highlighted:bg-accent-tint data-highlighted:text-accent",
                  item.here ? "bg-here text-strong" : "text-strong",
                )
                .attr("href", item.href)
                .attr("aria-current", item.here ? "page" : undefined),
              value: item.id,
              closeOnClick: true,
            })
            .children(
              item.mark !== undefined && Mark(h, item.mark),
              item.icon !== undefined && Icon(h, item.icon),
              h.span.class("menu-item-label min-w-0 flex-1 truncate-1").children(item.label),
              item.count !== undefined &&
                h.span
                  .class("font-mono text-11 tabular", item.count.tone)
                  .children(String(item.count.n)),
            ),
        )
      return h.span.class("strip-menu-anchor contents").children(
        menu
          .trigger({
            element: h.button.class(
              "strip-menu relative flex-none",
              buttonClass("icon"),
              here && "row-here bg-here text-strong",
            ),
          })
          .attr("type", "button")
          .attr("data-section", section)
          .attr("aria-label", label)
          .attr("aria-current", here ? "page" : undefined)
          .children(
            Icon(h, icon),
            dot !== undefined &&
              h.span
                .class("strip-pin-mark absolute right-0 top-0 grid")
                .children(
                  dot === "plan-at_risk"
                    ? h.span.class("mark").attr("data-kind", dot)
                    : Mark(h, dot),
                ),
          ),
        menu.positioner(h.div.class("menu-positioner z-30")).children(
          menu
            .popup(
              h.div.class(
                "menu flex max-h-menu min-w-menu flex-col rounded-surface border border-faint bg-surface-deep text-ink shadow-float outline-none",
                // A fixed width too: a long run's name must not widen it.
                scrolls && "w-64",
              ),
            )
            .attr("aria-label", label)
            .children(
              Glass(h),
              h.div.class("menu-scroll min-h-0 overflow-y-auto overscroll-contain py-1").children(
                shown.flatMap((group, at) => [
                  group.heading !== undefined &&
                    h.div
                      .key(`head-${group.heading}`)
                      .class(
                        "strip-menu-head px-4 py-1 text-11 font-bold uppercase tracking-label text-muted",
                        at > 0 && "mt-1 border-t border-line pt-2",
                      )
                      .attr("role", "presentation")
                      .children(group.heading),
                  ...(group.scroll === undefined
                    ? rows(group)
                    : [
                        h.div
                          .key(`scroll-${group.heading}`)
                          .class("strip-menu-scroll h-28 overflow-y-auto overscroll-contain")
                          .children(
                            group.items.length > 0
                              ? rows(group)
                              : h.div.class("px-4 py-1 text-13 text-muted").children(group.scroll),
                          ),
                      ]),
                ]),
              ),
            ),
        ),
      )
    },
  })
}
