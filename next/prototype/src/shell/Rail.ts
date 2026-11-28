import type { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import {
  agents,
  attention,
  botState,
  byProject,
  idOf,
  needsCount,
  statusLine,
  titleOf,
  unreadOf,
} from "../domain/fleet.ts"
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
import { Mark } from "../ui.ts"

/** The step a working agent is on: its steps turn over every few seconds. */
export const stepOf = (model: AppModel, terminal: Terminal): string | undefined => {
  const steps = model.world.details[terminal.address]?.steps ?? []
  if (steps.length === 0) return undefined
  const since = model.now - (terminal.statusMs ?? model.now)
  return steps[Math.floor(since / 7000) % steps.length]
}

/** The time at the right of an agent's row: how long it has worked or waited, or when it stopped. */
export const timeOf = (model: AppModel, terminal: Terminal): string => {
  const since = terminal.statusMs ?? terminal.createdMs
  const kind = attention(terminal)
  return kind === "working" || kind === "needs-you"
    ? elapsed(model.now - since)
    : ago(model.now, since)
}

/** An agent's row in the rail and in the narrow Agents list. */
export const AgentRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  here: boolean,
) => {
  const id = idOf(terminal)
  const kind = attention(terminal)
  return h.li
    .key(terminal.address)
    .class("row", here && "row-here")
    .attr("data-kind", kind)
    .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }), {
      preventDefault: true,
    })
    .children(
      h.a
        .class("row-link")
        .attr("href", href(agentRoute(id)))
        .attr("aria-current", here ? "page" : undefined)
        .children(
          Mark(h, kind),
          h.span.class("row-title").children(titleOf(terminal)),
          h.span.class("row-time").children(timeOf(model, terminal)),
          h.span.class("row-status").children(statusLine(terminal, stepOf(model, terminal))),
        ),
      h.button
        .class("row-more")
        .attr("type", "button")
        .attr("aria-label", `More for ${titleOf(terminal)}`)
        .on("click", ({ x, y }) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }))
        .children("⋯"),
    )
}

/** The agents, grouped by project, each group with its own "New agent". */
export const AgentGroups = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  byProject(agents(model.world)).map((group) => {
    const project = model.world.projects.find(
      (one) => one.name === group.name.split(" · ")[0],
    )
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
              .children("+ New"),
        ),
        h.ul
          .class("rows")
          .children(
            group.terminals.map((terminal) =>
              AgentRow(
                h,
                model,
                terminal,
                place.kind === "agent" && place.id === idOf(terminal),
              ),
            ),
          ),
      )
  })

/** A bot's row: its name, a mark for its state, and its unread count. */
export const BotRows = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.ul.class("rows").children(
    model.world.bots.map((bot) => {
      const state = botState(model.world, bot)
      const unread = unreadOf(model.world, bot.name)
      const here = place.kind === "bot" && place.name === bot.name
      return h.li
        .key(bot.name)
        .class("row row-bot", here && "row-here")
        .attr("data-kind", state)
        .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: `bot:${bot.name}`, x, y }), {
          preventDefault: true,
        })
        .children(
          h.a
            .class("row-link")
            .attr("href", href(botRoute(bot.name)))
            .attr("aria-current", here ? "page" : undefined)
            .children(
              Mark(h, state),
              h.span.class("row-title").children(bot.name),
              unread > 0
                ? h.span
                    .class("row-count")
                    .attr("aria-label", `${unread} unread`)
                    .children(String(unread))
                : h.span.class("row-time").children(state === "stopped" ? "stopped" : ""),
              h.span.class("row-status").children(model.world.roles[bot.name] ?? ""),
            ),
          h.button
            .class("row-more")
            .attr("type", "button")
            .attr("aria-label", `More for ${bot.name}`)
            .on("click", ({ x, y }) => AppMessage.OpenedMenu({ target: `bot:${bot.name}`, x, y }))
            .children("⋯"),
        )
    }),
  )

/** The parked agents, folded until asked for, each with its Resume. */
export const ParkedList = (h: Html.H<AppMessage>, model: AppModel) =>
  model.world.parked.length === 0
    ? false
    : h.section.class("rail-section").children(
        h.button
          .class("rail-fold")
          .attr("type", "button")
          .attr("aria-expanded", model.parkedOpen ? "true" : "false")
          .on("click", AppMessage.ToggledParked())
          .children(
            h.span.class("label").children("Parked"),
            h.span.class("rail-fold-count").children(String(model.world.parked.length)),
            h.span.class("caret", model.parkedOpen && "caret-open").attr("aria-hidden", "true"),
          ),
        model.parkedOpen &&
          h.ul.class("rows").children(
            model.world.parked.map((parked) =>
              h.li
                .key(String(parked.id))
                .class("row row-parked")
                .children(
                  h.div.class("row-link").children(
                    Mark(h, "quiet"),
                    h.span.class("row-title").children(parked.title),
                    h.span.class("row-time").children(ago(model.now, parked.parkedMs)),
                    h.span
                      .class("row-status")
                      .children(`${parked.labels["lasso.project"] ?? "~"} · ${parked.summary ?? ""}`),
                  ),
                  h.button
                    .class("row-action")
                    .attr("type", "button")
                    .attr("aria-label", `Resume ${parked.title}`)
                    .on("click", AppMessage.ClickedResume({ id: parked.id }))
                    .children("Resume"),
                ),
            ),
          ),
      )

/**
 * The left rail: the wordmark and the jump field, Now, the agents by
 * project, the bots, what is parked, and Settings at the foot.
 */
export const Rail = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  return h.nav
    .class("rail")
    .attr("aria-label", "Lasso")
    .children(
      h.div.class("rail-top").children(
        h.a.class("wordmark").attr("href", href(nowRoute)).children("Lasso"),
        h.button
          .class("rail-toggle")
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
        .children(h.span.children("Jump to…"), h.kbd.children("⌘K")),
      h.div.class("rail-scroll").children(
        h.a
          .class("rail-now", place.kind === "now" && "rail-now-here")
          .attr("href", href(nowRoute))
          .attr("aria-current", place.kind === "now" ? "page" : undefined)
          .children(
            Mark(h, needs > 0 ? "needs-you" : "quiet"),
            h.span.class("rail-now-label").children("Now"),
            needs > 0
              ? h.span
                  .class("rail-now-count")
                  .attr("aria-label", `${needs} need you`)
                  .children(String(needs))
              : false,
          ),
        h.section.class("rail-section").attr("aria-label", "Agents").children(
          h.div.class("rail-head").children(
            h.a.class("label rail-head-link").attr("href", href(agentsRoute)).children("Agents"),
            h.button
              .class("rail-new")
              .attr("type", "button")
              .on("click", AppMessage.ClickedNewAgent({ path: "" }))
              .children("+ New agent"),
          ),
          AgentGroups(h, model, place),
        ),
        h.section.class("rail-section").attr("aria-label", "Bots").children(
          h.div.class("rail-head").children(h.span.class("label").children("Bots")),
          BotRows(h, model, place),
        ),
        ParkedList(h, model),
      ),
      h.div.class("rail-foot").children(
        h.a
          .class("rail-settings", place.kind === "settings" && "rail-settings-here")
          .attr("href", href(settingsRoute()))
          .attr("aria-current", place.kind === "settings" ? "page" : undefined)
          .children("Settings"),
        h.p.class("rail-note").children("Prototype with sample data"),
        !model.world.connected &&
          h.p.class("rail-down").attr("role", "status").children("herdr-core is not connected"),
      ),
    )
}

/** The rail folded to a strip: its toggle, Now's count and Settings. */
export const RailStrip = (h: Html.H<AppMessage>, model: AppModel) => {
  const needs = needsCount(model.world)
  return h.nav
    .class("rail-strip")
    .attr("aria-label", "Lasso")
    .children(
      h.button
        .class("rail-toggle")
        .attr("type", "button")
        .attr("aria-label", "Show the sidebar")
        .attr("title", "Show the sidebar (⌘B)")
        .on("click", AppMessage.ToggledRail())
        .children(h.span.class("rail-toggle-bars").attr("aria-hidden", "true")),
      h.a
        .class("strip-now")
        .attr("href", href(nowRoute))
        .attr("aria-label", needs > 0 ? `Now, ${needs} need you` : "Now")
        .children(Mark(h, needs > 0 ? "needs-you" : "quiet"), needs > 0 ? String(needs) : ""),
      h.button
        .class("strip-jump")
        .attr("type", "button")
        .attr("aria-label", "Jump to")
        .on("click", AppMessage.OpenedPalette())
        .children("⌘K"),
    )
}

/** Below 860px: Now, Agents, Bots and Settings along the bottom. */
export const TabBar = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  const tab = (to: string, label: string, on: boolean, count: number) =>
    h.a
      .class("tabbar-tab", on && "tabbar-tab-on")
      .attr("href", to)
      .attr("aria-current", on ? "page" : undefined)
      .children(
        h.span.class("tabbar-label").children(label),
        count > 0 ? h.span.class("tabbar-count").children(String(count)) : false,
      )
  const unread = model.world.bots.reduce((sum, bot) => sum + unreadOf(model.world, bot.name), 0)
  return h.nav
    .class("tabbar")
    .attr("aria-label", "Sections")
    .children(
      tab(href(nowRoute), "Now", place.kind === "now", needs),
      tab(href(agentsRoute), "Agents", place.kind === "agents" || place.kind === "agent", 0),
      tab(href(botsRoute), "Bots", place.kind === "bots" || place.kind === "bot", unread),
      tab(href(settingsRoute()), "Settings", place.kind === "settings", 0),
    )
}
