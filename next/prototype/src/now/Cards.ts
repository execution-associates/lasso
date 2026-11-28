import type { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import type { Ask } from "../domain/parley.ts"
import {
  asksTrust,
  idOf,
  permissionOf,
  projectOf,
  questionOf,
  questionsOf,
  titleOf,
} from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { agentRoute, botRoute, href, threadRoute } from "../routes.ts"
import { Mark } from "../ui.ts"

/** Whether every question of an agent's dialog has a pick or words. */
export const allAnswered = (model: AppModel, id: string, count: number): boolean =>
  Array.from({ length: count }, (_, q) => q).every(
    (q) => (model.picks[`${id}:${q}`]?.length ?? 0) > 0 || draftOf(model, `answer:${id}:${q}`).trim() !== "",
  )

/** A field for an answer in the person's own words: AskUserQuestion always takes one. */
const OwnAnswer = (h: Html.H<AppMessage>, key: string, label: string, send: AppMessage | null, value: string) =>
  h.div.class("own").children(
    h.input
      .class("field own-field")
      .attr("type", "text")
      .attr("aria-label", label)
      .attr("placeholder", "Your own answer…")
      .value(value)
      .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value })),
    send !== null &&
      h.button.class("button button-small").attr("type", "submit").disabled(value.trim() === "").children("Send"),
  )

/**
 * An agent's questions. One question answers on the first click, or in
 * words; several are picked one by one, each with its own field, and sent
 * together with Submit.
 */
const Questions = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  const questions = questionsOf(model.world, terminal)
  const single = questions.length === 1 && !questions[0]!.multi
  if (single) {
    const question = questions[0]!
    const key = `answer:${id}:0`
    return h.div.class("questions").children(
      h.p.class("card-text").children(question.text),
      h.div.class("card-options").children(
        question.options.map((option, index) =>
          h.button
            .class("option")
            .attr("type", "button")
            .on("click", AppMessage.AnsweredQuestion({ id, choice: index + 1 }))
            .children(h.span.class("option-n").children(String(index + 1)), option),
        ),
      ),
      h.form
        .class("card-reply")
        .on("submit", AppMessage.SentQuestionText({ id }), { preventDefault: true })
        .children(OwnAnswer(h, key, `Answer ${titleOf(terminal)} in your own words`, AppMessage.SentQuestionText({ id }), draftOf(model, key))),
    )
  }
  return h.form
    .class("questions questions-many")
    .on("submit", AppMessage.SubmittedAnswers({ id }), { preventDefault: true })
    .children(
      questions.map((question, q) => {
        const picked = model.picks[`${id}:${q}`] ?? []
        const key = `answer:${id}:${q}`
        return h.fieldset.key(String(q)).class("question").children(
          h.legend.class("question-head").children(
            h.span.class("label").children(`${q + 1} of ${questions.length} · ${question.header}`),
            h.span.class("question-kind").children(question.multi ? "Pick any" : "Pick one"),
          ),
          h.p.class("card-text").children(question.text),
          h.div.class("card-options").children(
            question.options.map((option, index) =>
              question.multi
                ? h.label.class("option option-check", picked.includes(option) && "option-on").children(
                    h.input
                      .attr("type", "checkbox")
                      .class("check-box")
                      .checked(picked.includes(option))
                      .on("change", AppMessage.PickedOption({ id, q, option })),
                    h.span.children(option),
                  )
                : h.button
                    .class("option", picked.includes(option) && "option-on")
                    .attr("type", "button")
                    .attr("aria-pressed", picked.includes(option) ? "true" : "false")
                    .on("click", AppMessage.PickedOption({ id, q, option }))
                    .children(h.span.class("option-n").children(String(index + 1)), option),
            ),
          ),
          OwnAnswer(h, key, `Answer "${question.header}" in your own words`, null, draftOf(model, key)),
        )
      }),
      h.div.class("card-actions").children(
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .disabled(!allAnswered(model, id, questions.length))
          .children("Submit answers"),
        h.span.class("hint").children(allAnswered(model, id, questions.length) ? "" : "Answer each question to submit"),
      ),
    )
}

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
      question ? Questions(h, model, terminal) : false,
      question
        ? false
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
      ),
      ask.allow_other &&
        h.form
          .class("card-reply")
          .on("submit", AppMessage.SentAskReply({ ask: ask.id }), { preventDefault: true })
          .children(OwnAnswer(h, `ask:${ask.id}`, `Answer ${ask.bot} in your own words`, AppMessage.SentAskReply({ ask: ask.id }), draft)),
    )
}
