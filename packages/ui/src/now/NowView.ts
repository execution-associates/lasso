import { Mount, type View } from "@effect/ui"
import { keyLabel } from "../domain/shortcuts.ts"
import type { Html } from "@effect/ui/html"
import type { Terminal } from "@throne/protocol"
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
import { askerOf, closedWords, undoable } from "../domain/chat.ts"
import { type DoneItem, doneItems, doneKey, shownDone } from "../domain/done.ts"
import { projectOfParked } from "../domain/parked.ts"
import { agentRoute, href, parkedRoute } from "../routes.ts"
import { NowCarousel } from "../shell/Inbox.ts"
import { doneAskRoute, SettingsLink, StripPin } from "../shell/Rail.ts"
import { Icon } from "../icons.ts"
import { countWord, Mark, MoreButton, NewMenuButton, SearchButton } from "../ui.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { HeaderBar, headerBandClass } from "../ui/HeaderBar.ts"
import { Skeleton } from "../ui/Loading.ts"
import { List, Row } from "../ui/Row.ts"
import { SwipeAway } from "../ui/Swipe.ts"

import { panelClass } from "../ui/Panel.ts"
import { Kicker } from "../ui/Kicker.ts"
import { CardStrip, waitingKey } from "./Cards.ts"
import type { NeedsMe, RhythmView, TaskView } from "@throne/protocol"
import { planRoute, projectRoute } from "../routes.ts"
import { dayLabel, daysBetween } from "../plan/days.ts"
import { StatusRing } from "../plan/PlanView.ts"
import { boxSelection, clickSelection } from "../plan/taskActions.ts"
import { byDay, countsLine, noAreaOf, onlyYouOf, standsOf } from "../plan/lens.ts"
import { HealthMarkOf } from "../plan/PlanView.ts"
import { chipWords, rhythmsTodayOf } from "../plan/rhythms.ts"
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
          "list-head flex items-center gap-3 px-page py-2",
          options.rows !== null && "border-b border-line",
        )
        .children(
          // A control's height whether or not actions sit beside it, so every head is one height.
          h.h2
            .class("flex min-h-control min-w-0 flex-1 items-center")
            .children(Kicker(h, options.label, options.count)),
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
 * way to its bot or its agent).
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
      wide: true,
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
        ariaLabel: `Undo dismissing ${asker}'s ${ask.alert ? "alert" : "question"}`,
      }).on("click", AppMessage.ClickedReopenAsk({ id: ask.id }))
    : ask.alert
      ? false
      : h.a
          .class("line-open", buttonClass("secondary"))
          .attr("href", href(doneAskRoute(ask)))
          .attr("aria-label", ask.agent === undefined ? `Open ${asker}'s chat` : `Open ${asker}`)
          .children(ask.agent === undefined ? "Open chat" : "Open agent")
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
    wide: true,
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
 * What needs the person. The cards sit on a looping carousel, as the Inbox's
 * do, each as tall as the tallest so what follows stays put as they turn: a
 * swipe, a trackpad's two-finger swipe or the arrows at the foot move one
 * card, and back from the first is the last. The card on screen is the
 * focused one, so the digits, y and n answer it.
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
        .class("cards-viewport carousel overflow-hidden overscroll-x-none")
        .attr("aria-roledescription", "carousel")
        .onMount(
          NowCarousel({ index: focus }).pipe(Mount.map((to) => AppMessage.WentInbox({ to }))),
        )
        .children(
          CardStrip(h, model, {
            items: blocked,
            focus,
            refs: true,
            hideOthers: true,
            stripClass: "cards-strip -ml-3",
            slideClass: "cards-slide pl-3",
          }),
        ),
      // Where the carousel stands, and the way back and on.
      count > 1 &&
        h.div.class("cards-foot flex items-center gap-2 pt-4").children(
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

/** One "me" task: done in a click, starred in another, where it sits, its day, its notes' first line. */
const MeLine = (h: Html.H<AppMessage>, model: AppModel, task: TaskView) => {
  const area = model.plan?.areas.find((one) => one.id === task.areaId)
  const today = model.plan?.today ?? task.due ?? ""
  const stands = standsOf(task, model.now)
  // Why it waits, when it does; else the first line of its notes.
  const note =
    stands.kind === "outside" || stands.kind === "task" || stands.kind === "hidden"
      ? stands.text
      : task.notes
          .split("\n")
          .find((line) => line.trim() !== "")
          ?.trim()
  const late = task.due !== null && task.overdue ? daysBetween(task.due, today) : 0
  const leaving = model.completing.includes(task.id)
  const picks = model.taskPicks
  const picked = picks.ids.includes(task.id)
  const order = model.needsMe?.onlyYou.map((one) => one.id) ?? []
  return h.li
    .key(task.id)
    .class(
      "now-me plan-me-row plan-pickable min-h-row items-center px-page py-1",
      picked ? "plan-picked bg-accent-tint" : "hover:bg-hover",
      picks.ids.length > 0 && "plan-picking",
      leaving && "plan-leaving",
    )
    .attr("data-menu", "")
    .attr("aria-selected", picked ? "true" : undefined)
    .on("contextmenu", ({ x, y }) => AppMessage.OpenedTaskMenu({ id: task.id, x, y }), {
      preventDefault: true,
    })
    .children(
      h.button
        .class("plan-pick")
        .attr("type", "button")
        .attr("role", "checkbox")
        .attr("aria-checked", picked ? "true" : "false")
        .attr("aria-label", `Select ${task.title}`)
        .on("click", ({ shift }) =>
          AppMessage.PickedTasks(
            boxSelection(picks, order, task.id, { shift, meta: false, ctrl: false }),
          ),
        )
        .children(h.span.attr("aria-hidden", "true").children(picked ? "✓" : "")),
      StatusRing(h, task, leaving, AppMessage.CompletedTask({ id: task.id })),
      h.button
        .class(
          "plan-star grid size-glyph cursor-pointer place-items-center text-11 leading-none",
          task.starred ? "text-accent" : "text-faint hover:text-muted",
        )
        .attr("type", "button")
        .attr("aria-pressed", task.starred ? "true" : "false")
        .attr("aria-label", task.starred ? `Unstar ${task.title}` : `Star ${task.title}`)
        .on("click", AppMessage.ChangedTask({ id: task.id, change: { starred: !task.starred } }))
        .children(task.starred ? "★" : "☆"),
      h.button
        .class(
          "min-w-0 cursor-pointer truncate-1 text-left text-13 hover:underline",
          leaving ? "text-muted line-through" : "text-strong",
        )
        .attr("type", "button")
        .on("click", ({ shift, meta, ctrl }) => {
          const next = clickSelection(picks, order, task.id, { shift, meta, ctrl })
          return next === null
            ? AppMessage.OpenedTask({ id: task.id })
            : AppMessage.PickedTasks(next)
        })
        .children(task.title),
      h.span.class("plan-me-area truncate-1 text-12 text-muted").children(area?.name ?? ""),
      h.span
        .class("text-right font-mono text-11", task.overdue ? "text-bad" : "text-muted")
        .children(late > 0 ? `${late}d over` : task.due ? dayLabel(task.due, today) : ""),
      h.span.class("plan-me-note truncate-1 text-12 text-muted").children(note ?? ""),
    )
}

/**
 * His rhythms due today and not yet kept, as one slim line: an open circle,
 * the name, its streak or its week. A click logs today's hit; the chip
 * leaves, and the notice at the foot offers Undo.
 */
const RhythmsToday = (h: Html.H<AppMessage>, rhythms: ReadonlyArray<RhythmView>) =>
  h.section
    .key("rhythms-today")
    .class("now-rhythms flex flex-wrap items-center gap-x-4 gap-y-1 px-page py-2", panelClass)
    .attr("aria-label", "Rhythms today")
    .children(
      h.h2.class("flex min-h-control flex-none items-center").children(Kicker(h, "Rhythms today")),
      h.ul.class("flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1").children(
        ...rhythms.map((rhythm) => {
          const words = chipWords(rhythm)
          return h.li
            .key(rhythm.id)
            .attr("data-menu", "")
            .on("contextmenu", ({ x, y }) => AppMessage.OpenedRhythmMenu({ id: rhythm.id, x, y }), {
              preventDefault: true,
            })
            .children(
              h.button
                .class(
                  "now-rhythm group flex h-control cursor-pointer items-center gap-2 rounded-control px-2 text-13 hover:bg-hover",
                )
                .attr("type", "button")
                .attr("title", `Log today's ${rhythm.name}`)
                .attr("aria-label", `Log today's ${rhythm.name}${words ? `, ${words}` : ""}`)
                .on("click", AppMessage.LoggedRhythm({ id: rhythm.id, undo: false }))
                .children(
                  h.span
                    .class("plan-rhythm-dot text-muted group-hover:text-accent")
                    .attr("aria-hidden", "true")
                    .children("○"),
                  h.span.class("text-strong").children(rhythm.name),
                  words !== "" && h.span.class("text-12 text-muted").children(words),
                ),
            )
        }),
      ),
      h.span.class("flex-none text-12 text-muted max-md:hidden").children("click to log"),
    )

/** What a slip opens: the task's sheet, or the project's page. */
const slipTarget = (model: AppModel, slip: NeedsMe["slipping"][number]) => {
  if (slip.kind === "task") return { open: AppMessage.OpenedTask({ id: slip.id }) }
  if (slip.kind === "project") return { href: href(projectRoute(slip.id)) }
  const milestone = model.plan?.milestones.find((one) => one.id === slip.id)
  return { href: href(milestone ? projectRoute(milestone.projectId) : planRoute()) }
}

/** Below the asks: what is the person's own, and what the bots carry that is slipping. */
const PlanLists = (h: Html.H<AppMessage>, model: AppModel) => {
  const needs = model.needsMe
  if (needs === null || model.planState === "absent") return []
  // His, from life and work: drawn from the Plan itself once it is here, so a
  // change shows at once; until then, as needs_me answered it.
  const onlyYou =
    model.plan !== null
      ? onlyYouOf(model.plan)
      : needs.onlyYou
          .filter((task) => task.status !== "done" && task.status !== "cancelled")
          .toSorted(byDay)
  // His rhythms due today: from the Plan once it is here, so a hit shows at once.
  const rhythmsToday =
    model.plan?.rhythms !== undefined
      ? rhythmsTodayOf(model.plan.rhythms)
      : rhythmsTodayOf(needs.rhythmsToday)
  return [
    onlyYou.length > 0 &&
      h.section
        .key("only-you")
        .class("list list-panel now-only-you overflow-hidden", panelClass)
        .attr("aria-label", "Only you")
        .children(
          h.div
            .class("list-head flex items-center gap-3 border-b border-line px-page py-2")
            .children(
              h.h2
                .class("flex min-h-control min-w-0 flex-1 items-center")
                .children(Kicker(h, "Only you", onlyYou.length)),
              h.span
                .class("truncate-1 text-12 text-muted max-md:hidden")
                .children("yours, from your life and your work, in one list"),
            ),
          h.ul
            .class(
              "flex flex-col py-1",
              onlyYou.length > 8 && "max-h-only-you overflow-y-auto overscroll-contain",
            )
            .children(...onlyYou.map((task) => MeLine(h, model, task))),
        ),
    rhythmsToday.length > 0 && RhythmsToday(h, rhythmsToday),
    h.section
      .key("slipping")
      .class("list list-panel now-slipping", panelClass)
      .attr("aria-label", "Slipping")
      .children(
        h.div
          .class(
            "list-head flex items-center gap-3 px-page py-2",
            needs.slipping.length > 0 && "border-b border-line",
          )
          .children(
            h.h2
              .class("flex min-h-control min-w-0 flex-1 items-center")
              .children(Kicker(h, "Slipping", needs.slipping.length || undefined)),
            h.span
              .class("truncate-1 text-12 text-muted max-md:hidden")
              .children(
                needs.slipping.length === 0
                  ? "nothing is slipping"
                  : "what your bots carry that is off its date",
              ),
            h.a
              .class("now-plan-link", buttonClass("quiet"), "no-underline")
              .attr("href", href(planRoute()))
              .children("Plan →"),
          ),
        needs.slipping.length > 0 &&
          h.ul.class("flex flex-col py-1").children(
            ...needs.slipping.slice(0, 5).map((slip) => {
              const target = slipTarget(model, slip)
              const body = [
                HealthMarkOf(h, slip.mark),
                h.span.class("truncate-1 text-13 text-strong").children(slip.title),
                h.span.class("plan-slip-why truncate-1 text-12 text-muted").children(slip.reason),
                h.span
                  .class("truncate-1 text-right text-12 text-muted")
                  .children(slip.bot ?? "to route"),
              ]
              return h.li.key(`${slip.kind}:${slip.id}`).children(
                "href" in target
                  ? h.a
                      .class("plan-slip-row min-h-row px-page text-ink no-underline hover:bg-hover")
                      .attr("href", target.href)
                      .children(...body)
                  : h.button
                      .class(
                        "plan-slip-row min-h-row w-full cursor-pointer px-page text-left hover:bg-hover",
                      )
                      .attr("type", "button")
                      .on("click", target.open)
                      .children(...body),
              )
            }),
          ),
        h.p
          .class(
            "now-rest px-page pb-2 text-12 text-muted",
            needs.slipping.length > 0 ? "pt-1" : "pt-0",
          )
          .children(
            needs.slipping.length > 0 ? "the rest is in hand: " : "in hand: ",
            h.a
              .class("text-muted hover:text-strong")
              .attr("href", href(planRoute()))
              .children(countsLine(needs.rest, model.plan ? noAreaOf(model.plan).length : 0)),
          ),
      ),
  ]
}

/**
 * Home: a row with the next meeting (with a calendar set up; else a sentence
 * counting what needs the person), the cards that need the person (oldest
 * first), then what is working, what finished a turn since they looked, what is quiet, and what is done: agents marked done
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
  const count = blocked.length
  // Until the fleet has answered once, nothing is known to need the person: no count, no "No agents yet".
  const loading = !world.fleetLoaded
  const focus = Math.min(model.focusCard, Math.max(0, count - 1))
  const meeting = shownMeeting(model)
  const pinned = pinnedOf(world, model.pins)
  const nowBody = h.div.class("now flex w-full max-w-page min-w-0 flex-col gap-4 px-page pt-4 pb-6")
  return h.div.class("view view-now ground flex min-h-full min-w-0 flex-col").children(
    // On a phone Now gets an app bar, for search, its "+" and what is pinned: each a tap away when the app opens.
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
      // With Plan on the tab bar, Settings is a gear here.
      controls: [
        SearchButton(h),
        model.planState !== "absent" && SettingsLink(h, model, { kind: "now" }),
        NewMenuButton(h, model.tip, "now"),
      ],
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
      ...PlanLists(h, model),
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
          .children(
            keyLabel("git-agent") === ""
              ? "No agents yet. Start one with the + below."
              : `No agents yet. Start one with the + below, or ${keyLabel("git-agent")}.`,
          ),
    ),
  )
}
