import { Html } from "@effect/ui/html"
import type { View } from "@effect/ui"
import type { Bot, Terminal } from "@throne/protocol"
import { askerOf, optionLink, type Ask } from "../domain/chat.ts"
import type { PermissionAsked } from "../domain/fleet.ts"
import {
  asksTrust,
  idOf,
  permissionAsked,
  permissionOf,
  projectOf,
  questionsOf,
  titleOf,
  type Waiting,
} from "../domain/fleet.ts"
import { elapsed } from "../domain/time.ts"
import { enterKeyHint, sends, touchKeyboard } from "../domain/sendKey.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, draftOf } from "../model.ts"
import { agentRoute, askRoute, botRoute, href } from "../routes.ts"
import { Mark } from "../ui.ts"
import { machineOfAddress } from "../terminal/clipboard.ts"
import { Icon } from "../icons.ts"
import { Button } from "../ui/Button.ts"
import {
  CardActions,
  CardDetail,
  CardProse,
  CardHead,
  CardTitle,
  cardClass,
  chipClass,
  codeClass,
  codeTextClass,
} from "../ui/Card.ts"
import { areaClass } from "../ui/Field.ts"
import { Prose } from "../ui/Prose.ts"
import { pendingPlan } from "../domain/turns.ts"
import { isPlanAsk } from "../domain/agentAsks.ts"
import { groupArrived, groupMembers } from "@throne/protocol"

/** One ref per card place, so j/k can move focus onto a card. */
export const cardRefs = Array.from({ length: 12 }, (_, index) =>
  Html.ref(`Now.card${index}`, "article"),
)

/** Keeps a key inside the control it was pressed on: Enter on a chip presses the chip, not the card. */
const stay = () => undefined

/**
 * What a card says, between its head and its answers. In Now's carousel on a
 * phone the card has a height cap and this part scrolls inside it, so
 * the answers stay in reach however long the question is.
 */
const Body = (h: Html.H<AppMessage>, ...kids: View.Children<AppMessage, never>) =>
  h.div.class("card-body flex min-w-0 flex-col gap-3").children(kids)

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
    aside?: View.Input<AppMessage, never>
    alert?: boolean
  },
) => CardHead(h, { mark: Mark(h, options.alert ? "error" : "needs-you"), stay, ...options })

/** A command or a path: one mono line, the rest behind "Show all". */
const Code = (h: Html.H<AppMessage>, model: AppModel, key: string, text: string) => {
  const open = model.expanded[key] === true
  const long = text.length > 64
  return h.div.class(codeClass, open && "code-open").children(
    // Open, the whole text wraps, breaking anywhere a path has no spaces.
    h.code
      .class(
        open
          ? "code-text min-w-0 flex-1 font-mono text-12 text-ink whitespace-pre-wrap wrap-anywhere"
          : codeTextClass,
      )
      .attr("title", text)
      .children(text),
    long &&
      Button(h, { kind: "link", label: open ? "Show less" : "Show all", hook: "link-button" })
        .attr("aria-expanded", open ? "true" : "false")
        .on("click", AppMessage.ToggledExpand({ key }))
        .on("keydown", stay),
  )
}

/**
 * The person's own words: AskUserQuestion always takes them. The person's send
 * key sends, as in a chat's reply box (sendKey.ts): Shift+Enter, or a phone's
 * return, starts a new line. A pasted or dropped image
 * goes to the asker's machine and reads "[Image 1]" here, as in Claude Code;
 * the answer names its path there.
 */
const OwnAnswer = (
  h: Html.H<AppMessage>,
  options: {
    key: string
    label: string
    send: AppMessage
    value: string
    machine: string
    placeholder?: string
  },
) =>
  h.form
    // A line of its own under the choices, as wide as the card: beside the last
    // choice it was too narrow for its placeholder.
    .class("own flex min-w-0 basis-full items-end gap-2")
    .on("submit", options.send, { preventDefault: true })
    .children(
      h.textarea
        .class(areaClass("own-field min-h-control flex-1 resize-none field-sizing-content"))
        .attr("rows", "1")
        .attr("aria-label", options.label)
        // A phone's field is 16px (app.css), where the paste hint wrapped it to two lines.
        .attr(
          "placeholder",
          options.placeholder ??
            (touchKeyboard()
              ? "Answer in your own words"
              : "Or answer in your own words · paste an image"),
        )
        .attr("enterkeyhint", enterKeyHint())
        .value(options.value)
        .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: options.key, value }))
        .on(
          "keydown",
          ({ key: pressed, shift, meta, ctrl, composing }) =>
            sends({ key: pressed, shift, meta, ctrl, composing }) ? options.send : undefined,
          { preventDefault: true },
        )
        // The app's one AnswerPastes watcher takes a file pasted or dropped here.
        .attr("data-answer-field", options.key)
        .attr("data-answer-machine", options.machine),
      Button(h, { kind: "secondary", label: "Send", type: "submit" })
        .on("keydown", stay)
        .disabled(options.value.trim() === ""),
    )

const linkIcon = {
  sms: "link-sms",
  tel: "link-tel",
  mailto: "link-mailto",
  web: "external",
} as const

/**
 * A choice on a card; on the focused card (`live`) its key is shown and
 * works. Elsewhere it holds no room, so the label sits centred in its own
 * width. With a link it is a real `<a>`: the press answers with it and the
 * browser follows the link itself, so iOS hands an sms: or tel: link to
 * Messages or Phone.
 */
const Chip = (
  h: Html.H<AppMessage>,
  options: {
    label: string
    message: AppMessage
    key?: string
    live?: boolean
    primary?: boolean
    pressed?: boolean
    link?: ReturnType<typeof optionLink>
  },
) =>
  (options.link
    ? h.a
        .attr("href", options.link.href)
        .attr("target", options.link.kind === "web" ? "_blank" : undefined)
        .attr("rel", options.link.kind === "web" ? "noopener noreferrer" : undefined)
        .attr("title", `Opens ${options.link.href.slice(0, 120)}`)
        .attr("data-option-link", options.link.kind)
    : h.button.attr("type", "button")
  )
    .class(
      chipClass(options.primary === true, options.pressed === true),
      options.link && "no-underline",
    )
    .attr(
      "aria-pressed",
      options.pressed === undefined ? undefined : options.pressed ? "true" : "false",
    )
    .attr("aria-keyshortcuts", options.live === true ? options.key : undefined)
    .on("click", options.message)
    .on("keydown", stay)
    .children(
      options.pressed ? Icon(h, "check") : false,
      options.link ? Icon(h, linkIcon[options.link.kind]) : false,
      // The key takes the chip's own colour, so it reads on a primary chip too; a phone has no keys.
      options.live === true && options.key
        ? h.kbd
            .class("chip-key flex-none border-current text-current opacity-75 max-md:hidden")
            .children(options.key)
        : false,
      options.label,
    )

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
  return h.div.class("questions flex flex-col gap-2").children(
    questions.slice(0, q).map((done, index) =>
      h.p
        .key(`done${index}`)
        .class("card-answered flex flex-wrap items-baseline gap-2 text-13 text-ink")
        .children(
          h.span.class("card-answered-q text-muted").children(`${done.header}:`),
          h.span.children((model.picks[`${id}:${index}`] ?? []).join(", ")),
          Button(h, { kind: "link", label: "Change", hook: "link-button" }).on(
            "click",
            AppMessage.ClearedPick({ id, q: index }),
          ),
        ),
    ),
    CardTitle(h, question.text).key("title"),
    question.multi ? CardDetail(h, "Pick any, then submit.").key("hint") : false,
    CardActions(
      h,
      ...question.options.map((option, index) =>
        single
          ? Chip(h, {
              label: option,
              message: AppMessage.AnsweredQuestion({ id, choice: index + 1 }),
              ...(index < 9 ? { key: String(index + 1) } : {}),
              live: focused,
            })
          : Chip(h, {
              label: option,
              message: AppMessage.PickedOption({ id, q, option }),
              pressed: picked.includes(option),
              ...(index < 9 ? { key: String(index + 1) } : {}),
              live: focused,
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
        Button(h, { kind: "primary", label: "Submit" })
          .disabled(picked.length === 0)
          .on("click", AppMessage.SubmittedAnswers({ id })),
      OwnAnswer(h, {
        key,
        label: `Answer "${question.header}" in your own words`,
        send: single
          ? AppMessage.SentQuestionText({ id })
          : AppMessage.CommittedAnswerText({ id, q }),
        value: draftOf(model, key),
        machine: machineOfAddress(terminal.address),
      }),
    ).key("choices"),
  )
}

/**
 * The plan an agent asks to approve, as the chat draws Markdown, in a scroll
 * area of its own: a long plan scrolls inside the card, and its answers stay in view.
 */
const Plan = (h: Html.H<AppMessage>, plan: string) =>
  h.div
    .class(
      "card-plan max-h-plan min-w-0 overflow-y-auto overscroll-contain rounded-control border border-line bg-fill px-3 py-2 text-13 text-ink",
    )
    .attr("role", "region")
    .attr("aria-label", "Plan")
    .attr("tabindex", "0")
    .on("keydown", stay)
    .children(Prose(h, plan))

/**
 * What a permission dialog would allow, in full: the person answers on it.
 * Read off the screen, a dialog's body (a description, a command, a diff)
 * shows whole, scrolling inside the card when long. When throne knows nothing
 * of it, the card says so rather than ask for a blind answer.
 */
const Permission = (
  h: Html.H<AppMessage>,
  model: AppModel,
  id: string,
  asked: PermissionAsked | undefined,
) =>
  asked === undefined || (asked.what === "" && asked.detail === "")
    ? Body(
        h,
        CardTitle(h, asked?.question ?? "Allow what it asks?"),
        h.p
          .class("text-sm text-muted")
          .children(
            "Throne couldn’t read this dialog. Open the agent’s terminal to see what it would do before you answer.",
          ),
      )
    : asked.what === ""
      ? Body(h, CardTitle(h, asked.question), Code(h, model, `card:${id}`, asked.detail))
      : Body(
          h,
          CardTitle(h, asked.question),
          CardDetail(h, asked.what),
          asked.detail !== "" &&
            h.pre
              .class(
                "card-dialog max-h-plan min-w-0 overflow-y-auto overscroll-contain rounded-control border border-line bg-stage px-2 py-1 font-mono text-12 text-ink whitespace-pre-wrap wrap-anywhere",
              )
              .attr("tabindex", "0")
              .on("keydown", stay)
              .children(asked.detail),
        )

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
  // Plan mode's dialog, as herdr-core names it, with its plan when the agent's
  // chat has been read. Only that dialog: a held chat can lag behind, and an old
  // plan must never stand over a command's permission.
  const plan =
    permission?.trim().toLowerCase() === "approve plan"
      ? pendingPlan(model.world.transcripts[terminal.address]?.events ?? [])
      : undefined
  const kind =
    questions.length > 0 ? "Question" : trust ? "Trust" : permission ? "Permission" : "Input"
  const many = questions.length > 1
  return CardShell(h, index, AppMessage.ClickedGo({ route: agentRoute(id) }))
    .key(terminal.address)
    .class(cardClass(focused), "focus:outline-none")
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
        ? Body(h, Questions(h, model, terminal, focused))
        : trust
          ? [
              Body(
                h,
                CardTitle(h, "Trust this folder?"),
                Code(h, model, `card:${id}`, terminal.cwd ?? ""),
              ),
              CardActions(
                h,
                Chip(h, {
                  label: "Trust",
                  message: AppMessage.TrustedFolder({ id }),
                  primary: true,
                  key: "y",
                  live: focused,
                }),
                Chip(h, {
                  label: "Don't trust, close",
                  message: AppMessage.DeclinedTrust({ id }),
                  key: "d",
                  live: focused,
                }),
              ),
            ]
          : !permission && terminal.status?.kind != null
            ? Body(h, CardTitle(h, "Answer in the agent’s terminal."))
            : !permission
              ? [
                  // A dialog throne cannot read, such as a notice that holds the
                  // session until Enter: its keys, so a phone can answer it too.
                  Body(
                    h,
                    CardTitle(h, "A dialog is open in the agent’s terminal."),
                    h.p.class("text-sm text-muted").children("Enter continues it, Esc cancels it."),
                  ),
                  CardActions(
                    h,
                    Chip(h, {
                      label: "Enter",
                      message: AppMessage.PressedDialogKey({ id, key: "enter" }),
                      primary: true,
                      key: "y",
                      live: focused,
                    }),
                    Chip(h, {
                      label: "Esc",
                      message: AppMessage.PressedDialogKey({ id, key: "esc" }),
                      key: "d",
                      live: focused,
                    }),
                  ),
                ]
              : [
                  plan !== undefined
                    ? Body(h, CardTitle(h, "Approve this plan?"), Plan(h, plan))
                    : Permission(h, model, id, permissionAsked(terminal)),
                  CardActions(
                    h,
                    Chip(h, {
                      label: plan !== undefined ? "Approve" : "Allow once",
                      message: AppMessage.AllowedPermission({ id }),
                      primary: true,
                      key: "y",
                      live: focused,
                    }),
                    Chip(h, {
                      label: plan !== undefined ? "Keep planning" : "Deny",
                      message: AppMessage.DeniedPermission({ id }),
                      key: "d",
                      live: focused,
                    }),
                  ),
                ],
    )
}

/** A question of a dialog's, answered for its Submit: the person's words, else the choice they picked. */
const groupAnswered = (model: AppModel, ask: Ask): boolean =>
  draftOf(model, `ask:${ask.id}`).trim() !== "" ||
  ask.options.some((option) => option.id === model.picks[`ask:${ask.id}`]?.[0])

/**
 * An agent's dialog of several questions, on one card: each question's
 * choices are held (pressed) rather than sent, its own words beside them, and
 * one Submit sends every answer once each question has one. Never a part of
 * them: the agent goes on only with the whole dialog answered.
 */
const DialogQuestions = (
  h: Html.H<AppMessage>,
  model: AppModel,
  members: ReadonlyArray<Ask>,
  options: { readonly who: string; readonly machine: string; readonly focused: boolean },
) => {
  const lead = members[0]!
  const size = Math.max(lead.group?.size ?? members.length, members.length)
  // Filed so far, whatever their state: a question answered elsewhere has arrived too.
  const arrived = groupArrived([...model.world.asks, ...model.world.closedAsks], lead)
  const done = members.filter((one) => groupAnswered(model, one)).length
  const ready = done === members.length && arrived >= size
  // The number keys pick for the first question still without an answer.
  const next = members.find((one) => !groupAnswered(model, one))
  return [
    Body(
      h,
      ...members.map((ask, at) => {
        const key = `ask:${ask.id}`
        const words = draftOf(model, key).trim() !== ""
        const picked = words ? undefined : model.picks[key]?.[0]
        return h.section
          .key(`q-${ask.id}`)
          .class(
            "card-dialog-question flex min-w-0 flex-col gap-2",
            at > 0 && "border-t border-line pt-3",
          )
          .attr("aria-label", `Question ${at + 1} of ${size}`)
          .attr("data-group-ask", ask.id)
          .children(
            CardTitle(h, ask.question),
            ask.why ? CardProse(h, ask.why) : false,
            CardActions(
              h,
              ...ask.options.map((option, index) =>
                Chip(h, {
                  label: option.label,
                  message: AppMessage.PickedAskOption({ ask: ask.id, option: option.id }),
                  pressed: picked === option.id,
                  ...(index < 9 && next === ask ? { key: String(index + 1) } : {}),
                  live: options.focused && next === ask,
                }),
              ),
              ask.allow_other &&
                h.textarea
                  .class(
                    areaClass(
                      "own-field min-h-control min-w-0 basis-full resize-none field-sizing-content",
                    ),
                  )
                  .attr("rows", "1")
                  .attr("aria-label", `Answer "${ask.question.slice(0, 80)}" in your own words`)
                  .attr(
                    "placeholder",
                    touchKeyboard()
                      ? "Or in your own words"
                      : "Or in your own words · paste an image",
                  )
                  .attr("enterkeyhint", enterKeyHint())
                  .value(draftOf(model, key))
                  .on("input", ({ value }) => AppMessage.UpdatedDraft({ key, value }))
                  // The send key submits the dialog, and only once every question has its answer.
                  .on(
                    "keydown",
                    ({ key: pressed, shift, meta, ctrl, composing }) =>
                      sends({ key: pressed, shift, meta, ctrl, composing })
                        ? AppMessage.SubmittedAskGroup({ lead: lead.id })
                        : undefined,
                    { preventDefault: true },
                  )
                  .attr("data-answer-field", key)
                  .attr("data-answer-machine", options.machine),
            ),
          )
      }),
    ),
    CardActions(
      h,
      Button(h, { kind: "primary", label: "Submit", hook: "ask-submit" })
        .attr("aria-label", `Submit ${size} answers to ${options.who}`)
        .disabled(!ready)
        .on("click", AppMessage.SubmittedAskGroup({ lead: lead.id }))
        .on("keydown", stay),
      CardDetail(
        h,
        arrived < size
          ? `${arrived} of ${size} questions here so far`
          : `${done + size - members.length} of ${size} answered`,
      ).key("progress"),
    ).key("submit"),
  ]
}

const categoryLabel: Record<Ask["category"], string> = {
  money: "Money",
  people: "People",
  other: "Ask",
  permission: "Permission",
}

/** Where `expanded` keeps an ask minimized in its agent's Chat. */
export const askMinimizedKey = (id: string) => `ask-min:${id}`

/**
 * A bot's ask from chat: its options, and its own words where the bot
 * takes them. `linked` names the bot and links to its chat, as Now does; inside the
 * conversation it would only repeat what is around it.
 */
export const AskCard = (
  h: Html.H<AppMessage>,
  model: AppModel,
  ask: Ask,
  linked: boolean,
  focused = false,
  index: number | null = null,
  /** In an agent's Chat, where the card sits over the conversation: it can be put down to one line. */
  minimizable = false,
) => {
  const minimized = minimizable && model.expanded[askMinimizedKey(ask.id)] === true
  const who = askerOf(ask)
  const agent = ask.agent
  // A hook's ask for a dialog outside throne's terminals: shown, answered there.
  const terminalOnly = agent?.terminal_only === true
  const keys = (index: number) =>
    ask.options.length === 2 ? (index === 0 ? "y" : "d") : index < 9 ? String(index + 1) : undefined
  const where = agent ? (agent.source === "hook" ? "Dialog" : "Agent") : "Chat"
  const link = agent ? (agent.page ? agent.page : null) : href(askRoute(ask))
  // A plan reads as a document: it takes the width it is given, where other asks keep a dialog's.
  const inline = !linked && !isPlanAsk(ask)
  // A dialog of several questions: one card for all of them, answered with one Submit.
  const members =
    ask.group !== undefined && !terminalOnly
      ? groupMembers(
          model.world.asks.filter((one) => model.answeredAsks[one.id] !== true),
          ask,
        )
      : []
  const dialog = members.length > 0 ? members : undefined
  const machine = agent
    ? machineOfAddress(agent.address)
    : (model.world.bots.find((one) => one.name === ask.bot)?.machine ?? "")
  return CardShell(
    h,
    index,
    linked && (!agent || agent.page) ? AppMessage.ClickedGo({ route: askRoute(ask) }) : null,
  )
    .key(ask.id)
    .class(cardClass(focused, inline), "focus:outline-none")
    .attr("aria-label", `${ask.alert ? "Alert" : categoryLabel[ask.category]} from ${who}`)
    .attr("data-alert", ask.alert ? "" : undefined)
    .attr("aria-current", focused ? "true" : undefined)
    .attr("data-minimized", minimized ? "" : undefined)
    .children(
      Head(h, {
        alert: ask.alert === true,
        kind: ask.alert
          ? "Alert"
          : ask.blocking
            ? "Blocking"
            : agent?.source === "hook"
              ? "Question"
              : categoryLabel[ask.category],
        who: linked || ask.alert ? who : `${who} asks`,
        where: linked && !ask.alert ? where : "",
        link: linked ? link : null,
        age: elapsed(model.now - Date.parse(ask.created_at)),
        ...(dialog ? { step: `${Math.max(ask.group?.size ?? 0, dialog.length)} questions` } : {}),
        aside: h.span.class("flex items-center gap-3").children(
          // Out of the way of the conversation under it, and back: the ask stays open either way.
          minimizable &&
            Button(h, {
              kind: "link",
              label: minimized ? "Expand" : "Minimize",
              hook: "ask-minimize text-12",
              ariaLabel: `${minimized ? "Expand" : "Minimize"} ${who}'s question`,
            })
              .attr("aria-expanded", minimized ? "false" : "true")
              .on("click", AppMessage.ToggledExpand({ key: askMinimizedKey(ask.id) }))
              .on("keydown", stay),
          // Dismissed without an answer: the bot is told only once the Undo has run out.
          Button(h, {
            kind: "link",
            label: "Dismiss",
            hook: "ask-drop text-12",
            ariaLabel: `Dismiss ${who}'s ${ask.alert ? "alert" : "question"}`,
          })
            .attr("aria-keyshortcuts", focused ? "x" : undefined)
            .on("click", AppMessage.DroppedAsk({ ask: ask.id }))
            .on("keydown", stay),
        ),
      }),
      minimized &&
        h.p
          .class("ask-question truncate-1 min-w-0 text-13 font-medium text-strong")
          .attr("title", ask.question)
          .children(ask.question),
      !minimized &&
        dialog !== undefined &&
        DialogQuestions(h, model, dialog, { who, machine, focused }),
      !minimized &&
        dialog === undefined &&
        Body(
          h,
          // The question is the way to whoever asked it, as the name above it is: on Now and in the Inbox.
          CardTitle(
            h,
            linked && link !== null
              ? h.a
                  .class("card-title-link text-inherit no-underline hover:text-accent")
                  .attr("href", link)
                  .attr("title", `Open ${who}`)
                  .children(ask.question)
              : ask.question,
          ),
          ask.why ? CardProse(h, ask.why) : false,
          ask.permission ? Code(h, model, `ask:${ask.id}`, ask.permission.input_preview) : false,
          terminalOnly &&
            CardDetail(
              h,
              "Answer it in the agent's own terminal: this session is not one throne can type into.",
            ),
        ),
      !minimized &&
        dialog === undefined &&
        !ask.alert &&
        CardActions(
          h,
          ...(terminalOnly ? [] : ask.options).map((option, index) => {
            // Inline in a Chat the card never takes keys, so it holds no room for them.
            const key = minimizable ? undefined : keys(index)
            const link = optionLink(option)
            return Chip(h, {
              label: option.label,
              message: AppMessage.AnsweredAsk({ ask: ask.id, option: option.id }),
              primary: index === 0,
              ...(key ? { key } : {}),
              live: focused,
              ...(link ? { link } : {}),
            })
          }),
          ask.allow_other &&
            !terminalOnly &&
            OwnAnswer(h, {
              key: `ask:${ask.id}`,
              label: `Answer ${who} in your own words`,
              send: AppMessage.SentAskReply({ ask: ask.id }),
              value: draftOf(model, `ask:${ask.id}`),
              // The asker's machine: an agent's, or where the bot runs.
              machine,
            }),
        ),
    )
}

/**
 * A bot whose outage was alerted: what is wrong with it, since when, and a
 * way to it. It leaves the Inbox when the bot is back, stopped or held.
 */
export const BotDownCard = (
  h: Html.H<AppMessage>,
  model: AppModel,
  bot: Bot,
  focused = false,
  index: number | null = null,
) => {
  const state = bot.health?.state ?? "down"
  const since = bot.health?.since ? Date.parse(bot.health.since) : Number.NaN
  return CardShell(h, index, AppMessage.ClickedGo({ route: botRoute(bot.name) }))
    .key(`bot:${bot.name}`)
    .class(cardClass(focused), "bot-down-card focus:outline-none")
    .attr("aria-label", `${bot.name} is down`)
    .attr("aria-current", focused ? "true" : undefined)
    .children(
      Head(h, {
        kind: "Down",
        who: bot.name,
        where: bot.machine ?? "this machine",
        link: href(botRoute(bot.name)),
        age: Number.isNaN(since) ? "" : elapsed(model.now - since),
        // Out of the Inbox without a restart: throne still judges it, and a new outage shows again.
        aside: Button(h, {
          kind: "link",
          label: "Dismiss",
          hook: "bot-dismiss text-12",
          ariaLabel: `Dismiss ${bot.name}'s outage`,
        })
          .attr("aria-keyshortcuts", focused ? "x" : undefined)
          .on("click", AppMessage.DismissedBotAlert({ name: bot.name }))
          .on("keydown", stay),
      }),
      CardTitle(h, `${bot.name} is ${state === "ok" || state === "starting" ? "down" : state}`),
      bot.health?.reason ? CardDetail(h, bot.health.reason) : false,
      CardActions(
        h,
        Chip(h, {
          label: "Restart",
          message: AppMessage.ClickedRestartBot({ name: bot.name }),
          primary: true,
          key: "y",
          live: focused,
        }),
        Chip(h, {
          label: "Open bot",
          message: AppMessage.ClickedGo({ route: botRoute(bot.name, "terminal") }),
        }),
      ),
    )
}

/** A waiting thing's key: its card's slide and its dot. */
export const waitingKey = (one: Waiting) =>
  one.kind === "agent"
    ? `agent:${idOf(one.terminal)}`
    : one.kind === "bot"
      ? `bot:${one.bot.name}`
      : `ask:${one.ask.id}`

/**
 * The strip of cards under a carousel, Now's and the Inbox's alike, so the two
 * cannot drift apart. Every slide is as tall as the strip's tallest (or, in
 * the Inbox, the room the dialog has); its card is only as tall as what it holds
 * (app.css, `.card-slide`).
 * `refs` gives each card its j/k ref (Now); the classes add each place's own
 * layout to the strip and its slides.
 */
export const CardStrip = (
  h: Html.H<AppMessage>,
  model: AppModel,
  options: {
    readonly items: ReadonlyArray<Waiting>
    readonly focus: number
    readonly refs: boolean
    /** Hides the cards off screen from a screen reader: only where one card shows at a time. */
    readonly hideOthers: boolean
    readonly stripClass: string
    readonly slideClass: string
  },
) => {
  const count = options.items.length
  return h.div.class("card-strip flex touch-pan-y", options.stripClass).children(
    options.items.map((one, index) => {
      const focused = index === options.focus
      const at = options.refs ? index : null
      return h.div
        .key(waitingKey(one))
        .class("card-slide flex min-w-0 flex-none basis-full", options.slideClass)
        .attr("role", "group")
        .attr("aria-roledescription", "card")
        .attr("aria-label", `${index + 1} of ${count}`)
        .attr("aria-hidden", options.hideOthers && !focused ? "true" : undefined)
        .attr("inert", options.hideOthers && !focused ? "" : undefined)
        .children(
          one.kind === "agent"
            ? AgentCard(h, model, one.terminal, focused, at)
            : one.kind === "bot"
              ? BotDownCard(h, model, one.bot, focused, at)
              : AskCard(h, model, one.ask, true, focused, at),
        )
    }),
  )
}
