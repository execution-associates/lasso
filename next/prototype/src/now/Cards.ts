import type { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import type { Ask } from "../domain/parley.ts"
import {
  asksTrust,
  idOf,
  permissionOf,
  projectOf,
  questionOf,
  titleOf,
} from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { agentRoute, botRoute, href, threadRoute } from "../routes.ts"
import { Mark } from "../ui.ts"

/** An agent blocked on the person: a question, a permission, or its folder's trust. */
export const AgentCard = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  const question = questionOf(terminal)
  const permission = permissionOf(terminal)
  const trust = asksTrust(terminal)
  const kind = question ? "Question" : trust ? "Trust" : "Permission"
  return h.article
    .key(terminal.address)
    .class("card")
    .attr("aria-label", `${kind} from ${titleOf(terminal)}`)
    .children(
      h.header.class("card-head").children(
        Mark(h, "needs-you"),
        h.span.class("label card-kind").children(kind),
        h.a
          .class("card-who")
          .attr("href", href(agentRoute(id)))
          .children(
            h.span.class("card-who-name").children(titleOf(terminal)),
            h.span.class("card-who-project").children(projectOf(terminal)),
          ),
        h.span
          .class("card-time")
          .attr("title", "Waiting for")
          .children(elapsed(model.now - (terminal.statusMs ?? model.now))),
      ),
      question
        ? [
            h.p.class("card-text").children(question.text),
            h.div
              .class("card-options")
              .children(
                question.options.map((option, index) =>
                  h.button
                    .class("option")
                    .attr("type", "button")
                    .on("click", AppMessage.AnsweredQuestion({ id, choice: index + 1 }))
                    .children(h.span.class("option-n").children(String(index + 1)), option),
                ),
              ),
          ]
        : trust
          ? [
              h.p.class("card-text").children("Trust this folder?"),
              h.p.class("card-detail").children("Claude Code asks before it reads a folder it has not seen."),
              h.pre.class("card-code").children(terminal.cwd ?? ""),
              h.div.class("card-actions").children(
                h.button
                  .class("button button-primary")
                  .attr("type", "button")
                  .on("click", AppMessage.TrustedFolder({ id }))
                  .children("Trust"),
                h.button
                  .class("button")
                  .attr("type", "button")
                  .on("click", AppMessage.DeclinedTrust({ id }))
                  .children("Don't trust, close"),
              ),
            ]
          : [
              h.p.class("card-text").children("Wants to run a command"),
              h.pre.class("card-code").children(permission ?? ""),
              h.div.class("card-actions").children(
                h.button
                  .class("button button-primary")
                  .attr("type", "button")
                  .on("click", AppMessage.AllowedPermission({ id }))
                  .children("Allow once"),
                h.button
                  .class("button")
                  .attr("type", "button")
                  .on("click", AppMessage.DeniedPermission({ id }))
                  .children("Deny"),
              ),
            ],
    )
}

const categoryLabel: Record<Ask["category"], string> = {
  money: "Money",
  people: "People",
  other: "Ask",
  permission: "Permission",
}

/**
 * A bot's ask from parley. Its options answer it; "Reply…" opens a field
 * for an answer in words. `linked` names the bot and its thread, as Now
 * does; inside the thread it would only repeat what is around it.
 */
export const AskCard = (
  h: Html.H<AppMessage>,
  model: AppModel,
  ask: Ask,
  linked: boolean,
) => {
  const thread = model.world.threads.find((one) => one.id === ask.thread_id)
  const replying = model.replying[ask.id] === true
  const draft = draftOf(model, `ask:${ask.id}`)
  return h.article
    .key(ask.id)
    .class("card", !linked && "card-inline")
    .attr("aria-label", `${categoryLabel[ask.category]} from ${ask.bot}`)
    .children(
      h.header.class("card-head").children(
        Mark(h, "needs-you"),
        h.span.class("label card-kind").children(categoryLabel[ask.category]),
        linked
          ? h.a
              .class("card-who")
              .attr("href", href(thread ? threadRoute(ask.bot, thread.id) : botRoute(ask.bot)))
              .children(
                h.span.class("card-who-name").children(ask.bot),
                h.span.class("card-who-project").children(thread?.title ?? "Parley"),
              )
          : h.span.class("card-who").children(h.span.class("card-who-name").children(`${ask.bot} asks`)),
        h.span
          .class("card-time")
          .children(elapsed(model.now - Date.parse(ask.created_at))),
      ),
      h.p.class("card-text").children(ask.question),
      ask.why ? h.p.class("card-detail").children(ask.why) : false,
      ask.permission
        ? h.pre.class("card-code").children(ask.permission.input_preview)
        : false,
      h.div.class("card-actions").children(
        ask.options.map((option, index) =>
          h.button
            .class("button", index === 0 && "button-primary")
            .attr("type", "button")
            .on("click", AppMessage.AnsweredAsk({ ask: ask.id, option: option.id }))
            .children(option.label),
        ),
        ask.allow_other &&
          !replying &&
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", AppMessage.ClickedReplyAsk({ ask: ask.id }))
            .children("Reply…"),
      ),
      replying &&
        h.form
          .class("card-reply")
          .on("submit", AppMessage.SentAskReply({ ask: ask.id }), { preventDefault: true })
          .children(
            h.input
              .class("field")
              .attr("type", "text")
              .attr("aria-label", `Answer ${ask.bot} in your own words`)
              .attr("placeholder", "Pay it, but move EXA to annual billing")
              .value(draft)
              .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: `ask:${ask.id}`, value })),
            h.button
              .class("button button-primary")
              .attr("type", "submit")
              .disabled(draft.trim() === "")
              .children("Send"),
          ),
    )
}
