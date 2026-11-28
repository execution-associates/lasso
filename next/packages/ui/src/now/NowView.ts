import type { Html } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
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
import { countWord, Mark, MoreButton, NewAgentButton } from "../ui.ts"
import { AgentCard, AskCard } from "./Cards.ts"

/** A list's head: its name and count as one small heading, an action at the right. */
const ListHead = (
  h: Html.H<AppMessage>,
  label: string,
  count: number,
  actions: ReadonlyArray<Html.Element<AppMessage, never, any, any, any> | false> = [],
) =>
  h.div
    .class("list-head")
    .children(
      h.h2.class("list-title").children(label, h.span.class("list-count").children(String(count))),
      h.div.class("list-actions").children(actions),
    )

/** One agent as a line: what it did or is doing, and for how long. Its actions show on hover and focus. */
const Line = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, done: boolean) => {
  const id = idOf(terminal)
  const kind = attention(terminal)
  const since = terminal.statusMs ?? terminal.createdMs
  return h.li
    .key(terminal.address)
    .class("line")
    .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }), {
      preventDefault: true,
    })
    .children(
      h.a
        .class("line-link")
        .attr("href", href(agentRoute(id)))
        .children(
          Mark(h, kind),
          h.span.class("line-title").children(titleOf(terminal)),
          h.span.class("line-project").children(projectOf(terminal)),
          h.span
            .class("line-text")
            .children(done ? (terminal.status?.msg ?? "Finished") : statusLine(terminal)),
          h.span
            .class("line-time")
            .children(kind === "working" ? elapsed(model.now - since) : ago(model.now, since)),
        ),
      h.div.class("line-actions").children(
        done &&
          parkable(terminal) &&
          h.button
            .class("button button-small button-quiet")
            .attr("type", "button")
            .on("click", AppMessage.ClickedPark({ id }))
            .children("Park"),
        MoreButton(h, `More for ${titleOf(terminal)}`, (x, y) =>
          AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }),
        ),
      ),
    )
}

/**
 * Home: one sentence that counts what needs the person, the cards
 * themselves (oldest first), the launcher, then what finished since they
 * looked, what is working, and what is quiet. j/k move between cards, the
 * digits and y/n answer the focused one, / goes to the launcher.
 */
export const NowView = (h: Html.H<AppMessage>, model: AppModel) => {
  const world = model.world
  const blocked = waiting(world)
  const done = finished(world, model.seen)
  const busy = working(world)
  const idle = quiet(world, model.seen)
  const count = blocked.length
  const focus = Math.min(model.focusCard, Math.max(0, count - 1))
  return h.div.class("view view-now").children(
    // On a phone Now gets an app bar, for its "+".
    h.header
      .class("bar now-bar")
      .children(
        h.h1.class("bar-title").children("Now"),
        h.span.class("bar-spacer"),
        NewAgentButton(h),
      ),
    // One row, like every view's header: the sentence and its meta on one baseline, Keys at the right.
    h.header.class("now-head").children(
      h.p
        .class("now-title")
        .attr("role", "heading")
        .attr("aria-level", "1")
        .children(
          count === 0
            ? [h.b.children("Nothing"), " needs you."]
            : [
                h.b.children(countWord(count)),
                count === 1 ? " thing needs you." : " things need you.",
              ],
        ),
      h.p
        .class("now-sub")
        .children(
          h.span
            .class("now-sub-long")
            .children(
              `${busy.length} working, ${done.length} done since you looked, ${idle.length} quiet`,
            ),
          h.span
            .class("now-sub-short")
            .attr("aria-hidden", "true")
            .children(`${busy.length} working · ${done.length} done · ${idle.length} quiet`),
        ),
      h.button
        .class("link-button now-keys")
        .attr("type", "button")
        .on("click", AppMessage.OpenedHelp())
        .children("Keys ", h.kbd.children("?")),
    ),
    h.div.class("now").children(
      count > 0 &&
        h.section
          .class("cards")
          .attr("aria-label", "Needs you")
          .children(
            blocked.map((one, index) =>
              one.kind === "agent"
                ? AgentCard(h, model, one.terminal, index === focus, index)
                : AskCard(h, model, one.ask, true, index === focus, index),
            ),
          ),
      h.section
        .class("list")
        .attr("aria-label", "Done since you looked")
        .children(
          ListHead(h, "Done since you looked", done.length, [
            done.some(parkable) &&
              h.button
                .class("button button-small button-quiet")
                .attr("type", "button")
                .on("click", AppMessage.ClickedParkAllDone())
                .children("Park all done"),
          ]),
          done.length === 0
            ? h.p.class("empty").children("Nothing new has finished.")
            : h.ul.class("lines").children(done.map((terminal) => Line(h, model, terminal, true))),
        ),
      h.section
        .class("list")
        .attr("aria-label", "Working")
        .children(
          ListHead(h, "Working", busy.length),
          busy.length === 0
            ? h.p.class("empty").children("No agent is working.")
            : h.ul.class("lines").children(busy.map((terminal) => Line(h, model, terminal, false))),
        ),
      h.section
        .class("list")
        .attr("aria-label", "Quiet")
        .children(
          ListHead(h, "Quiet", idle.length, [
            idle.some(parkable) &&
              h.button
                .class("button button-small button-quiet")
                .attr("type", "button")
                .on("click", AppMessage.ClickedParkAllQuiet())
                .children("Park all quiet"),
            idle.length > 0 &&
              h.button
                .class("button button-small button-quiet")
                .attr("type", "button")
                .attr("aria-expanded", model.quietOpen ? "true" : "false")
                .on("click", AppMessage.ToggledQuiet())
                .children(model.quietOpen ? "Hide" : "Show"),
          ]),
          idle.length === 0
            ? h.p.class("empty").children("Nothing is idle.")
            : model.quietOpen
              ? h.ul
                  .class("lines")
                  .children(idle.map((terminal) => Line(h, model, terminal, false)))
              : false,
        ),
    ),
  )
}
