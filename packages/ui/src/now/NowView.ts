import { Mount, type View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
import {
  attention,
  finished,
  idOf,
  parkable,
  pinnedOf,
  quiet,
  statusLine,
  rowTitleOf,
  besideTitleOf,
  waiting,
  type Waiting,
  working,
} from "../domain/fleet.ts"
import { ago, elapsed } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import {
  askerOf,
  closedWords,
  nowThreads,
  openAsks,
  openedAt,
  type Thread,
  titleOfThread,
  undoable,
} from "../domain/chat.ts"
import { type DoneItem, doneItems, doneKey, shownDone } from "../domain/done.ts"
import { projectOfParked } from "../domain/parked.ts"
import { agentRoute, href, parkedRoute, threadRoute } from "../routes.ts"
import { NowCarousel } from "../shell/Inbox.ts"
import { doneAskRoute, StripPin } from "../shell/Rail.ts"
import { Icon } from "../icons.ts"
import { countWord, Mark, MoreButton, NewAgentButton, NewTerminalButton } from "../ui.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { HeaderBar, headerBandClass } from "../ui/HeaderBar.ts"
import { Skeleton } from "../ui/Loading.ts"
import { List, Row } from "../ui/Row.ts"
import { SwipeAway } from "../ui/Swipe.ts"

import { panelClass } from "../ui/Panel.ts"
import { Kicker } from "../ui/Kicker.ts"
import { CardStrip, waitingKey } from "./Cards.ts"
import { MeetingLine, shownMeeting } from "./Meeting.ts"

/**
 * A list of agents as a plate: a compact head (its kicker and count, actions
 * at the right) over its rows. Now drops an empty list rather than drawing
 * a box to say so; the summary line already counts it.
 */
const ListPanel = (
  h: Html.H<AppMessage>,
  options: {
    readonly label: string
    readonly count: number
    readonly actions?: View.Children<AppMessage, never>
    readonly rows: View.Children<AppMessage, never> | null
  },
) => {
  const actions = (options.actions ?? []).filter((one) => one !== false)
  return h.section
    .class("list list-panel", panelClass)
    .attr("aria-label", options.label)
    .children(
      h.div
        .class(
          "list-head flex min-h-control items-center gap-3 px-page py-2",
          options.rows !== null && "border-b border-line",
        )
        .children(
          h.h2.class("min-w-0 flex-1").children(Kicker(h, options.label, options.count)),
          actions.length > 0 &&
            h.div.class("section-actions flex items-center gap-3").children(actions),
        ),
      options.rows !== null && List(h, { divided: true, hook: "lines" }, ...options.rows),
    )
}

/** One agent as a row: what it did or is doing, and for how long. Done and ⋯ sit on its title line. */
const Line = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, done: boolean) => {
  const id = idOf(terminal)
  const kind = attention(terminal)
  const since = terminal.statusMs ?? terminal.createdMs
  const time = kind === "working" ? elapsed(model.now - since) : ago(model.now, since)
  const title = rowTitleOf(terminal)
  const beside = besideTitleOf(terminal, title)
  const park = done && parkable(terminal)
  const said = done ? (terminal.status?.msg ?? "Finished") : statusLine(terminal)
  // A shell's status is its command, often its title again; then it has one line.
  const second = said.trim().toLowerCase() === title.trim().toLowerCase() ? null : said
  const open = (x: number, y: number) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y })
  return Row(h, {
    key: terminal.address,
    hook: "line",
    href: href(agentRoute(id)),
    titleText: `${title} · ${beside}`,
    mark: Mark(h, kind),
    title: [
      h.span.class("line-title font-medium text-strong").children(title),
      h.span
        .class("line-project ml-3 font-mono text-11 text-accent max-md:hidden")
        .children(beside),
    ],
    secondTone: "muted",
    // On touch the actions take the title line's end, so the time moves to the second line's.
    second:
      second === null
        ? undefined
        : h.span
            .class("flex min-w-0 items-baseline gap-2")
            .children(
              h.span.class("line-text truncate-1 flex-1").children(second),
              h.span
                .class(
                  "line-time row-time hidden flex-none font-mono text-11 max-md:inline pointer-coarse:inline",
                )
                .children(time),
            ),
    meta: [
      h.span.class("line-time max-md:hidden pointer-coarse:hidden").children(time),
      // On a wide touch screen the row keeps room for one action; Archive's width is held here so the title stops short of it.
      park &&
        h.span
          .class(
            "invisible hidden rounded-control border px-3 text-12 font-medium md:pointer-coarse:inline-block",
          )
          .attr("aria-hidden", "true")
          .children("Archive"),
    ],
    actions: [
      // Archiving it ends its terminal and keeps its conversation, under Done, to resume.
      // A phone swipes the row left instead (and its ⋯ has Archive too).
      park &&
        Button(h, {
          kind: "secondary",
          label: "Archive",
          hook: "line-park max-md:hidden",
          ariaLabel: `Archive ${title}`,
        }).on("click", AppMessage.ClickedPark({ id })),
      MoreButton(h, `More for ${title}`, open, "row-more"),
    ],
    inset: "page",
    context: open,
    ...(parkable(terminal) ? { swipe: { label: "Archive", id } } : {}),
  })
}

/** A Done row's menu, at the pointer. */
const menuAt = (target: string) => (x: number, y: number) => AppMessage.OpenedMenu({ target, x, y })

/**
 * One done thing as a row: an agent marked done (Resume), or a settled ask
 * saying how it ended (Undo while its dismissal can be taken back, else the
 * way to its thread or its agent).
 */
const DoneLine = (h: Html.H<AppMessage>, model: AppModel, item: DoneItem) => {
  const time = ago(model.now, item.ms)
  const second = (text: string) =>
    h.span
      .class("flex min-w-0 items-baseline gap-2")
      .children(
        h.span.class("line-text truncate-1 flex-1").children(text),
        h.span
          .class(
            "line-time row-time hidden flex-none font-mono text-11 max-md:inline pointer-coarse:inline",
          )
          .children(time),
      )
  if (item.kind === "agent") {
    const parked = item.parked
    return Row(h, {
      key: doneKey(item),
      hook: "line line-done",
      href: href(parkedRoute(parked.id)),
      titleText: `${parked.title} · ${projectOfParked(parked)}`,
      mark: Mark(h, "quiet"),
      title: [
        h.span.class("line-title font-medium text-ink").children(parked.title),
        h.span
          .class("line-project ml-3 font-mono text-11 text-accent max-md:hidden")
          .children(projectOfParked(parked)),
      ],
      secondTone: "muted",
      second: second(parked.summary ?? "Done"),
      meta: [h.span.class("line-time max-md:hidden pointer-coarse:hidden").children(time)],
      actions: [
        Button(h, {
          kind: "secondary",
          label: "Resume",
          hook: "line-resume",
          ariaLabel: `Resume ${parked.title}`,
        }).on("click", AppMessage.ClickedResume({ id: parked.id })),
        MoreButton(h, `More for ${parked.title}`, menuAt(`parked:${parked.id}`), "row-more"),
      ],
      inset: "page",
      context: menuAt(`parked:${parked.id}`),
    })
  }
  const ask = item.ask
  const asker = askerOf(ask)
  const back = undoable(ask, model.now)
    ? Button(h, {
        kind: "secondary",
        label: "Undo",
        hook: "line-reopen",
        ariaLabel: `Undo dismissing ${asker}'s question`,
      }).on("click", AppMessage.ClickedReopenAsk({ id: ask.id }))
    : h.a
        .class("line-open", buttonClass("secondary"))
        .attr("href", href(doneAskRoute(ask)))
        .attr(
          "aria-label",
          ask.agent === undefined ? `Open the thread with ${asker}` : `Open ${asker}`,
        )
        .children(ask.agent === undefined ? "Open thread" : "Open agent")
  return Row(h, {
    key: doneKey(item),
    hook: "line line-done line-ask",
    href: href(doneAskRoute(ask)),
    titleText: `${ask.question} · ${asker}`,
    mark: Mark(h, "quiet"),
    title: [
      h.span.class("line-title font-medium text-ink").children(ask.question),
      h.span.class("line-project ml-3 font-mono text-11 text-accent max-md:hidden").children(asker),
    ],
    secondTone: "muted",
    second: second(closedWords(ask)),
    meta: [h.span.class("line-time max-md:hidden pointer-coarse:hidden").children(time)],
    actions: [back],
    inset: "page",
  })
}

/** One thread as a row: its title and its bot; marked while a question waits in it. */
const ThreadLine = (h: Html.H<AppMessage>, model: AppModel, thread: Thread) => {
  const title = titleOfThread(thread)
  const asking = openAsks(model.world.asks).some(
    (ask) => ask.thread_id === thread.id || ask.discussion_thread_id === thread.id,
  )
  const time = ago(model.now, openedAt(thread))
  return Row(h, {
    key: thread.id,
    hook: "line line-thread",
    href: href(threadRoute(thread.bot, thread.id)),
    // Right click: open, rename or archive it, as in its bot's Threads.
    context: menuAt(`thread:${thread.id}`),
    titleText: `${title} · ${thread.bot}`,
    mark: Mark(h, asking ? "needs-you" : "quiet"),
    titleTone: asking ? "strong" : "ink",
    title: [
      h.span.class("line-title font-medium").children(title),
      h.span.class("line-project ml-3 font-mono text-11 text-accent").children(thread.bot),
    ],
    meta: [h.span.class("line-time").children(time)],
    inset: "page",
  })
}

/** A count in a sentence, set apart from its words. */
const Figure = (h: Html.H<AppMessage>, n: number) =>
  h.b.class("font-mono font-bold tabular text-strong").children(String(n))

/**
 * Now's row with no calendar set up: one sentence that counts what needs the
 * person, its meta on the same baseline (under it on a phone).
 */
const CountsHead = (
  h: Html.H<AppMessage>,
  counts: {
    readonly loading: boolean
    readonly needs: number
    readonly busy: number
    readonly done: number
    readonly idle: number
  },
) =>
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
              counts.loading
                ? "Now"
                : counts.needs === 0
                  ? [h.b.class("font-bold").children("Nothing"), " needs you."]
                  : [
                      h.b.class("font-bold").children(countWord(counts.needs)),
                      counts.needs === 1 ? " thing needs you." : " things need you.",
                    ],
            ),
          !counts.loading &&
            h.p
              .class("now-sub truncate-1 flex-1 text-13 text-muted max-md:w-full")
              .children(
                h.span
                  .class("now-sub-long max-lg:hidden")
                  .children(
                    Figure(h, counts.busy),
                    " working, ",
                    Figure(h, counts.done),
                    " finished since you looked, ",
                    Figure(h, counts.idle),
                    " quiet",
                  ),
                h.span
                  .class("now-sub-short hidden max-lg:inline")
                  .attr("aria-hidden", "true")
                  .children(
                    Figure(h, counts.busy),
                    " working · ",
                    Figure(h, counts.done),
                    " finished · ",
                    Figure(h, counts.idle),
                    " quiet",
                  ),
              ),
        ),
    )

/**
 * What needs the person. Two columns from lg up, the two cards of a row as
 * tall as each other with their answers at the foot; in one column the cards sit
 * on a looping carousel, as the Inbox's do, each as tall as the tallest so
 * what follows stays put as they turn: a swipe, a trackpad's two-finger
 * swipe or the arrows at the foot move one card, and back from the first is
 * the last. The card on screen is the focused one, so the digits, y and n
 * answer it.
 */
const Cards = (
  h: Html.H<AppMessage>,
  model: AppModel,
  blocked: ReadonlyArray<Waiting>,
  focus: number,
) => {
  const count = blocked.length
  return h.section
    .class("cards")
    .attr("aria-label", "Needs you")
    .children(
      h.div
        .class("cards-viewport carousel overflow-hidden overscroll-x-none lg:overflow-visible")
        .attr("aria-roledescription", "carousel")
        .onMount(
          NowCarousel({ index: focus }).pipe(Mount.map((to) => AppMessage.WentInbox({ to }))),
        )
        .children(
          CardStrip(h, model, {
            items: blocked,
            focus,
            refs: true,
            hideOthers: false,
            stripClass: "cards-strip max-lg:-ml-3 lg:grid lg:grid-cols-2 lg:gap-3",
            slideClass: "cards-slide max-lg:pl-3",
          }),
        ),
      // In one column: where the carousel stands, and the way back and on.
      count > 1 &&
        h.div.class("cards-foot flex items-center gap-2 pt-2 lg:hidden").children(
          h.button
            .class("cards-prev", buttonClass("icon"))
            .attr("type", "button")
            .attr("aria-label", "Previous card")
            .on("click", AppMessage.MovedInbox({ by: -1 }))
            .children(Icon(h, "left")),
          h.div.class("cards-dots flex min-w-0 flex-1 items-center justify-center gap-1").children(
            count <= 12
              ? blocked.map((one, index) =>
                  h.button
                    .key(waitingKey(one))
                    .class(
                      "cards-dot size-mark cursor-pointer",
                      index === focus ? "bg-strong" : "bg-badge hover:bg-muted",
                    )
                    .attr("type", "button")
                    .attr("aria-label", `Card ${index + 1}`)
                    .attr("aria-current", index === focus ? "true" : undefined)
                    .on("click", AppMessage.WentInbox({ to: index })),
                )
              : h.span
                  .class("font-mono text-12 tabular text-muted")
                  .children(`${focus + 1} of ${count}`),
          ),
          h.button
            .class("cards-next", buttonClass("icon"))
            .attr("type", "button")
            .attr("aria-label", "Next card")
            .on("click", AppMessage.MovedInbox({ by: 1 }))
            .children(Icon(h, "chevron")),
        ),
    )
}

/**
 * Home: a row with the next meeting (with a calendar set up; else a sentence
 * counting what needs the person), the cards that need the person (oldest
 * first), then the open threads with the bots, what is
 * working, what finished a turn since they looked, what is quiet, and what is done: agents marked done
 * and asks settled lately, each with the way to bring it back. j/k move between cards, the digits and y/n
 * answer the focused one.
 */
export const NowView = (h: Html.H<AppMessage>, model: AppModel) => {
  const world = model.world
  const blocked = waiting(world)
  const done = finished(world, model.seen)
  const busy = working(world)
  const idle = quiet(world, model.seen)
  const history = doneItems(world)
  const { shown, more } = shownDone(history, model.now, model.doneAll)
  const threads = nowThreads(
    world.threads,
    world.bots.map((bot) => bot.name),
    model.threadsAll,
  )
  const count = blocked.length
  // Until the fleet has answered once, nothing is known to need the person: no count, no "No agents yet".
  const loading = !world.fleetLoaded
  const focus = Math.min(model.focusCard, Math.max(0, count - 1))
  const meeting = shownMeeting(model)
  const pinned = pinnedOf(world, model.pins)
  const nowBody = h.div.class("now flex w-full max-w-page min-w-0 flex-col gap-4 px-page pt-4 pb-6")
  return h.div.class("view view-now ground flex min-h-full min-w-0 flex-col").children(
    // On a phone Now gets an app bar, for its "+" and what is pinned: each a tap away when the app opens.
    // The tab bar already says Now, so the next meeting takes the title's place while there is one.
    HeaderBar(h, {
      title:
        meeting === null
          ? "Now"
          : [
              h.span.class("sr-only").children("Now"),
              MeetingLine(h, model, meeting, "now-bar-meeting"),
            ],
      titleText: meeting === null ? "Now" : `Now · next meeting: ${meeting.title}`,
      fill: meeting === null ? "strip" : "title",
      hook: "now-bar md:hidden",
      strip: {
        label: "Pinned",
        items: pinned.map((one) => StripPin(h, model, one, { kind: "now" }, "now")),
      },
      controls: [NewTerminalButton(h, model.tip, "now"), NewAgentButton(h, model.tip, "now")],
    }),
    // With a calendar set up, one row: the next meeting (what is pinned is the
    // sidebar's on a wide screen; a phone has both in its app bar, above).
    // Without one, the sentence that counts what needs the person.
    world.calendar === "present"
      ? h.header
          .class("now-head", headerBandClass, "h-bar px-page max-md:hidden")
          .children(
            meeting !== null
              ? [
                  h.h1.class("sr-only").children("Now"),
                  h.div
                    .class("now-meeting flex min-w-0 flex-1")
                    .children(MeetingLine(h, model, meeting, "now-head-meeting")),
                ]
              : world.calendar === "present"
                ? [
                    h.h1.class("sr-only").children("Now"),
                    h.p
                      .class("now-meeting truncate-1 flex-1 text-13 text-muted")
                      .children("No meetings in the next 7 days."),
                  ]
                : h.h1
                    .class("now-title truncate-1 flex-1 text-16 font-medium text-strong")
                    .children("Now"),
          )
      : CountsHead(h, {
          loading,
          needs: count,
          busy: busy.length,
          done: done.length,
          idle: idle.length,
        }),
    // On a phone an agent's row is archived by swiping it left: one watch for every such row.
    (done.some(parkable) || (model.quietOpen && idle.some(parkable))
      ? nowBody.onMount(SwipeAway().pipe(Mount.map((id) => AppMessage.ClickedPark({ id }))))
      : nowBody
    ).children(
      loading &&
        Skeleton(h, { label: "Loading the agents…", rows: 4, row: "card", key: "loading" }),
      count > 0 && Cards(h, model, blocked, focus),
      // The person's open threads with the bots, newest first: the first thing after the cards.
      threads.threads.length > 0 &&
        ListPanel(h, {
          label: "Threads",
          count: threads.threads.length,
          actions: [
            (threads.more > 0 || model.threadsAll) &&
              Button(h, {
                kind: "quiet",
                label: model.threadsAll ? "Show fewer" : `Show ${threads.more} more`,
              })
                .attr("aria-expanded", model.threadsAll ? "true" : "false")
                .on("click", AppMessage.ToggledThreadsAll()),
          ],
          rows: threads.shown.map((thread) => ThreadLine(h, model, thread)),
        }),
      // What is working now, then what is done and quiet.
      busy.length > 0 &&
        ListPanel(h, {
          label: "Working",
          count: busy.length,
          rows: busy.map((terminal) => Line(h, model, terminal, false)),
        }),
      done.length > 0 &&
        ListPanel(h, {
          label: "Finished since you looked",
          count: done.length,
          actions: [
            done.some(parkable) &&
              Button(h, {
                kind: "quiet",
                label: "Archive all",
                hook: "archive-all max-md:hidden",
              }).on("click", AppMessage.ClickedParkAllDone()),
          ],
          rows: done.map((terminal) => Line(h, model, terminal, true)),
        }),
      idle.length > 0 &&
        ListPanel(h, {
          label: "Quiet",
          count: idle.length,
          actions: [
            idle.some(parkable) &&
              Button(h, {
                kind: "quiet",
                label: "Archive all",
                hook: "archive-all max-md:hidden",
              }).on("click", AppMessage.ClickedParkAllQuiet()),
            Button(h, {
              kind: "quiet",
              label: model.quietOpen ? "Hide" : "Show",
            })
              .attr("aria-expanded", model.quietOpen ? "true" : "false")
              .on("click", AppMessage.ToggledQuiet()),
          ],
          rows: model.quietOpen ? idle.map((terminal) => Line(h, model, terminal, false)) : null,
        }),
      // What the person finished with: agents marked done and asks settled, to bring back.
      history.length > 0 &&
        ListPanel(h, {
          label: "Done",
          count: history.length,
          actions: [
            (more > 0 || model.doneAll) &&
              Button(h, {
                kind: "quiet",
                label: model.doneAll ? "Show fewer" : `Show ${more} more`,
              })
                .attr("aria-expanded", model.doneAll ? "true" : "false")
                .on("click", AppMessage.ToggledDoneAll()),
          ],
          rows: shown.map((item) => DoneLine(h, model, item)),
        }),
      !loading &&
        count === 0 &&
        done.length + busy.length + idle.length + history.length === 0 &&
        h.p
          .class("empty max-w-prose text-14 text-muted")
          .children("No agents yet. Start one with the + below, or ⌘O."),
    ),
  )
}
