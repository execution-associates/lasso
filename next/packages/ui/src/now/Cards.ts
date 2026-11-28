import { Html } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
import type { Ask } from "../domain/parley.ts"
import { asksTrust, idOf, permissionOf, projectOf, questionsOf, titleOf } from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { agentRoute, botRoute, href, threadRoute } from "../routes.ts"
import { Mark } from "../ui.ts"

/** One ref per card place, so j/k can move focus onto a card. */
export const cardRefs = Array.from({ length: 12 }, (_, index) =>
  Html.ref(`Now.card${index}`, "article"),
)

/** Keeps a key inside the control it was pressed on: Enter on a chip presses the chip, not the card. */
const stay = () => undefined

/** The card element: focusable, so j/k and Enter work on it. */
const CardShell = (h: Html.H<AppMessage>, index: number | null, open: AppMessage | null) => {
  const card = h.article.attr("tabindex", index === null ? undefined : "-1")
  const ref = index === null ? undefined : cardRefs[index]
  const withRef = ref ? card.ref(ref) : card
  return open === null
    ? withRef
    : withRef.on("keydown", ({ key }) => (key === "Enter" ? open : undefined))
}

/** Whether every question of an agent's dialog has an answer: a pick, or the person's words. */
export const allAnswered = (model: AppModel, id: string, count: number): boolean =>
  Array.from({ length: count }, (_, q) => q).every(
    (q) => (model.picks[`${id}:${q}`]?.length ?? 0) > 0,
  )

/** The first question of a dialog that has no answer yet. */
export const currentQuestion = (model: AppModel, id: string, count: number): number => {
  for (let q = 0; q < count; q += 1) if ((model.picks[`${id}:${q}`]?.length ?? 0) === 0) return q
  return count - 1
}

/** The card's first line: what kind of decision, whose, where, and how long it has waited. */
const Head = (
  h: Html.H<AppMessage>,
  options: {
    kind: string
    who: string
    where: string
    link: string | null
    age: string
    step?: string
  },
) =>
  h.header
    .class("card-head")
    .children(
      Mark(h, "needs-you"),
      h.span.class("tag tag-kind").children(options.kind),
      options.step ? h.span.class("card-step").children(options.step) : false,
      options.link !== null
        ? h.a
            .class("card-who")
            .attr("href", options.link)
            .attr("title", `${options.who} · ${options.where}`)
            .on("keydown", stay)
            .children(
              h.span.class("card-who-name").children(options.who),
              h.span.class("card-who-where").children(options.where),
            )
        : h.span.class("card-who").children(h.span.class("card-who-name").children(options.who)),
      h.span.class("card-age").attr("title", "Waiting for").children(options.age),
    )

/** A command or a path: one mono line, the rest behind "Show all". */
const Code = (h: Html.H<AppMessage>, model: AppModel, key: string, text: string) => {
  const open = model.expanded[key] === true
  const long = text.length > 64
  return h.div.class("code", open && "code-open").children(
    h.code.class("code-text").attr("title", text).children(text),
    long &&
      h.button
        .class("link-button")
        .attr("type", "button")
        .attr("aria-expanded", open ? "true" : "false")
        .on("click", AppMessage.ToggledExpand({ key }))
        .on("keydown", stay)
        .children(open ? "Show less" : "Show all"),
  )
}

/** The person's own words: AskUserQuestion always takes them. Sent with Enter. */
const OwnAnswer = (
  h: Html.H<AppMessage>,
  options: { key: string; label: string; send: AppMessage; value: string; placeholder?: string },
) =>
  h.form
    .class("own")
    .on("submit", options.send, { preventDefault: true })
    .children(
      h.input
        .class("field own-field")
        .attr("type", "text")
        .attr("aria-label", options.label)
        .attr("placeholder", options.placeholder ?? "Or answer in your own words")
        .value(options.value)
        .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: options.key, value }))
        .on("keydown", stay),
      h.button
        .class("button button-small")
        .attr("type", "submit")
        .on("keydown", stay)
        .disabled(options.value.trim() === "")
        .children("Send"),
    )

/** A choice on a card; on the focused card its key is shown. */
const Chip = (
  h: Html.H<AppMessage>,
  options: {
    label: string
    message: AppMessage
    key?: string
    primary?: boolean
    pressed?: boolean
  },
) =>
  h.button
    .class("chip", options.primary && "chip-primary", options.pressed && "chip-on")
    .attr("type", "button")
    .attr(
      "aria-pressed",
      options.pressed === undefined ? undefined : options.pressed ? "true" : "false",
    )
    .attr("aria-keyshortcuts", options.key)
    .on("click", options.message)
    .on("keydown", stay)
    .children(options.key ? h.kbd.class("chip-key").children(options.key) : false, options.label)

/**
 * An agent's questions. One question answers on the first click or in
 * words. Several are asked one at a time ("1 of 2"); each answer moves to
 * the next, and the last, a multi-select, is sent with Submit.
 */
const Questions = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  focused: boolean,
) => {
  const id = idOf(terminal)
  const questions = questionsOf(terminal)
  const single = questions.length === 1 && !questions[0]!.multi
  const q = single ? 0 : currentQuestion(model, id, questions.length)
  const question = questions[q]!
  const picked = model.picks[`${id}:${q}`] ?? []
  const key = `answer:${id}:${q}`
  return h.div.class("questions").children(
    questions.slice(0, q).map((done, index) =>
      h.p
        .key(`done${index}`)
        .class("card-answered")
        .children(
          h.span.class("card-answered-q").children(`${done.header}:`),
          h.span.children((model.picks[`${id}:${index}`] ?? []).join(", ")),
          h.button
            .class("link-button")
            .attr("type", "button")
            .on("click", AppMessage.ClearedPick({ id, q: index }))
            .children("Change"),
        ),
    ),
    h.h2.key("title").class("card-title").children(question.text),
    question.multi
      ? h.p.key("hint").class("card-detail").children("Pick any, then submit.")
      : false,
    h.div
      .key("choices")
      .class("card-choices")
      .children(
        question.options.map((option, index) =>
          single
            ? Chip(h, {
                label: option,
                message: AppMessage.AnsweredQuestion({ id, choice: index + 1 }),
                ...(focused && index < 9 ? { key: String(index + 1) } : {}),
              })
            : Chip(h, {
                label: option,
                message: AppMessage.PickedOption({ id, q, option }),
                pressed: picked.includes(option),
                ...(focused && index < 9 ? { key: String(index + 1) } : {}),
              }),
        ),
        ...picked
          .filter((one) => !question.options.includes(one))
          .map((words) =>
            Chip(h, {
              label: words,
              message: AppMessage.PickedOption({ id, q, option: words }),
              pressed: true,
            }),
          ),
        question.multi &&
          h.button
            .class("button button-primary button-small")
            .attr("type", "button")
            .disabled(picked.length === 0)
            .on("click", AppMessage.SubmittedAnswers({ id }))
            .children("Submit"),
        OwnAnswer(h, {
          key,
          label: `Answer "${question.header}" in your own words`,
          send: single
            ? AppMessage.SentQuestionText({ id })
            : AppMessage.CommittedAnswerText({ id, q }),
          value: draftOf(model, key),
        }),
      ),
  )
}

/** An agent blocked on the person: a question, a permission, or its folder's trust. */
export const AgentCard = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  focused: boolean,
  index: number | null = null,
) => {
  const id = idOf(terminal)
  const questions = questionsOf(terminal)
  const permission = permissionOf(terminal)
  const trust = asksTrust(terminal)
  const kind = questions.length > 0 ? "Question" : trust ? "Trust" : "Permission"
  const many = questions.length > 1
  return CardShell(h, index, AppMessage.ClickedGo({ route: agentRoute(id) }))
    .key(terminal.address)
    .class("card", focused && "card-focused")
    .attr("aria-label", `${kind} from ${titleOf(terminal)}`)
    .attr("aria-current", focused ? "true" : undefined)
    .children(
      Head(h, {
        kind,
        who: titleOf(terminal),
        where: projectOf(terminal),
        link: href(agentRoute(id)),
        age: elapsed(model.now - (terminal.statusMs ?? model.now)),
        ...(many
          ? { step: `${currentQuestion(model, id, questions.length) + 1} of ${questions.length}` }
          : {}),
      }),
      questions.length > 0
        ? Questions(h, model, terminal, focused)
        : trust
          ? [
              h.h2.class("card-title").children("Trust this folder?"),
              Code(h, model, `card:${id}`, terminal.cwd ?? ""),
              h.div.class("card-choices").children(
                Chip(h, {
                  label: "Trust",
                  message: AppMessage.TrustedFolder({ id }),
                  primary: true,
                  ...(focused ? { key: "y" } : {}),
                }),
                Chip(h, {
                  label: "Don't trust, close",
                  message: AppMessage.DeclinedTrust({ id }),
                  ...(focused ? { key: "d" } : {}),
                }),
              ),
            ]
          : [
              h.h2.class("card-title").children("Allow this command?"),
              Code(h, model, `card:${id}`, (permission ?? "").replace(/^Bash\((.*)\)$/s, "$1")),
              h.div.class("card-choices").children(
                Chip(h, {
                  label: "Allow once",
                  message: AppMessage.AllowedPermission({ id }),
                  primary: true,
                  ...(focused ? { key: "y" } : {}),
                }),
                Chip(h, {
                  label: "Deny",
                  message: AppMessage.DeniedPermission({ id }),
                  ...(focused ? { key: "d" } : {}),
                }),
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
 * A bot's ask from parley: its options, and its own words where the bot
 * takes them. `linked` names the bot and its thread, as Now does; inside the
 * conversation it would only repeat what is around it.
 */
export const AskCard = (
  h: Html.H<AppMessage>,
  model: AppModel,
  ask: Ask,
  linked: boolean,
  focused = false,
  index: number | null = null,
) => {
  const thread = model.world.threads.find((one) => one.id === ask.thread_id)
  const keys = (index: number) =>
    focused
      ? ask.options.length === 2
        ? index === 0
          ? "y"
          : "d"
        : index < 9
          ? String(index + 1)
          : undefined
      : undefined
  return CardShell(
    h,
    index,
    linked ? AppMessage.ClickedGo({ route: threadRoute(ask.bot, ask.thread_id) }) : null,
  )
    .key(ask.id)
    .class("card", !linked && "card-inline", focused && "card-focused")
    .attr("aria-label", `${categoryLabel[ask.category]} from ${ask.bot}`)
    .attr("aria-current", focused ? "true" : undefined)
    .children(
      Head(h, {
        kind: categoryLabel[ask.category],
        who: linked ? ask.bot : `${ask.bot} asks`,
        where: linked ? (thread?.title ?? "Parley") : "",
        link: linked ? href(thread ? threadRoute(ask.bot, thread.id) : botRoute(ask.bot)) : null,
        age: elapsed(model.now - Date.parse(ask.created_at)),
      }),
      h.h2.class("card-title").children(ask.question),
      ask.why ? h.p.class("card-detail").children(ask.why) : false,
      ask.permission ? Code(h, model, `ask:${ask.id}`, ask.permission.input_preview) : false,
      h.div.class("card-choices").children(
        ask.options.map((option, index) => {
          const key = keys(index)
          return Chip(h, {
            label: option.label,
            message: AppMessage.AnsweredAsk({ ask: ask.id, option: option.id }),
            primary: index === 0,
            ...(key ? { key } : {}),
          })
        }),
        ask.allow_other &&
          OwnAnswer(h, {
            key: `ask:${ask.id}`,
            label: `Answer ${ask.bot} in your own words`,
            send: AppMessage.SentAskReply({ ask: ask.id }),
            value: draftOf(model, `ask:${ask.id}`),
          }),
      ),
    )
}
