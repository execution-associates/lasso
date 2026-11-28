import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Bot, Terminal } from "@lasso/protocol"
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
  statusLine,
  titleOf,
  unreadOf,
} from "../domain/fleet.ts"
import { openAsks } from "../domain/parley.ts"
import { ago, elapsed } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import {
  agentRoute,
  agentsRoute,
  botRoute,
  botsRoute,
  href,
  nowRoute,
  type Place,
  settingsRoute,
} from "../routes.ts"
import { Icon, modeIcon } from "../icons.ts"
import { Dots, Mark, NewAgentButton } from "../ui.ts"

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

const Row = (
  h: Html.H<AppMessage>,
  options: {
    readonly key: string
    readonly href: string
    readonly kind: Parameters<typeof Mark>[1]
    readonly title: string
    readonly end: string
    readonly count: boolean
    readonly ask: string | undefined
    readonly here: boolean
    readonly target: string
    /** A parent's fold for its child terminals, and how many it holds. */
    readonly fold?: { readonly open: boolean; readonly count: number; readonly section: string }
    readonly child?: boolean
  },
) =>
  h.li
    .key(options.key)
    .class(
      "row",
      options.here && "row-here",
      options.ask !== undefined && "row-asks",
      options.child && "row-child",
      options.kind === "terminal" && "row-terminal",
      options.fold && "row-parent",
    )
    .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: options.target, x, y }), {
      preventDefault: true,
    })
    .children(
      options.fold
        ? h.button
            .class("row-fold")
            .attr("type", "button")
            .attr("aria-expanded", options.fold.open ? "true" : "false")
            .attr(
              "aria-label",
              `${options.fold.open ? "Hide" : "Show"} the terminals of ${options.title}`,
            )
            .on("click", AppMessage.ToggledRailSection({ section: options.fold.section }))
            .children(
              h.span.class("caret", options.fold.open && "caret-open").attr("aria-hidden", "true"),
            )
        : false,
      h.a
        .class("row-link")
        .attr("href", options.href)
        .attr("aria-current", options.here ? "page" : undefined)
        .attr("title", options.title)
        .children(
          Mark(h, options.kind),
          h.span
            .class("row-title")
            .children(
              options.title,
              options.fold && !options.fold.open
                ? h.span
                    .class("row-kids")
                    .attr("aria-label", `${options.fold.count} terminals`)
                    .children(String(options.fold.count))
                : false,
            ),
          options.end !== ""
            ? h.span.class(options.count ? "row-count" : "row-time").children(options.end)
            : false,
          options.ask !== undefined ? h.span.class("row-ask").children(options.ask) : false,
        ),
      h.button
        .class("row-more")
        .attr("type", "button")
        .attr("aria-label", `More for ${options.title}`)
        .attr("aria-haspopup", "menu")
        .on("click", ({ x, y }) => AppMessage.OpenedMenu({ target: options.target, x, y }))
        .children(Dots(h)),
    )

/**
 * An agent's row: one line, and a second only for what it asks. Its child
 * terminals nest beneath it, folded with a count, as herdr-core's
 * parent/child model has them.
 */
export const AgentRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  place: Place,
) => {
  const kind = isTerminal(terminal) ? "terminal" : attention(terminal)
  const kids = childrenOf(model.world, terminal.address)
  const section = `kids:${terminal.address}`
  const open = model.folded[section] !== true
  const id = idOf(terminal)
  const row = Row(h, {
    key: terminal.address,
    href: href(agentRoute(id)),
    kind,
    title: titleOf(terminal),
    end: isTerminal(terminal) ? "" : timeOf(model, terminal),
    count: false,
    ask: kind === "needs-you" ? statusLine(terminal) : undefined,
    here: place.kind === "agent" && place.id === id,
    target: `agent:${id}`,
    ...(kids.length > 0 ? { fold: { open, count: kids.length, section } } : {}),
  })
  if (kids.length === 0 || !open) return [row]
  return [
    row,
    ...kids.map((child) =>
      Row(h, {
        key: child.address,
        // A child opens as a split on its parent's page.
        href: href(agentRoute(id)),
        kind: "terminal",
        title: titleOf(child),
        end: starterOf(child) === "agent" ? "agent" : "you",
        count: false,
        ask: undefined,
        here: false,
        target: `agent:${idOf(child)}`,
        child: true,
      }),
    ),
  ]
}

const needsFirst = <A>(items: ReadonlyArray<A>, needs: (a: A) => boolean): ReadonlyArray<A> =>
  items.toSorted((a, b) => Number(needs(b)) - Number(needs(a)))

/** The agents, grouped by project; groups and rows that need him come first. */
export const AgentGroups = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const asks = (t: Terminal) => attention(t) === "needs-you"
  const groups = needsFirst(byProject(agents(model.world)), (group) => group.terminals.some(asks))
  return groups.map((group) => {
    const project = model.world.projects.find((one) => one.name === group.name.split(" · ")[0])
    return h.section
      .key(group.name)
      .class("group")
      .attr("aria-label", group.name)
      .children(
        h.div.class("group-head").children(
          h.span.class("group-name").children(group.name),
          project &&
            h.button
              .class("group-new")
              .attr("type", "button")
              .attr("aria-label", `New agent in ${group.name}`)
              .on("click", AppMessage.ClickedNewAgent({ path: project.path }))
              .children("New"),
        ),
        h.ul
          .class("rows")
          .children(
            needsFirst(group.terminals, asks).flatMap((terminal) =>
              AgentRow(h, model, terminal, place),
            ),
          ),
      )
  })
}

/** The bots: name, state, unread count; one that asks shows its ask beneath. */
export const BotRows = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.ul.class("rows").children(
    needsFirst(model.world.bots, (bot) => botState(model.world, bot) === "needs-you").map((bot) => {
      const state = botState(model.world, bot)
      const unread = unreadOf(model.world, bot.name)
      const ask = botAsk(model, bot)
      return Row(h, {
        key: bot.name,
        href: href(botRoute(bot.name)),
        kind: state,
        title: bot.name,
        end: unread > 0 ? String(unread) : state === "stopped" ? "stopped" : "",
        count: unread > 0,
        ask: ask === undefined ? undefined : `Asks: ${ask}`,
        here: place.kind === "bot" && place.name === bot.name,
        target: `bot:${bot.name}`,
      })
    }),
  )

/** A rail section's head: its name and count, and a fold. */
const SectionHead = (
  h: Html.H<AppMessage>,
  model: AppModel,
  section: string,
  label: string,
  count: number,
  extra?: Html.Element<AppMessage, never, any, any, any> | false,
) =>
  h.div.class("rail-head").children(
    h.button
      .class("rail-fold")
      .attr("type", "button")
      .attr("aria-expanded", model.folded[section] === true ? "false" : "true")
      .on("click", AppMessage.ToggledRailSection({ section }))
      .children(
        h.span
          .class("caret", model.folded[section] !== true && "caret-open")
          .attr("aria-hidden", "true"),
        h.span.class("rail-head-label").children(label),
        h.span.class("rail-head-count").children(String(count)),
      ),
    extra ?? false,
  )

/** The parked agents, each with its Resume. */
export const ParkedRows = (h: Html.H<AppMessage>, model: AppModel) =>
  h.ul.class("rows").children(
    model.world.parked.map((parked) =>
      h.li
        .key(String(parked.id))
        .class("row row-parked")
        .children(
          h.div
            .class("row-link")
            .attr("title", `${parked.title}: ${parked.summary ?? ""}`)
            .children(
              Mark(h, "quiet"),
              h.span.class("row-title").children(parked.title),
              h.span.class("row-time").children(ago(model.now, parked.parkedMs)),
            ),
          h.button
            .class("row-action")
            .attr("type", "button")
            .attr("aria-label", `Resume ${parked.title}`)
            .on("click", AppMessage.ClickedResume({ id: parked.id }))
            .children("Resume"),
          h.button
            .class("row-more")
            .attr("type", "button")
            .attr("aria-label", `More for ${parked.title}`)
            .attr("aria-haspopup", "menu")
            .on("click", ({ x, y }) =>
              AppMessage.OpenedMenu({ target: `parked:${parked.id}`, x, y }),
            )
            .children(Dots(h)),
        ),
    ),
  )

/**
 * The left rail: the wordmark and the jump field, Now, the bots, the agents
 * by project, what is parked, and Settings at the foot.
 */
export const Rail = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  const section = (
    name: string,
    head: ReturnType<typeof SectionHead>,
    body: View.Input<AppMessage>,
  ) =>
    h.section
      .class("rail-section")
      .attr("aria-label", name)
      .children(head, model.folded[name.toLowerCase()] === true ? false : body)
  return h.nav
    .class("rail")
    .attr("aria-label", "Lasso")
    .children(
      h.div
        .class("rail-top")
        .children(
          h.a.class("wordmark").attr("href", href(nowRoute)).children("Lasso"),
          h.button
            .class("icon rail-toggle")
            .attr("type", "button")
            .attr("aria-label", "Hide the sidebar")
            .attr("title", "Hide the sidebar (⌘B)")
            .on("click", AppMessage.ToggledRail())
            .children(h.span.class("rail-toggle-bars").attr("aria-hidden", "true")),
        ),
      h.button
        .class("jump")
        .attr("type", "button")
        .on("click", AppMessage.OpenedPalette())
        .children(h.span.children("Jump to"), h.kbd.children("⌘K")),
      h.div.class("rail-scroll").children(
        h.a
          .class("rail-now", place.kind === "now" && "row-here")
          .attr("href", href(nowRoute))
          .attr("aria-current", place.kind === "now" ? "page" : undefined)
          .children(
            Mark(h, needs > 0 ? "needs-you" : "quiet"),
            h.span.class("row-title").children("Now"),
            needs > 0
              ? h.span
                  .class("row-count")
                  .attr("aria-label", `${needs} need you`)
                  .children(String(needs))
              : false,
          ),
        section(
          "Bots",
          SectionHead(h, model, "bots", "Bots", model.world.bots.length),
          BotRows(h, model, place),
        ),
        section(
          "Agents",
          SectionHead(
            h,
            model,
            "agents",
            "Agents",
            agents(model.world).length,
            h.button
              .class("rail-new")
              .attr("type", "button")
              .on("click", AppMessage.ClickedNewAgent({ path: "" }))
              .children("New agent"),
          ),
          AgentGroups(h, model, place),
        ),
        model.world.parked.length > 0 &&
          section(
            "Parked",
            SectionHead(h, model, "parked", "Parked", model.world.parked.length),
            ParkedRows(h, model),
          ),
      ),
      h.div.class("rail-foot").children(
        h.a
          .class("rail-settings", place.kind === "settings" && "row-here")
          .attr("href", href(settingsRoute()))
          .attr("aria-current", place.kind === "settings" ? "page" : undefined)
          .children("Settings"),
        AppearanceToggle(h, model),
        NewAgentButton(h),
      ),
    )
}

const modeWords = { system: "System", light: "Light", dark: "Dark" } as const

/**
 * The appearance in the rail's foot: an icon of the mode it is in now (a sun,
 * a moon, a half-filled circle for System). A click opens the three choices
 * and the way to Settings; ⌘⇧L still steps through them.
 */
export const AppearanceToggle = (h: Html.H<AppMessage>, model: AppModel) => {
  const mode = model.appearance.mode
  return (
    h.button
      .class("icon mode-toggle")
      .attr("type", "button")
      .attr("data-mode", mode)
      .attr("aria-label", `Appearance: ${modeWords[mode]} · ⌘⇧L`)
      .attr("aria-haspopup", "menu")
      .attr("aria-expanded", model.menu?.target === "appearance" ? "true" : "false")
      .attr("aria-keyshortcuts", "Meta+Shift+L Control+Shift+L")
      // From the keyboard there is no pointer: the menu rises from the foot's left end.
      .on("click", ({ x, y }) =>
        AppMessage.OpenedMenu({
          target: "appearance",
          x: x === 0 && y === 0 ? 12 : x,
          y: x === 0 && y === 0 ? 4000 : y,
        }),
      )
      .children(
        Icon(h, modeIcon[mode]),
        h.span
          .class("tip tip-up")
          .attr("aria-hidden", "true")
          .children(`Appearance: ${modeWords[mode]} `, h.kbd.children("⌘⇧L")),
      )
  )
}

/** The rail folded to a strip: its toggle, Now's count and the jump field. */
export const RailStrip = (h: Html.H<AppMessage>, model: AppModel) => {
  const needs = needsCount(model.world)
  return h.nav
    .class("rail-strip")
    .attr("aria-label", "Lasso")
    .children(
      h.button
        .class("icon rail-toggle")
        .attr("type", "button")
        .attr("aria-label", "Show the sidebar")
        .attr("title", "Show the sidebar (⌘B)")
        .on("click", AppMessage.ToggledRail())
        .children(h.span.class("rail-toggle-bars").attr("aria-hidden", "true")),
      h.a
        .class("strip-now")
        .attr("href", href(nowRoute))
        .attr("aria-label", needs > 0 ? `Now, ${needs} need you` : "Now")
        .children(
          Mark(h, needs > 0 ? "needs-you" : "quiet", false),
          needs > 0 ? String(needs) : "",
        ),
      h.button
        .class("strip-jump")
        .attr("type", "button")
        .attr("aria-label", "Jump to")
        .on("click", AppMessage.OpenedPalette())
        .children("⌘K"),
      h.span.class("strip-fill"),
      NewAgentButton(h, "strip-new"),
    )
}

/** Below 860px: Now, Bots, Agents and Settings along the bottom. */
export const TabBar = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  const botsNeed = model.world.bots.filter(
    (bot) => botState(model.world, bot) === "needs-you",
  ).length
  const agentsNeed = agents(model.world).filter((t) => attention(t) === "needs-you").length
  const tab = (to: string, label: string, on: boolean, count: number) =>
    h.a
      .class("tabbar-tab", on && "tabbar-tab-on")
      .attr("href", to)
      .attr("aria-current", on ? "page" : undefined)
      .children(
        h.span.class("tabbar-label").children(label),
        count > 0
          ? h.span
              .class("tabbar-count")
              .attr("aria-label", `${count} need you`)
              .children(String(count))
          : false,
      )
  return h.nav
    .class("tabbar")
    .attr("aria-label", "Sections")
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
    )
}
