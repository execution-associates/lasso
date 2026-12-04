import { GroupName, Kicker } from "../ui/Kicker.ts"
import type { View } from "@effect/ui"
import { Icon, modeIcon } from "../icons.ts"
import { Html } from "@effect/ui/html"
import type { Bot, Terminal } from "@lasso/protocol"
import {
  type Ask,
  askerOf,
  closedWords,
  openAsks,
  threadsOf,
  titleOfThread,
  undoable,
} from "../domain/chat.ts"
import { doneItems, doneKey } from "../domain/done.ts"
import {
  agents,
  attention,
  childrenOf,
  isTerminal,
  starterOf,
  botState,
  byProject,
  idOf,
  needsCount,
  pinnedApart,
  pinnedOf,
  botPin,
  type Pinned,
  statusLine,
  markOf,
  rowTitleOf,
  byMachine,
  byPriority,
  projectOf,
  runningAgents,
  shells,
  unreadOf,
} from "../domain/fleet.ts"
import { dropOf } from "../domain/pinOrder.ts"
import { ago, elapsed } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import {
  agentRoute,
  agentsRoute,
  type AppRoute,
  askRoute,
  botRoute,
  botsRoute,
  href,
  nowRoute,
  parkedRoute,
  type Place,
  settingsRoute,
  threadRoute,
} from "../routes.ts"
import { Mark, MoreButton, NewAgentButton } from "../ui.ts"
import { focusedAsks, InboxButton } from "./Inbox.ts"
import { Badge } from "../ui/Badge.ts"
import { Tip } from "../ui/Tip.ts"
import { BotPicture } from "../ui/BotPicture.ts"
import { buttonClass } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { List, type Movable, Row, rowFoldClass } from "../ui/Row.ts"

/** Where a list of rows sits: the rail's 8px inset, or a page's padding. */
export type Inset = "rail" | "page"

/** The time at the right of an agent's row: how long it has worked or waited, or when it stopped. */
export const timeOf = (model: AppModel, terminal: Terminal): string => {
  const since = terminal.statusMs ?? terminal.createdMs
  const kind = attention(terminal)
  return kind === "working" || kind === "needs-you"
    ? elapsed(model.now - since)
    : ago(model.now, since)
}

/** What a bot asks the person, when it asks anything. */
export const botAsk = (model: AppModel, bot: Bot): string | undefined =>
  openAsks(model.world.asks).find((ask) => ask.bot === bot.name)?.question

/**
 * The ⋯ of a row: opens the same menu as a right click. It is itself hidden
 * until the row is hovered or focused (always shown on touch), so nothing
 * reads it as covering the time it takes the place of.
 */
const More = (h: Html.H<AppMessage>, title: string, target: string) =>
  MoreButton(
    h,
    `More for ${title}`,
    (x, y) => AppMessage.OpenedMenu({ target, x, y }),
    "row-more opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100",
  )

/** The menu a right click on a row opens. */
const contextOf = (target: string) => (x: number, y: number) =>
  AppMessage.OpenedMenu({ target, x, y })

/**
 * An agent's row: one line, and a second only for what it asks. Its child
 * terminals nest beneath it, folded with a count, as herdr-core's
 * parent/child model has them. Every agent row has the 16px gutter, holding
 * the fold when it has children, so all titles line up.
 */
export const AgentRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  place: Place,
  inset: Inset = "rail",
  /** In the flat list there are no project subheads: the row names its project. */
  withProject = false,
  /** In Pinned: how the row moves there. */
  pin?: PinRow,
) => {
  const kind = isTerminal(terminal) ? "terminal" : attention(terminal)
  const kids = childrenOf(model.world, terminal.address)
  const section = `kids:${terminal.address}`
  const open = model.folded[section] !== true
  const id = idOf(terminal)
  const title = rowTitleOf(terminal)
  const target = `agent:${id}`
  const here = place.kind === "agent" && place.id === id
  const asks = kind === "needs-you"
  const end = isTerminal(terminal) ? "" : timeOf(model, terminal)
  const project = withProject ? projectOf(terminal) : ""
  // On a page, where it stays among its kind, a pinned one has a small pin after its title.
  const pinned = inset === "page" && model.pins.includes(terminal.address)
  const row = Row(h, {
    key: terminal.address,
    href: href(agentRoute(id)),
    mark: Mark(h, kind === "terminal" ? kind : markOf(terminal, model.seen)),
    title:
      (kids.length > 0 && !open) || project !== "" || pinned
        ? h.span.class("flex min-w-0 items-baseline gap-2").children(
            // The title keeps its width and the project takes what is left:
            // a long project name never squeezes the title away.
            h.span.class("min-w-0 max-w-full shrink-0 truncate-1").children(title),
            pinned &&
              h.span
                .class("row-pin flex-none self-center text-muted [&_svg]:size-3")
                .attr("role", "img")
                .attr("title", "Pinned")
                .attr("aria-label", "pinned")
                .children(Icon(h, "pin")),
            kids.length > 0 &&
              !open &&
              Badge(h, String(kids.length), "outline", "row-kids").attr(
                "aria-label",
                `${kids.length} terminals`,
              ),
            project !== "" &&
              h.span
                .class("row-project min-w-0 shrink truncate-1 text-12 font-normal text-muted")
                .children(project),
          )
        : title,
    titleText: title,
    titleTone: asks ? "strong" : "ink",
    mono: kind === "terminal",
    second: asks ? statusLine(terminal) : undefined,
    meta: end !== "" ? h.span.class("row-time").children(end) : undefined,
    actions: [More(h, title, target)],
    gutter:
      kids.length > 0
        ? {
            fold: h.button
              .class(rowFoldClass)
              .attr("type", "button")
              .attr("aria-expanded", open ? "true" : "false")
              .attr("aria-label", `${open ? "Hide" : "Show"} the terminals of ${title}`)
              .on("click", AppMessage.ToggledRailSection({ section }))
              .children(Icon(h, "chevron")),
          }
        : pin
          ? { fold: pin.grip }
          : true,
    here,
    inset,
    hook: cx(
      here && "row-here",
      asks && "row-asks",
      kind === "terminal" && "row-terminal",
      kids.length > 0 && "row-parent",
      pin && "row-pinned",
    ),
    context: contextOf(target),
    ...(pin ? { movable: pin.movable } : {}),
  })
  const pressed = pin ? row.on("pointerdown", pin.press) : row
  if (kids.length === 0 || !open) return [pressed]
  return [
    pressed,
    ...kids.map((child) => {
      const childTitle = rowTitleOf(child)
      const childTarget = `agent:${idOf(child)}`
      return Row(h, {
        key: child.address,
        // A child opens as a split on its parent's page.
        href: href(agentRoute(id)),
        title: h.span
          .class("flex min-w-0 items-center gap-1")
          .children(
            h.span.class("row-glyph grid flex-none place-items-center").children(Icon(h, "prompt")),
            h.span.class("min-w-0 truncate-1").children(childTitle),
          ),
        titleText: childTitle,
        meta: h.span.class("row-time").children(starterOf(child) === "agent" ? "agent" : "you"),
        actions: [More(h, childTitle, childTarget)],
        gutter: true,
        child: true,
        inset,
        hook: "row-child row-terminal",
        context: contextOf(childTarget),
      })
    }),
  ]
}

const needsFirst = <A>(items: ReadonlyArray<A>, needs: (a: A) => boolean): ReadonlyArray<A> =>
  items.toSorted((a, b) => Number(needs(b)) - Number(needs(a)))

/**
 * A group's head: a fold (its chevron in the marks' column) over its name, an
 * action at the right. A click folds it, kept like a section's fold; a right
 * click opens the group's menu when it has one.
 */
const GroupHead = (
  h: Html.H<AppMessage>,
  name: string,
  inset: Inset,
  fold: { readonly key: string; readonly open: boolean },
  action?: View.Input<AppMessage, never>,
  /** The menu target a right click opens, if the group has one. */
  menu?: string,
) => {
  const head = h.div
    .class(
      "group-head flex items-center gap-2",
      inset === "page" ? "min-h-row px-page pt-2" : "h-8 px-2",
    )
    .children(
      h.button
        .class(
          "group-fold flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control text-left hover:text-strong focus-visible:-outline-offset-2",
        )
        .attr("type", "button")
        .attr("aria-expanded", fold.open ? "true" : "false")
        .attr("title", menu === undefined ? undefined : "Click to fold, right-click for more")
        .on("click", AppMessage.ToggledRailSection({ section: fold.key }))
        .children(
          h.span
            .class(
              "caret grid w-gutter flex-none scale-75 place-items-center text-muted transition-transform",
              fold.open && "caret-open rotate-90",
            )
            .attr("aria-hidden", "true")
            .children(Icon(h, "chevron")),
          h.span.class("min-w-0 flex-1").children(GroupName(h, name)),
        ),
      action ?? false,
    )
  return menu === undefined
    ? head
    : head.on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: menu, x, y }), {
        preventDefault: true,
      })
}

/** A group's menu target: the group's name and its terminals, for "Close all". */
export const groupMenuTarget = (name: string, ids: ReadonlyArray<string>): string =>
  `group:${JSON.stringify({ name, ids })}`

/** The agents, grouped by project; groups and rows that need him come first. */
export const AgentGroups = (
  h: Html.H<AppMessage>,
  model: AppModel,
  place: Place,
  inset: Inset = "rail",
  /** The agents, or the plain terminals: each is its own section, grouped the same way. */
  which: "agents" | "terminals" = "agents",
) => {
  const asks = (t: Terminal) => attention(t) === "needs-you"
  // What the person pinned: in the rail it sits in Pinned, above Agents; on a
  // page it sits on top, in their order. The rest keep their order.
  const { pinned: kept, rest: listed } = pinnedApart(
    which === "agents" ? runningAgents(model.world) : shells(model.world),
    model.pins,
  )
  const pinned = inset === "rail" ? [] : kept
  // Most urgent first, flat: what a person switching between a few live sessions wants.
  if (which === "agents" && model.agentOrder === "priority")
    return [
      h.section
        .key("priority")
        .class("group agents-priority")
        .attr("aria-label", "By priority")
        .children(
          List(
            h,
            { hook: "rows" },
            ...[...pinned, ...byPriority(listed, model.seen)].flatMap((terminal) =>
              AgentRow(h, model, terminal, place, inset, true),
            ),
          ),
        ),
    ]
  // Grouped, the pinned ones are a list of their own above the groups, each naming its project.
  const top =
    pinned.length === 0
      ? []
      : [
          h.section
            .key(`pinned:${which}`)
            .class("group group-pinned", inset === "page" && "pb-1")
            .attr("aria-label", "Pinned")
            .children(
              List(
                h,
                { hook: "rows" },
                ...pinned.flatMap((terminal) => AgentRow(h, model, terminal, place, inset, true)),
              ),
            ),
        ]
  // This machine's groups first, named by its hostname; what asks first within each machine.
  const groups = byMachine(
    needsFirst(byProject(listed, model.world.core), (group) => group.terminals.some(asks)),
  )
  return [
    ...top,
    ...groups.map((group) => {
      const project = model.world.projects.find((one) => one.name === group.name.split(" · ")[0])
      const foldKey = `group:${which}:${group.name}`
      const open = model.folded[foldKey] !== true
      return h.section
        .key(group.name)
        .class(
          "group group/grp",
          inset === "page" && "pb-1 not-first:border-t not-first:border-line",
        )
        .attr("aria-label", group.name)
        .children(
          GroupHead(
            h,
            group.name,
            inset,
            { key: foldKey, open },
            project &&
              h.button
                .class(
                  "group-new",
                  buttonClass("quiet"),
                  "opacity-0 group-hover/grp:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100",
                )
                .attr("type", "button")
                .attr("aria-label", `New agent in ${group.name}`)
                .on("click", AppMessage.ClickedNewAgent({ path: project.path }))
                .children("New"),
            // Plain terminals close in a batch from their group; agents stay one at a time,
            // since closing one can lose its uncommitted work and asks first.
            which === "terminals"
              ? groupMenuTarget(
                  group.name,
                  group.terminals.map((terminal) => idOf(terminal)),
                )
              : undefined,
          ),
          open &&
            List(
              h,
              { hook: "rows" },
              ...needsFirst(group.terminals, asks).flatMap((terminal) =>
                AgentRow(h, model, terminal, place, inset),
              ),
            ),
        )
    }),
  ]
}

/**
 * How the agents are listed, as herdr offers it: a word at the head of the
 * Agents section, "priority" or "grouped", that flips on a click.
 */
export const AgentOrderToggle = (h: Html.H<AppMessage>, model: AppModel) =>
  h.button
    .class(
      "agent-order flex-none cursor-pointer px-1 font-mono text-11 lowercase text-muted hover:text-strong",
    )
    .attr("type", "button")
    .attr(
      "aria-label",
      model.agentOrder === "priority"
        ? "Agents by priority; list them by project"
        : "Agents by project; list them by priority",
    )
    .attr("title", "Order: by priority, or grouped by project")
    .on("click", AppMessage.ToggledAgentOrder())
    .children(model.agentOrder)

/** The rail's Done section: opening it scrolls the rail until all of it shows. */
export const doneSection = Html.ref("Rail.doneSection", "section")

/** A pinned row's link, by its pin key: focus follows it as it moves, and a drag measures it. */
export const pinLink = Html.ref("Rail.pinLink", "a")

/** What a row in Pinned carries to move there: its grip, its keys and how a drag shows it. */
interface PinRow {
  readonly grip: View.Input<AppMessage, never>
  readonly movable: Movable<AppMessage>
  readonly press: (event: {
    readonly button: number
    readonly pointerType: string
    readonly y: number
    readonly alt: boolean
    readonly ctrl: boolean
    readonly meta: boolean
    readonly shift: boolean
  }) => AppMessage | undefined
}

/** The grip in a pinned row's gutter: what a touch drags (the rest of the row scrolls the list). */
const Grip = (h: Html.H<AppMessage>, key: string) =>
  h.span
    .class(
      "row-grip grid h-control w-gutter cursor-grab touch-none place-items-center text-muted",
      "opacity-0 group-hover/row:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100",
    )
    .attr("aria-hidden", "true")
    .attr("title", "Drag to reorder · Alt+↑/↓")
    .on("pointerdown", ({ button, y }) =>
      button === 0 ? AppMessage.PressedPinRow({ key, y }) : undefined,
    )
    .children(h.span.class("row-grip-dots font-mono text-11 leading-none").children("⋮⋮"))

/** The fold key that shows a bot's threads in the rail. Unlike the other folds, true means shown: they start folded. */
export const botThreadsKey = (name: string): string => `bot-threads:${name}`

/**
 * A bot's row: name, state, unread count; one that asks shows its ask beneath and its mark.
 * In the rail, a bot with threads has a fold in its gutter that lists them beneath it,
 * the one last opened first.
 */
const BotRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  bot: Bot,
  place: Place,
  inset: Inset,
  pin?: PinRow,
) => {
  const state = botState(model.world, bot)
  // A stopped bot reads as off: its name and picture dimmed, "stopped" beside it.
  const off = state === "stopped"
  const unread = unreadOf(model.world, bot.name)
  const ask = botAsk(model, bot)
  const target = `bot:${bot.name}`
  const threads = inset === "rail" ? threadsOf(model.world.threads, bot.name, {}) : []
  const foldKey = botThreadsKey(bot.name)
  const open = threads.length > 0 && model.folded[foldKey] === true
  // The bot's row is lit on its own page; on one of its threads, that thread's row is, when it shows.
  const inThread = place.kind === "bot" && place.name === bot.name && place.thread !== null
  const here =
    place.kind === "bot" &&
    place.name === bot.name &&
    !(open && inThread && threads.some((one) => one.id === place.thread))
  // On a page, where it stays among the bots, a pinned one has a small pin after its name.
  const pinned = inset === "page" && model.pins.includes(botPin(bot.name))
  const row = Row(h, {
    key: bot.name,
    href: href(botRoute(bot.name)),
    mark: Mark(h, state),
    title: h.span
      .class("flex min-w-0 items-center gap-2")
      .children(
        h.span
          .class(off && "opacity-50 grayscale")
          .children(BotPicture(h, bot.name, { rev: model.pictureRev[bot.name] ?? 0 })),
        h.span.class("min-w-0 truncate-1").children(bot.name),
        pinned &&
          h.span
            .class("row-pin flex-none text-muted [&_svg]:size-3")
            .attr("role", "img")
            .attr("title", "Pinned")
            .attr("aria-label", "pinned")
            .children(Icon(h, "pin")),
      ),
    titleText: bot.name,
    titleTone: off ? "muted" : ask !== undefined ? "strong" : "ink",
    second: ask === undefined ? undefined : `Asks: ${ask}`,
    meta:
      unread > 0
        ? Badge(h, String(unread), "accent", "row-count")
        : off
          ? h.span.class("row-time").children("stopped")
          : undefined,
    actions: [More(h, bot.name, target)],
    gutter:
      threads.length > 0
        ? {
            fold: h.button
              .class(rowFoldClass)
              .attr("type", "button")
              .attr("aria-expanded", open ? "true" : "false")
              .attr("aria-label", `${open ? "Hide" : "Show"} the threads of ${bot.name}`)
              .on("click", AppMessage.ToggledRailSection({ section: foldKey }))
              .children(Icon(h, "chevron")),
          }
        : pin
          ? { fold: pin.grip }
          : true,
    here,
    inset,
    hook: cx(
      here && "row-here",
      ask !== undefined && "row-asks",
      pin && "row-pinned",
      threads.length > 0 && "row-parent",
    ),
    context: contextOf(target),
    ...(pin ? { movable: pin.movable } : {}),
  })
  const pressed = pin ? row.on("pointerdown", pin.press) : row
  if (!open) return [pressed]
  const asking = openAsks(model.world.asks)
  return [
    pressed,
    ...threads.map((thread) => {
      const title = titleOfThread(thread)
      const threadHere = inThread && place.thread === thread.id
      const asks = asking.some(
        (one) => one.thread_id === thread.id || one.discussion_thread_id === thread.id,
      )
      const count = model.world.unread[thread.id] ?? 0
      const threadTarget = `thread:${thread.id}`
      return Row(h, {
        key: `thread:${thread.id}`,
        href: href(threadRoute(bot.name, thread.id)),
        // Under the bot's name, past its picture (16px and the 8px gap).
        title: h.span.class("block truncate-1 pl-6").children(title),
        titleText: title,
        titleTone: asks || threadHere ? "strong" : "muted",
        mono: false,
        meta:
          count > 0
            ? Badge(h, String(count), "accent", "row-count")
            : asks
              ? h.span.class("row-time text-accent").children("asks")
              : undefined,
        actions: [More(h, title, threadTarget)],
        gutter: true,
        child: true,
        here: threadHere,
        inset,
        hook: cx("row-child row-thread", threadHere && "row-here", asks && "row-asks"),
        context: contextOf(threadTarget),
      })
    }),
  ]
}

/**
 * The bots, by name: in the rail, those not pinned (Pinned holds the rest);
 * on the Bots page, every bot, the pinned ones first in the person's order.
 */
export const BotRows = (
  h: Html.H<AppMessage>,
  model: AppModel,
  place: Place,
  inset: Inset = "rail",
) => {
  const isPinned = (bot: Bot) => model.pins.includes(botPin(bot.name))
  const pinned = model.pins.flatMap((key) =>
    model.world.bots.filter((bot) => botPin(bot.name) === key),
  )
  const rest = model.world.bots.filter((bot) => !isPinned(bot))
  return List(
    h,
    { hook: "rows", label: "Bots" },
    ...(inset === "rail" ? rest : [...pinned, ...rest]).flatMap((bot) =>
      BotRow(h, model, bot, place, inset),
    ),
  )
}

/**
 * Pinned, in the rail between Now and Agents: the bots, agents and terminals
 * the person pinned, in the order they put them in (dragged, or Alt+↑/↓ on a
 * row), kept by lasso for every device. Each keeps its own row; an agent names
 * its project, as it has no group here. A row that asks keeps its place, since
 * a list that reorders itself would undo the person's own order.
 */
export const PinnedRows = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const items = pinnedOf(model.world, model.pins)
  const drag = model.pinDrag
  const drop =
    drag?.active === true
      ? dropOf(
          items.map((one) => one.key),
          drag,
        )
      : null
  const pinOf = (key: string): PinRow => ({
    grip: Grip(h, key),
    movable: {
      ref: pinLink.at(key),
      move: (by) => AppMessage.MovedPin({ key, by }),
      lifted: drag?.active === true && drag.name === key,
      drop: drop?.at === key ? drop.side : undefined,
    },
    // A mouse or pen drags the whole row; a touch only the grip, so the list still scrolls.
    press: ({ button, pointerType, y, alt, ctrl, meta, shift }) =>
      button === 0 && pointerType !== "touch" && !alt && !ctrl && !meta && !shift
        ? AppMessage.PressedPinRow({ key, y })
        : undefined,
  })
  return List(
    h,
    { hook: "rows", label: "Pinned" },
    ...items.flatMap((one: Pinned) =>
      one.kind === "bot"
        ? BotRow(h, model, one.bot, place, "rail", pinOf(one.key))
        : AgentRow(h, model, one.terminal, place, "rail", true, pinOf(one.key)),
    ),
  ).on("pointermove", ({ y }) => (drag !== null ? AppMessage.MovedPinDrag({ y }) : undefined))
}

/** Where a settled ask is taken up again: its thread (its own, once it has one), or the agent that asked. */
export const doneAskRoute = (ask: Ask): AppRoute =>
  ask.agent !== undefined
    ? askRoute(ask)
    : threadRoute(ask.bot, ask.discussion_thread_id ?? ask.thread_id)

/** The time at a Done row's right, or its action in its place on hover (always on touch). */
const DoneMeta = (h: Html.H<AppMessage>, time: string, action: View.Input<AppMessage, never>) =>
  h.span
    .class("flex items-center")
    .children(
      h.span
        .class(
          action === false
            ? "row-time"
            : "row-time group-hover/row:hidden group-focus-within/row:hidden pointer-coarse:hidden max-md:hidden",
        )
        .children(time),
      action !== false &&
        h.span
          .class(
            "hidden group-hover/row:flex group-focus-within/row:flex pointer-coarse:flex max-md:flex",
          )
          .children(action),
    )

/**
 * Done: the agents marked done, each with its Resume, and the asks settled
 * lately, each saying how it ended (Undo while a dismissal can be taken
 * back), newest first, all of them: the rail keeps it to eight rows and
 * scrolls the rest.
 */
export const DoneRows = (
  h: Html.H<AppMessage>,
  model: AppModel,
  inset: Inset = "rail",
  place?: Place,
) => {
  const shown = doneItems(model.world)
  const rowAction = (label: string, aria: string, message: AppMessage) =>
    h.button
      .class("row-action", buttonClass("secondary"))
      .attr("type", "button")
      .attr("aria-label", aria)
      .on("click", message)
      .children(label)
  // The rail keeps Done to eight rows and scrolls the rest; a page shows it whole.
  return h.div
    .class(
      "done-list flex flex-col",
      inset === "rail" && "max-h-done overflow-y-auto overflow-x-hidden overscroll-contain",
    )
    .children(
      List(
        h,
        { hook: "rows" },
        ...shown.map((item) => {
          if (item.kind === "agent") {
            const parked = item.parked
            return Row(h, {
              key: doneKey(item),
              // Its page shows its conversation without resuming it.
              href: href(parkedRoute(parked.id)),
              here: place?.kind === "parked" && place.id === parked.id,
              mark: Mark(h, "parked"),
              title: parked.title,
              titleText: `${parked.title}: ${parked.summary ?? "done"}`,
              meta: DoneMeta(
                h,
                ago(model.now, parked.parkedMs),
                rowAction(
                  "Resume",
                  `Resume ${parked.title}`,
                  AppMessage.ClickedResume({ id: parked.id }),
                ),
              ),
              actions: [More(h, parked.title, `parked:${parked.id}`)],
              gutter: true,
              inset,
              hook: "row-parked row-done",
              context: contextOf(`parked:${parked.id}`),
            })
          }
          const ask = item.ask
          const how = closedWords(ask)
          return Row(h, {
            key: doneKey(item),
            href: href(doneAskRoute(ask)),
            mark: Mark(h, "ask"),
            title: ask.question,
            titleText: `${askerOf(ask)}: ${ask.question} · ${how}`,
            titleTone: "muted",
            meta: DoneMeta(
              h,
              ago(model.now, item.ms),
              undoable(ask, model.now) &&
                rowAction(
                  "Undo",
                  `Undo dismissing ${askerOf(ask)}'s question`,
                  AppMessage.ClickedReopenAsk({ id: ask.id }),
                ),
            ),
            gutter: true,
            inset,
            hook: "row-ask-done row-done",
          })
        }),
      ),
    )
}

/** A rail section's head: a fold (its chevron in the rows' gutter), its name and count, and an action. */
const SectionHead = (
  h: Html.H<AppMessage>,
  model: AppModel,
  section: string,
  label: string,
  /** Absent while its list has not been read: no count rather than a 0 that is not true yet. */
  count: number | undefined,
  extra?: View.Input<AppMessage, never>,
) => {
  const open = model.folded[section] !== true
  return h.div.class("rail-head flex h-8 items-center gap-2 pr-2").children(
    h.button
      .class(
        "rail-fold flex h-control min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control pl-2 text-muted hover:text-strong focus-visible:-outline-offset-2",
      )
      .attr("type", "button")
      .attr("aria-expanded", open ? "true" : "false")
      .on("click", AppMessage.ToggledRailSection({ section }))
      .children(
        h.span
          .class(
            "caret grid w-gutter flex-none scale-75 place-items-center transition-transform",
            open && "caret-open rotate-90",
          )
          .attr("aria-hidden", "true")
          .children(Icon(h, "chevron")),
        Kicker(h, label, count, "rail-head-label"),
      ),
    extra ?? false,
  )
}

/** The rail's toggle: a drawn sidebar, 28px. */
const RailToggle = (h: Html.H<AppMessage>, open: boolean) =>
  h.button
    .class("icon rail-toggle", buttonClass("icon"))
    .attr("type", "button")
    .attr("aria-label", open ? "Hide the sidebar" : "Show the sidebar")
    .attr("title", open ? "Hide the sidebar (⌘B)" : "Show the sidebar (⌘B)")
    .on("click", AppMessage.ToggledRail())
    .children(
      h.span
        .class("rail-toggle-bars block h-3 w-3 border border-l-4 border-current")
        .attr("aria-hidden", "true"),
    )

/**
 * Now, lasso's home, as an icon beside the rail's wordmark (and at the top
 * of the folded strip): in the rail its count beside it while anything needs
 * the person; lit while it is the page on screen.
 */
const NowLink = (h: Html.H<AppMessage>, needs: number, here: boolean, hook: string) =>
  h.a
    .class(
      hook,
      hook === "strip-now"
        ? "grid size-control flex-none place-items-center rounded-control no-underline"
        : "flex h-control flex-none items-center gap-1 rounded-control px-1 no-underline",
      here ? "row-here bg-here text-strong" : "text-ink hover:bg-hover hover:text-strong",
    )
    .attr("href", href(nowRoute))
    .attr("aria-label", needs > 0 ? `Now, ${needs} need you` : "Now")
    .attr("title", "Now · ⌘U")
    .attr("aria-keyshortcuts", "Meta+U Control+U")
    .attr("aria-current", here ? "page" : undefined)
    .children(
      Icon(h, "now"),
      // The strip is one icon wide: the count is the rail's alone (its label still says it).
      needs > 0 &&
        hook !== "strip-now" &&
        Badge(h, String(needs), "accent", "row-count").attr("aria-hidden", "true"),
    )

/**
 * The left rail: the wordmark with Now beside it, what is pinned, the bots,
 * the agents by project, what is done, then the jump field, and the rail's
 * fold and Settings at the foot. The rail is a ground;
 * each of its bands is a plate.
 */
export const Rail = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  const pinned = pinnedOf(model.world, model.pins)
  // Each section counts what it lists: what is pinned has left it for Pinned.
  const unpinned = <A>(items: ReadonlyArray<A>, key: (a: A) => string) =>
    items.filter((one) => !model.pins.includes(key(one)))
  const bots = unpinned(model.world.bots, (bot) => botPin(bot.name))
  const running = unpinned(runningAgents(model.world), (one) => one.address)
  const plain = unpinned(shells(model.world), (one) => one.address)
  const section = (
    name: string,
    head: View.Input<AppMessage, never>,
    body: View.Input<AppMessage, never>,
    /** Done: pushed to the foot of the list, flush with it when folded. */
    atFoot = false,
  ) => {
    const folded = model.folded[name.toLowerCase()] === true
    const plate = atFoot ? h.section.ref(doneSection) : h.section
    return plate
      .class(
        "rail-section border-t border-line bg-plate-deep pt-1",
        folded && atFoot ? "pb-0" : "pb-2",
        atFoot && "mt-auto",
      )
      .attr("aria-label", name)
      .children(head, folded ? false : body)
  }
  return h.nav
    .class(
      "rail ground flex h-full w-rail flex-none flex-col border-r border-line bg-plate-deep max-md:hidden",
    )
    .attr("aria-label", "Lasso")
    .children(
      h.div
        .class("rail-band flex flex-none flex-col bg-plate-deep")
        .children(
          h.div
            .class("rail-top flex h-bar items-center gap-2 pl-4 pr-2")
            .children(
              h.a
                .class(
                  "wordmark font-display text-18 font-bold uppercase tracking-label text-strong no-underline",
                )
                .attr("href", href(nowRoute))
                .children("Lasso"),
              NowLink(h, needs, place.kind === "now", "rail-now"),
            ),
        ),
      h.div
        .class("rail-scroll flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden")
        .children(
          pinned.length > 0 &&
            section(
              "Pinned",
              SectionHead(h, model, "pinned", "Pinned", pinned.length),
              PinnedRows(h, model, place),
            ),
          section(
            "Agents",
            SectionHead(
              h,
              model,
              "agents",
              "Agents",
              model.world.fleetLoaded ? running.length : undefined,
              // New agent is the rail foot's +; the heading keeps only the order.
              [AgentOrderToggle(h, model)],
            ),
            h.div.class("flex flex-col gap-1").children(AgentGroups(h, model, place)),
          ),
          section(
            "Bots",
            SectionHead(h, model, "bots", "Bots", model.world.botsLoaded ? bots.length : undefined),
            BotRows(h, model, place),
          ),
          plain.length > 0 &&
            section(
              "Terminals",
              SectionHead(
                h,
                model,
                "terminals",
                "Terminals",
                model.world.fleetLoaded ? plain.length : undefined,
              ),
              h.div
                .class("flex flex-col gap-1")
                .children(AgentGroups(h, model, place, "rail", "terminals")),
            ),
          doneItems(model.world).length > 0 &&
            section(
              "Done",
              SectionHead(h, model, "done", "Done", doneItems(model.world).length),
              DoneRows(h, model, "rail", place),
              true,
            ),
        ),
      // The jump field, just above the foot.
      h.div
        .class("rail-jump flex flex-none flex-col border-t border-line bg-plate-deep py-2")
        .children(
          h.button
            .class(
              "jump mx-2 flex h-control cursor-pointer items-center justify-between rounded-input border border-input bg-fill pl-3 pr-1 text-13 text-muted",
              "hover:border-input-hover hover:text-ink",
            )
            .attr("type", "button")
            .on("click", AppMessage.OpenedPalette())
            .children(h.span.children("Jump to"), h.kbd.children("⌘K")),
        ),
      h.div
        .class(
          "rail-foot flex h-footer flex-none items-center gap-2 border-t border-line bg-plate-deep px-2",
        )
        .children(
          // The rail's fold, first in its foot; folded, it is the strip's last icon.
          RailToggle(h, true),
          h.a
            .class(
              "rail-settings",
              buttonClass("icon"),
              place.kind === "settings" ? "row-here bg-here text-strong" : "text-ink",
            )
            .attr("href", href(settingsRoute()))
            .attr("aria-label", "Settings")
            .attr("title", "Settings")
            .attr("aria-current", place.kind === "settings" ? "page" : undefined)
            .children(Icon(h, "gear")),
          AppearanceToggle(h, model),
          h.span.class("flex-1").attr("aria-hidden", "true"),
          // The Inbox's door beside the +: lit while the one on screen asks.
          InboxButton(h, focusedAsks(model), model.tip, "rail"),
          NewAgentButton(h, model.tip, "rail"),
        ),
    )
}

const modeWords = { system: "System", light: "Light", dark: "Dark" } as const

/** The keyboard shortcuts, beside the appearance in the rail's foot; ? and ⌘? open them too. */
export const KeysButton = (h: Html.H<AppMessage>, model: AppModel) =>
  Tip(h, {
    id: "keys",
    shown: model.tip,
    onOpen: AppMessage.OpenedTip({ id: "keys" }),
    onClose: AppMessage.ClosedTip({ id: "keys" }),
    trigger: (tooltip) =>
      tooltip
        .trigger(h.button.class("icon keys-button", buttonClass("icon")))
        .attr("type", "button")
        .attr("aria-label", "Keyboard shortcuts · ⌘?")
        .attr("aria-keyshortcuts", "Meta+Shift+? Control+Shift+?")
        .on("click", AppMessage.OpenedHelp())
        .children(Icon(h, "keys")),
    content: ["Keyboard shortcuts · ", h.kbd.children("⌘?")],
  })

/**
 * The appearance in the rail's foot: an icon of the mode it is in now (a sun,
 * a moon, a half-filled circle for System). A click opens the three choices
 * and the way to Settings; ⌘⇧L still steps through them.
 */
export const AppearanceToggle = (h: Html.H<AppMessage>, model: AppModel) => {
  const mode = model.appearance.mode
  return Tip(h, {
    id: "appearance",
    shown: model.menu?.target === "appearance" ? null : model.tip,
    onOpen: AppMessage.OpenedTip({ id: "appearance" }),
    onClose: AppMessage.ClosedTip({ id: "appearance" }),
    trigger: (tooltip) =>
      tooltip
        .trigger(h.button.class("icon mode-toggle", buttonClass("icon")))
        .attr("type", "button")
        .attr("data-mode", mode)
        .attr(
          "aria-label",
          `Appearance: ${modeWords[mode]}. Click for the next, right-click for every choice · ⌘⇧L`,
        )
        .attr("aria-expanded", model.menu?.target === "appearance" ? "true" : "false")
        .attr("aria-keyshortcuts", "Meta+Shift+L Control+Shift+L")
        // A click steps System → Light → Dark; a right click (or the menu key)
        // opens every choice and the way to Settings. From the keyboard there is
        // no pointer: that menu rises from the foot's left end.
        .on("click", () => AppMessage.CycledMode())
        .on(
          "contextmenu",
          ({ x, y }) =>
            AppMessage.OpenedMenu({
              target: "appearance",
              x: x === 0 && y === 0 ? 12 : x,
              y: x === 0 && y === 0 ? 4000 : y,
            }),
          { preventDefault: true },
        )
        .children(Icon(h, modeIcon[mode])),
    content: [
      `${modeWords[mode]} · click for the next, right-click for all · `,
      h.kbd.children("⌘⇧L"),
    ],
  })
}

/** What a pinned one's mark says in the strip: only what wants a look, so a calm strip stays calm. */
const loudMarks: ReadonlyArray<string> = ["needs-you", "working", "starting", "error"]

/**
 * A pinned one in the strip (and in Now's phone bar): its face in a 32px square, a bot's picture or an
 * agent's initial on a tile (a terminal's prompt glyph), with its mark at the
 * corner while it works, asks or fails. Its name is the tip.
 */
export const StripPin = (
  h: Html.H<AppMessage>,
  model: AppModel,
  one: Pinned,
  place: Place,
  /** Which strip it sits in: both are drawn at once (CSS shows one), so each tip needs its own id. */
  where: "rail" | "now" = "rail",
) => {
  const tip = `${where === "rail" ? "" : `${where}-`}pin:${one.key}`
  const label = one.kind === "bot" ? one.bot.name : rowTitleOf(one.terminal)
  const kind =
    one.kind === "bot"
      ? botState(model.world, one.bot)
      : isTerminal(one.terminal)
        ? "terminal"
        : markOf(one.terminal, model.seen)
  const here =
    one.kind === "bot"
      ? place.kind === "bot" && place.name === one.bot.name
      : place.kind === "agent" && place.id === idOf(one.terminal)
  const face =
    one.kind === "bot"
      ? h.span
          .class("grid place-items-center", kind === "stopped" && "opacity-50 grayscale")
          .children(
            BotPicture(h, one.bot.name, {
              rev: model.pictureRev[one.bot.name] ?? 0,
              size: "head",
            }),
          )
      : h.span
          .class(
            "grid size-6 place-items-center rounded-control border border-line bg-fill font-label text-11 font-bold uppercase text-strong",
          )
          .attr("aria-hidden", "true")
          .children(isTerminal(one.terminal) ? Icon(h, "prompt") : label.slice(0, 1))
  return Tip(h, {
    id: tip,
    shown: model.tip,
    onOpen: AppMessage.OpenedTip({ id: tip }),
    onClose: AppMessage.ClosedTip({ id: tip }),
    align: "start",
    trigger: (tooltip) =>
      tooltip
        .trigger(
          h.a.class(
            "strip-pin relative grid size-8 flex-none place-items-center rounded-control no-underline",
            here ? "row-here bg-here" : "hover:bg-hover",
          ),
        )
        .attr(
          "href",
          href(one.kind === "bot" ? botRoute(one.bot.name) : agentRoute(idOf(one.terminal))),
        )
        .attr("aria-label", label)
        .attr("aria-current", here ? "page" : undefined)
        .children(
          face,
          loudMarks.includes(kind) &&
            h.span.class("strip-pin-mark absolute right-0 top-0 grid").children(Mark(h, kind)),
        ),
    content: label,
  })
}

/** The rail folded to a strip: Now, what is pinned, and at the foot search, the Inbox, a new agent and the toggle that unfolds it. */
export const RailStrip = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  const pinned = pinnedOf(model.world, model.pins)
  return h.nav
    .class(
      "rail-strip ground flex h-full flex-none flex-col items-center gap-2 border-r border-line bg-plate-deep p-2 max-md:hidden",
    )
    .attr("aria-label", "Lasso")
    .children(
      NowLink(h, needs, place.kind === "now", "strip-now"),
      pinned.length > 0 &&
        h.div
          .class(
            "strip-pins flex min-h-0 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden border-t border-line pt-2",
          )
          .attr("aria-label", "Pinned")
          .children(...pinned.map((one) => StripPin(h, model, one, place))),
      h.span.class("strip-fill flex-1"),
      // At the foot: search, the Inbox, then a new agent.
      h.button
        .class(
          "strip-jump grid size-control cursor-pointer place-items-center border border-faint text-muted hover:border-accent hover:text-accent",
        )
        .attr("type", "button")
        .attr("aria-label", "Jump to · ⌘K")
        .attr("title", "Jump to (⌘K)")
        .on("click", AppMessage.OpenedPalette())
        .children(Icon(h, "search")),
      InboxButton(h, focusedAsks(model), model.tip, "strip"),
      NewAgentButton(h, model.tip, "strip"),
      RailToggle(h, false),
    )
}

/** Below 860px: Now, Bots, Agents and Settings along the bottom, 56px, on every page, so any page can reach the others. */
export const TabBar = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  const botsNeed = model.world.bots.filter(
    (bot) => botState(model.world, bot) === "needs-you",
  ).length
  const agentsNeed = agents(model.world).filter((t) => attention(t) === "needs-you").length
  const tab = (to: string, label: string, on: boolean, count: number) =>
    h.a
      .class(
        "tabbar-tab flex min-h-touch-2 min-w-0 flex-1 items-center justify-center gap-2 px-2 text-13 font-medium no-underline",
        on ? "tabbar-tab-on rounded-control bg-here text-strong" : "text-muted hover:text-strong",
      )
      .attr("href", to)
      .attr("aria-current", on ? "page" : undefined)
      .children(
        h.span.class("tabbar-label truncate-1").children(label),
        count > 0
          ? Badge(h, String(count), "accent", "tabbar-count").attr(
              "aria-label",
              `${count} need you`,
            )
          : false,
      )
  return h.nav
    .class("tabbar hidden flex-none items-stretch border-t border-faint bg-plate-deep max-md:flex")
    .attr("aria-label", "Sections")
    .style({ paddingBottom: "env(safe-area-inset-bottom)" })
    .children(
      tab(href(nowRoute), "Now", place.kind === "now", needs),
      tab(href(botsRoute), "Bots", place.kind === "bots" || place.kind === "bot", botsNeed),
      tab(
        href(agentsRoute),
        "Agents",
        place.kind === "agents" || place.kind === "agent",
        agentsNeed,
      ),
      tab(href(settingsRoute()), "Settings", place.kind === "settings", 0),
      // Search, as ⌘K: an icon, narrower than the tabs.
      h.button
        .class(
          "tabbar-search flex min-h-touch-2 flex-none cursor-pointer items-center justify-center border-l border-line px-4 text-muted hover:text-strong",
        )
        .attr("type", "button")
        .attr("aria-label", "Search")
        .on("click", AppMessage.OpenedPalette())
        .children(Icon(h, "search")),
    )
}
