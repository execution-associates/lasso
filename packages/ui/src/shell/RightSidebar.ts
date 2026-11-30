// The right sidebar beside an agent or a bot, as today's lasso has one: a
// strip of tabs (Files; a bot's Threads), a close in its corner, and a left
// edge that drags its width. Beside the work (which narrows, never covered)
// from a tablet up, the whole screen on a phone. Its width and tab are lasso's to keep.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "../icons.ts"
import { Button } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"

export type SidebarTab = "files" | "threads" | "changes" | "asks"

export const sidebarWidth = { min: 260, max: 960, fallback: 380 } as const

export const clampWidth = (width: number) =>
  Math.round(Math.min(sidebarWidth.max, Math.max(sidebarWidth.min, width)))

export interface SidebarState {
  readonly width: number
}

export const initialSidebar: SidebarState = {
  width: sidebarWidth.fallback,
}

/** One page's own sidebar: what it kept of open, tab and the file its Files show. */
export interface PageSidebar {
  readonly open?: boolean
  readonly tab?: SidebarTab
  /** The file its Files show; `seq` tells a new one from the last. */
  readonly file?: {
    readonly seq: number
    readonly path: string
    readonly line: number | null
  } | null
}

interface Sidebars {
  readonly sidebar: SidebarState
  readonly sidebars: Readonly<Record<string, PageSidebar>>
}

/** A bot's key among the pages' sidebars; an agent's is its id. */
export const botPage = (name: string) => `bot:${name}`

/**
 * A page's sidebar is its own. One that kept nothing starts closed beside an
 * agent, and open beside a bot, whose threads it lists.
 */
export const pageOpen = (model: Sidebars, page: string): boolean =>
  model.sidebars[page]?.open ?? page.startsWith("bot:")

/** An agent's tab: the one it kept, else Files. */
export const agentTabOf = (model: Sidebars, page: string): "files" | "changes" | "asks" => {
  const tab = model.sidebars[page]?.tab
  return tab === "changes" || tab === "asks" ? tab : "files"
}

/** A bot's tab: the one it kept, else Threads. */
export const botTabOf = (model: Sidebars, page: string): "threads" | "files" => {
  const tab = model.sidebars[page]?.tab
  return tab === "files" ? tab : "threads"
}

export interface RightSidebarOptions<M, R = never> {
  readonly label: string
  readonly tabs: ReadonlyArray<{
    readonly id: SidebarTab
    readonly label: string
    readonly icon: IconName
    /** A count beside the label, such as the files changed. */
    readonly count?: number
  }>
  readonly active: SidebarTab
  readonly width: number
  readonly dragging: boolean
  readonly picked: (tab: SidebarTab) => M
  readonly close: M
  /** The left edge: pressed, moved to an x (the width is the window's right minus it), let go, double-clicked. */
  readonly dragStart: M
  readonly dragTo: (width: number) => M
  readonly dragEnd: M
  readonly reset: M
  readonly nudge: (by: number) => M
  readonly content: View.Input<M, R>
  readonly hook?: string
  /** Shown; a closed one stays mounted, hidden, so what it holds is kept. */
  readonly shown?: boolean
}

export const RightSidebar = <M, R = never>(h: Html.H<M>, o: RightSidebarOptions<M, R>) =>
  h.aside
    .class(
      cx(
        // Its own solid ground (app.css), never the see-through plate.
        "right-sidebar threads relative flex min-h-0 max-w-full flex-none flex-col border-l border-line",
        // Beside the work from a tablet up (the work narrows); a phone: the whole screen.
        "max-md:absolute max-md:inset-0 max-md:z-20 max-md:w-full! max-md:max-w-full! max-md:border-l-0",
        o.dragging && "select-none",
        o.shown === false && "hidden",
        o.hook,
      ),
    )
    // The work beside it keeps at least 320px, whatever width was kept.
    .style({ width: `${o.width}px`, maxWidth: "calc(100% - 320px)" })
    .attr("aria-label", o.label)
    .children(
      // A 1px edge; its ::before widens the grip to 9px for the pointer.
      h.div
        .class(
          "sidebar-edge absolute inset-y-0 left-0 z-10 w-px cursor-col-resize touch-none before:absolute before:inset-y-0 before:-inset-x-1 max-md:hidden",
          o.dragging
            ? "bg-accent"
            : "hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
        )
        .attr("role", "separator")
        .attr("tabindex", "0")
        .attr("aria-label", "Resize the sidebar")
        .attr("aria-orientation", "vertical")
        .attr("aria-valuemin", String(sidebarWidth.min))
        .attr("aria-valuemax", String(sidebarWidth.max))
        .attr("aria-valuenow", String(o.width))
        .attr("title", "Drag to resize · double-click to reset")
        .on("pointerdown", () => o.dragStart, { capturePointer: true })
        .on("pointermove", ({ x }) => (o.dragging ? o.dragTo(window.innerWidth - x) : undefined))
        .on("pointerup", o.dragEnd)
        .on("pointercancel", o.dragEnd)
        .on("dblclick", o.reset)
        .on("keydown", ({ key }) =>
          key === "ArrowLeft" ? o.nudge(24) : key === "ArrowRight" ? o.nudge(-24) : undefined,
        ),
      h.div
        .class(
          "sidebar-tabs flex h-menu-item flex-none items-center gap-1 border-b border-line pl-2 pr-2",
        )
        .attr("role", "tablist")
        .children(
          ...o.tabs.map((tab) =>
            h.button
              .key(tab.id)
              .class(
                "sidebar-tab inline-flex h-control items-center gap-2 border-b-2 px-2 text-12 font-medium cursor-pointer",
                tab.id === o.active
                  ? "border-accent text-strong"
                  : "border-transparent text-muted hover:text-strong",
              )
              .attr("type", "button")
              .attr("role", "tab")
              .attr("aria-selected", tab.id === o.active ? "true" : "false")
              .on("click", o.picked(tab.id))
              .children(
                Icon(h, tab.icon),
                tab.label,
                tab.count !== undefined &&
                  h.span.class("font-mono text-11 text-muted tabular").children(String(tab.count)),
              ),
          ),
          h.span.class("flex-1").attr("aria-hidden", "true"),
          Button(h, {
            kind: "icon",
            icon: "close",
            hook: "sidebar-close",
            ariaLabel: "Close the sidebar",
          })
            .attr("title", "Close the sidebar (⌘\\)")
            .on("click", o.close),
        ),
      h.div
        .class("sidebar-body flex min-h-0 flex-1 flex-col")
        .attr("role", "tabpanel")
        .children(o.content),
    )
