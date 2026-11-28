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
import { countWord, Mark } from "../ui.ts"
import { AgentCard, AskCard } from "./Cards.ts"
import { Composer } from "./Composer.ts"

/** A section's head: its mono label and count, and an action at the right. */
const SectionHead = (
  h: Html.H<AppMessage>,
  label: string,
  count: number,
  action?: Html.Element<AppMessage, never, any, any, any> | false,
) =>
  h.div.class("section-head").children(
    h.h2.class("label section-label").children(label, h.span.class("section-count").children(String(count))),
    action ?? false,
  )

/** A finished agent: its summary, when, and what to do with it. */
const DoneRow = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  return h.li
    .key(terminal.address)
    .class("line line-done")
    .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }), {
      preventDefault: true,
    })
    .children(
      Mark(h, attention(terminal)),
      h.div.class("line-main").children(
        h.a.class("line-title").attr("href", href(agentRoute(id))).children(titleOf(terminal)),
        h.span.class("line-project").children(projectOf(terminal)),
        h.p.class("line-text").children(terminal.status?.msg ?? "Finished"),
      ),
      h.span.class("line-time").children(ago(model.now, terminal.statusMs ?? model.now)),
      h.div.class("line-actions").children(
        h.a.class("button button-small").attr("href", href(agentRoute(id))).children("Open"),
        parkable(terminal) &&
          h.button
            .class("button button-small")
            .attr("type", "button")
            .on("click", AppMessage.ClickedPark({ id }))
            .children("Park"),
        h.button
          .class("button button-small button-quiet")
          .attr("type", "button")
          .on("click", AppMessage.ClickedClose({ id }))
          .children("Close"),
      ),
    )
}

/** A compact row: what the agent is doing now, and for how long. */
const CompactRow = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  const kind = attention(terminal)
  const since = terminal.statusMs ?? terminal.createdMs
  return h.li
    .key(terminal.address)
    .class("line line-compact")
    .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }), {
      preventDefault: true,
    })
    .children(
      h.a.class("line-link").attr("href", href(agentRoute(id))).children(
        Mark(h, kind),
        h.span.class("line-title").children(titleOf(terminal)),
        h.span.class("line-project").children(projectOf(terminal)),
        h.span.class("line-text").children(statusLine(terminal, stepOf(model, terminal))),
        h.span
          .class("line-time")
          .children(kind === "working" ? elapsed(model.now - since) : ago(model.now, since)),
      ),
    )
}

/**
 * Home: the launcher, then what needs the person (oldest first), what
 * finished since they looked, what is working, and what is quiet.
 */
export const NowView = (h: Html.H<AppMessage>, model: AppModel) => {
  const world = model.world
  const blocked = waiting(world)
  const done = finished(world, model.seen)
  const busy = working(world)
  const idle = quiet(world, model.seen)
  const count = blocked.length
  const profiles = Object.keys(world.models.profiles)
  return h.div.class("view now").children(
    h.header.class("now-head").children(
      h.h1.class("now-title").children(
        count === 0
          ? [h.b.children("Nothing"), " needs you."]
          : [
              h.b.children(countWord(count)),
              count === 1 ? " thing needs you." : " things need you.",
            ],
      ),
      h.p.class("now-sub").children(
        `${busy.length} working`,
        h.span.class("sep").attr("aria-hidden", "true").children("·"),
        `${done.length} done since you looked`,
        h.span.class("sep").attr("aria-hidden", "true").children("·"),
        `${idle.length} quiet`,
      ),
    ),
    count > 0 && h.section.class("now-section").attr("aria-label", "Needs you").children(
      SectionHead(h, "Needs you", count),
      count === 0
        ? h.p.class("empty").children("Nothing is waiting on you.")
        : h.div
            .class("cards")
            .children(
              blocked.map((one) =>
                one.kind === "agent"
                  ? AgentCard(h, model, one.terminal)
                  : AskCard(h, model, one.ask, true),
              ),
            ),
    ),
    Composer(h, {
      key: `composer-${model.presets}`,
      props: {
        projects: world.projects,
        profiles,
        defaultProfile: world.models.active ?? profiles[0] ?? "",
        preset: model.preset,
        focus: model.presets > 0,
      },
      onEmit: {
        Started: ({ cwd, project, prompt, worktree, profile }) =>
          AppMessage.StartedAgent({ cwd, project, prompt, worktree, profile }),
      },
    }),
    h.section.class("now-section").attr("aria-label", "Done since you looked").children(
      SectionHead(
        h,
        "Done since you looked",
        done.length,
        done.some(parkable) &&
          h.button
            .class("text-button")
            .attr("type", "button")
            .on("click", AppMessage.ClickedParkAllDone())
            .children("Park all done"),
      ),
      done.length === 0
        ? h.p.class("empty").children("Nothing new has finished.")
        : h.ul.class("lines").children(done.map((terminal) => DoneRow(h, model, terminal))),
    ),
    h.section.class("now-section").attr("aria-label", "Working").children(
      SectionHead(h, "Working", busy.length),
      busy.length === 0
        ? h.p.class("empty").children("No agent is working.")
        : h.ul.class("lines").children(busy.map((terminal) => CompactRow(h, model, terminal))),
    ),
    h.section.class("now-section").attr("aria-label", "Quiet").children(
      SectionHead(
        h,
        "Quiet",
        idle.length,
        h.div.class("section-actions").children(
          idle.some(parkable) &&
            h.button
              .class("text-button")
              .attr("type", "button")
              .on("click", AppMessage.ClickedParkAllQuiet())
              .children("Park all quiet"),
          idle.length > 0 &&
            h.button
              .class("text-button")
              .attr("type", "button")
              .attr("aria-expanded", model.quietOpen ? "true" : "false")
              .on("click", AppMessage.ToggledQuiet())
              .children(model.quietOpen ? "Hide" : "Show"),
        ),
      ),
      idle.length === 0
        ? h.p.class("empty").children("Nothing is idle.")
        : model.quietOpen
          ? h.ul.class("lines").children(idle.map((terminal) => CompactRow(h, model, terminal)))
          : false,
    ),
  )
}
