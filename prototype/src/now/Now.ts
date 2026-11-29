import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import {
  attention,
  finished,
  idOf,
  parkable,
  projectOf,
  quiet,
  statusLine,
  titleOf,
  waiting,
  working,
} from "../domain/fleet.ts"
import { ago, elapsed } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { agentRoute, href } from "../routes.ts"
import { stepOf } from "../shell/Rail.ts"
import { countWord, Mark, MoreButton, NewAgentButton } from "../ui.ts"
import { Badge } from "../ui/Badge.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { HeaderBar, headerBandClass } from "../ui/HeaderBar.ts"
import { List, Row } from "../ui/Row.ts"
import { Panel } from "../ui/Panel.ts"
import { AgentCard, AskCard } from "./Cards.ts"

/** A list's title: its name and its count in the rail's badge. */
const ListTitle = (h: Html.H<AppMessage>, label: string, count: number) =>
  h.span
    .class("list-title inline-flex items-baseline gap-2")
    .children(label, Badge(h, String(count), "neutral", "list-count"))

/**
 * A list of agents as a panel: its head (title, count, actions at the right),
 * then its rows, or a line saying it is empty. With nothing under the head,
 * the head's own hairline is the panel's foot.
 */
const ListPanel = (
  h: Html.H<AppMessage>,
  options: {
    readonly label: string
    readonly count: number
    readonly actions?: View.Children<AppMessage, never>
    readonly empty: string
    readonly rows: View.Children<AppMessage, never> | null
  },
) => {
  const empty = options.count === 0
  const bare = !empty && options.rows === null
  const actions = (options.actions ?? []).filter((one) => one !== false)
  return Panel(
    h,
    {
      title: ListTitle(h, options.label, options.count),
      label: options.label,
      ...(actions.length > 0 ? { actions } : {}),
      flush: !empty,
      hook: bare ? "list list-panel border-b-0" : "list list-panel",
    },
    empty
      ? h.p.class("empty text-13 text-muted").children(options.empty)
      : options.rows !== null
        ? // Rows start where the head's title does: 16px, and 24px from 1200px.
          List(h, { divided: true, hook: "lines max-md:px-1 lg:px-2" }, ...options.rows)
        : false,
  )
}

/** One agent as a row: what it did or is doing, and for how long. Park and ⋯ sit on its title line. */
const Line = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, done: boolean) => {
  const id = idOf(terminal)
  const kind = attention(terminal)
  const since = terminal.statusMs ?? terminal.createdMs
  const time = kind === "working" ? elapsed(model.now - since) : ago(model.now, since)
  const title = titleOf(terminal)
  const park = done && parkable(terminal)
  const open = (x: number, y: number) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y })
  return Row(h, {
    key: terminal.address,
    hook: "line",
    href: href(agentRoute(id)),
    titleText: `${title} · ${projectOf(terminal)}`,
    mark: Mark(h, kind),
    title: [
      h.span.class("line-title text-strong").children(title),
      h.span
        .class("line-project ml-2 font-mono text-11 text-muted max-md:hidden")
        .children(projectOf(terminal)),
    ],
    secondTone: "muted",
    // On touch the actions take the title line's end, so the time moves to the second line's.
    second: h.span
      .class("flex min-w-0 items-baseline gap-2")
      .children(
        h.span
          .class("line-text truncate-1 flex-1")
          .children(
            done
              ? (terminal.status?.msg ?? "Finished")
              : statusLine(terminal, stepOf(model, terminal)),
          ),
        h.span
          .class(
            "line-time row-time hidden flex-none font-mono text-11 max-md:inline pointer-coarse:inline",
          )
          .children(time),
      ),
    meta: [
      h.span.class("line-time max-md:hidden pointer-coarse:hidden").children(time),
      // On touch the row keeps room for one action; Park's width is held here so the title stops short of it.
      park &&
        h.span
          .class(
            "invisible hidden border px-3 text-12 font-medium max-md:inline-block pointer-coarse:inline-block",
          )
          .attr("aria-hidden", "true")
          .children("Park"),
    ],
    actions: [
      park &&
        Button(h, { kind: "secondary", label: "Park", hook: "line-park" }).on(
          "click",
          AppMessage.ClickedPark({ id }),
        ),
      MoreButton(h, `More for ${title}`, open, "row-more"),
    ],
    inset: "page",
    context: open,
  })
}

/**
 * Home: one sentence that counts what needs the person, the cards
 * themselves (oldest first), then what finished since they looked, what is
 * working, and what is quiet. j/k move between cards, the digits and y/n
 * answer the focused one.
 */
export const NowView = (h: Html.H<AppMessage>, model: AppModel) => {
  const world = model.world
  const blocked = waiting(world)
  const done = finished(world, model.seen)
  const busy = working(world)
  const idle = quiet(world, model.seen)
  const count = blocked.length
  const focus = Math.min(model.focusCard, Math.max(0, count - 1))
  return h.div.class("view view-now ground flex min-h-full min-w-0 flex-col").children(
    // On a phone Now gets an app bar, for its "+".
    HeaderBar(h, { title: "Now", hook: "now-bar md:hidden", controls: [NewAgentButton(h)] }),
    // One row: the sentence and its meta on one baseline, Keys at the right. On a phone the meta sits under the sentence.
    h.header
      .class("now-head", headerBandClass, "h-bar px-page max-md:static max-md:h-auto max-md:py-3")
      .children(
        h.div
          .class(
            "flex min-w-0 flex-1 items-baseline gap-3 whitespace-nowrap max-md:flex-col max-md:gap-1",
          )
          .children(
            h.p
              .class("now-title flex-none font-display text-22 leading-none text-strong")
              .attr("role", "heading")
              .attr("aria-level", "1")
              .children(
                count === 0
                  ? [h.b.class("font-bold").children("Nothing"), " needs you."]
                  : [
                      h.b.class("font-bold").children(countWord(count)),
                      count === 1 ? " thing needs you." : " things need you.",
                    ],
              ),
            h.p
              .class("now-sub truncate-1 flex-1 text-13 text-muted max-md:w-full")
              .children(
                h.span
                  .class("now-sub-long max-lg:hidden")
                  .children(
                    `${busy.length} working, ${done.length} done since you looked, ${idle.length} quiet`,
                  ),
                h.span
                  .class("now-sub-short hidden max-lg:inline")
                  .attr("aria-hidden", "true")
                  .children(`${busy.length} working · ${done.length} done · ${idle.length} quiet`),
              ),
            h.button
              .class(
                "link-button now-keys",
                buttonClass("link"),
                "gap-1 no-underline max-md:hidden",
              )
              .attr("type", "button")
              .on("click", AppMessage.OpenedHelp())
              .children("Keys ", h.kbd.children("?")),
          ),
      ),
    h.div.class("now flex w-full max-w-page min-w-0 flex-col gap-4 px-page pt-4 pb-6").children(
      count > 0 &&
        h.section
          .class("cards grid grid-cols-1 items-start gap-3 lg:grid-cols-2")
          .attr("aria-label", "Needs you")
          .children(
            blocked.map((one, index) =>
              one.kind === "agent"
                ? AgentCard(h, model, one.terminal, index === focus, index)
                : AskCard(h, model, one.ask, true, index === focus, index),
            ),
          ),
      ListPanel(h, {
        label: "Done since you looked",
        count: done.length,
        actions: [
          done.some(parkable) &&
            Button(h, { kind: "quiet", label: "Park all done" }).on(
              "click",
              AppMessage.ClickedParkAllDone(),
            ),
        ],
        empty: "Nothing new has finished.",
        rows: done.map((terminal) => Line(h, model, terminal, true)),
      }),
      ListPanel(h, {
        label: "Working",
        count: busy.length,
        empty: "No agent is working.",
        rows: busy.map((terminal) => Line(h, model, terminal, false)),
      }),
      ListPanel(h, {
        label: "Quiet",
        count: idle.length,
        actions: [
          idle.some(parkable) &&
            Button(h, { kind: "quiet", label: "Park all quiet" }).on(
              "click",
              AppMessage.ClickedParkAllQuiet(),
            ),
          idle.length > 0 &&
            Button(h, { kind: "quiet", label: model.quietOpen ? "Hide" : "Show" })
              .attr("aria-expanded", model.quietOpen ? "true" : "false")
              .on("click", AppMessage.ToggledQuiet()),
        ],
        empty: "Nothing is idle.",
        rows: model.quietOpen ? idle.map((terminal) => Line(h, model, terminal, false)) : null,
      }),
    ),
  )
}
