import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { Mark } from "../bot/parts.ts"
import {
  Ask,
  AskAnswer,
  askerOf,
  askPath,
  closedWords,
  openOptionLink,
  optionLink,
  timeOf,
  undoable,
} from "../domain/chat.ts"
import { Icon } from "../icons.ts"
import { AppRoute, askRoute, href, threadRoute } from "../routes.ts"
import { Tag } from "../ui/Badge.ts"
import { Button } from "../ui/Button.ts"
import {
  CardActions,
  CardDetail,
  CardProse,
  Linked,
  CardTitle,
  cardClass,
  chipClass,
  CardCorner,
} from "../ui/Card.ts"
import { areaClass } from "../ui/Field.ts"
import { enterKeyHint, sends, withSendHint } from "../domain/sendKey.ts"

export const AskCardMessage = UiSchema.TaggedEnum({
  ClickedOption: { choice: Schema.String },
  PressedDigit: { digit: Schema.Number },
  UpdatedOther: { value: Schema.String },
  SubmittedOther: {},
  ClickedDrop: {},
  ClickedOpenThread: {},
  ClickedQuestion: {},
  ClickedAnswer: {},
  SucceededOpenThread: { bot: Schema.String, thread: Schema.String },
  FailedOpenThread: { reason: Schema.String },
  ClickedUndo: {},
  SucceededAnswerAsk: { ask: Ask },
  FailedAnswerAsk: { reason: Schema.String },
  SucceededDropAsk: { ask: Ask },
  FailedDropAsk: { reason: Schema.String },
  SucceededReopenAsk: { ask: Ask },
  FailedReopenAsk: { reason: Schema.String },
  Ticked: { now: Schema.Number },
})

export const AskCardEvents = UiSchema.TaggedEnum({
  /** Chat's word on the ask after the person acted on it: answered, dropped or open again. */
  Settled: { ask: Ask },
  /** A compact card's question was pressed: the shell shows the ask whole, in the Inbox's carousel. */
  OpenedAsk: {},
})

const decodeAsk = Schema.decodeUnknownSync(AskAnswer)

type Settled =
  | { readonly ok: true; readonly ask: Ask }
  | { readonly ok: false; readonly reason: string }

const settle = async (id: string, verb: string, body?: unknown): Promise<Settled> => {
  // keepalive: an option that opens a link may take the page away as it answers.
  const answer = await request("POST", `${askPath(id)}/${verb}`, body, verb === "answer")
  if (!answer.ok) return answer
  try {
    return { ok: true, ask: decodeAsk(answer.body).ask }
  } catch {
    return { ok: false, reason: "lasso's answer made no sense" }
  }
}

/** Answers an ask with one of its options, or in the person's own words. */
export const AnswerAsk = Command.make(
  "asks/AnswerAsk",
  {
    args: {
      id: Schema.String,
      choice: Schema.NullOr(Schema.String),
      other: Schema.NullOr(Schema.String),
    },
  },
  ({ id, choice, other }) =>
    Effect.promise(async () => {
      const settled = await settle(id, "answer", choice !== null ? { choice } : { other })
      return settled.ok
        ? AskCardMessage.SucceededAnswerAsk({ ask: settled.ask })
        : AskCardMessage.FailedAnswerAsk({ reason: settled.reason })
    }),
)

/** Dismisses an ask without answering it. Chat waits a while before it tells the bot. */
export const DropAsk = Command.make("asks/DropAsk", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const settled = await settle(id, "drop")
    return settled.ok
      ? AskCardMessage.SucceededDropAsk({ ask: settled.ask })
      : AskCardMessage.FailedDropAsk({ reason: settled.reason })
  }),
)

/** Undoes a drop, while chat still allows it. */
export const ReopenAsk = Command.make("asks/ReopenAsk", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const settled = await settle(id, "reopen")
    return settled.ok
      ? AskCardMessage.SucceededReopenAsk({ ask: settled.ask })
      : AskCardMessage.FailedReopenAsk({ reason: settled.reason })
  }),
)

/** The ask's own thread, made the first time (`POST asks/:ask/thread`). */
export const OpenAskThread = Command.make(
  "asks/OpenAskThread",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/chat/asks/${encodeURIComponent(id)}/thread`)
      if (!answer.ok) return AskCardMessage.FailedOpenThread({ reason: answer.reason })
      const thread = (answer.body as { thread?: { id?: unknown; bot?: unknown } }).thread
      return typeof thread?.id === "string" && typeof thread.bot === "string"
        ? AskCardMessage.SucceededOpenThread({ bot: thread.bot, thread: thread.id })
        : AskCardMessage.FailedOpenThread({ reason: "lasso's answer made no sense" })
    }),
)

const AskCardProps = Schema.Struct({
  ask: Ask,
  /** The first card of its queue. */
  first: Schema.Boolean,
  /** Whether the keys `1`-`9` press this card's options; the card is drawn as the focused one. */
  keyed: Schema.Boolean,
  /** Whether the card links to its thread; off inside that thread, where it sits inline. */
  linked: Schema.Boolean,
  /** The thread the card is drawn in, if any: in the ask's own thread it offers no way there. */
  here: Schema.optionalKey(Schema.String),
  /**
   * A dense card for a strip beside something primary (the Threads panel's
   * foot): its tag and time, the question in two lines that opens its thread,
   * small options, and its own words behind Answer….
   */
  compact: Schema.optionalKey(Schema.Boolean),
  /**
   * Where the ask stays as a record once settled (its thread): a dimmed,
   * compact card that says how it ended, never nothing.
   */
  closed: Schema.optionalKey(Schema.Boolean),
})

const AskCardModel = Schema.Struct({
  other: Schema.String,
  /** A request is on its way; nothing else is sent meanwhile. */
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** The time, while a drop can still be undone; the line goes when it cannot. */
  now: Schema.Number,
  /** A compact card's own-words field is open. */
  answering: Schema.Boolean,
})

const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

/** How often a dropped ask checks whether its undo has run out. */
export const undoEvery = "5 seconds"

const kindLabel: Record<Ask["category"], string> = {
  money: "Money",
  people: "People",
  other: "Ask",
  permission: "Permission",
}

/**
 * One bot's question: a chip per option, the first the likely one, a line
 * for an answer in the person's own words, and Drop. A dropped ask is one
 * quiet line with Undo for as long as chat lets the drop be taken back.
 */
export const AskCard = Html.component({
  name: "AskCard",
  props: AskCardProps,
  model: AskCardModel,
  message: AskCardMessage,
  events: AskCardEvents,
  restore: false,
}).make({
  init: ($) => $.set({ other: "", busy: false, error: null, now: 0, answering: false }),
  update: {
    ClickedOption: ($, { choice }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            AnswerAsk.make({ id: $.props.ask.id, choice, other: null }),
          ),
    PressedDigit: ($, { digit }) => {
      const option = $.props.ask.options[digit - 1]
      if ($.model.busy || $.props.ask.state !== "open" || option === undefined) return $.model
      // A link option's key opens its link as well: a click follows the chip's own <a>.
      if (option.url) openOptionLink(option)
      return $.evolve({ busy: true, error: null }).run(
        AnswerAsk.make({ id: $.props.ask.id, choice: option.id, other: null }),
      )
    },
    UpdatedOther: ($, { value }) => $.evolve({ other: value }),
    SubmittedOther: ($) =>
      $.model.busy || $.model.other.trim() === ""
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            AnswerAsk.make({ id: $.props.ask.id, choice: null, other: $.model.other.trim() }),
          ),
    ClickedDrop: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(DropAsk.make({ id: $.props.ask.id })),
    ClickedAnswer: ($) => $.evolve({ answering: (open) => !open }),
    ClickedQuestion: ($) => $.emit(AskCardEvents.OpenedAsk()),
    ClickedOpenThread: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(OpenAskThread.make({ id: $.props.ask.id })),
    SucceededOpenThread: ($, { bot, thread }) =>
      $.evolve({ busy: false }).run(
        Router.push(AppRoute, threadRoute(bot, thread)).pipe(Command.asNoop),
      ),
    FailedOpenThread: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedUndo: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(ReopenAsk.make({ id: $.props.ask.id })),
    SucceededAnswerAsk: ($, { ask }) =>
      $.evolve({ busy: false, other: "" }).emit(AskCardEvents.Settled({ ask })),
    FailedAnswerAsk: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    SucceededDropAsk: ($, { ask }) =>
      $.evolve({ busy: false }).emit(AskCardEvents.Settled({ ask })),
    FailedDropAsk: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    SucceededReopenAsk: ($, { ask }) =>
      $.evolve({ busy: false }).emit(AskCardEvents.Settled({ ask })),
    FailedReopenAsk: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    Ticked: ($, { now }) => $.evolve({ now }),
  },
  subscriptions: ({ props }) => [
    props.keyed &&
      props.ask.state === "open" &&
      HtmlSubscription.shortcuts(
        digits.map((digit) => ({
          key: String(digit),
          message: AskCardMessage.PressedDigit({ digit }),
        })),
      ),
    props.ask.state === "dropped" &&
      Subscription.make("undo", undoEvery, (every) =>
        Stream.tick(every).pipe(Stream.map(() => AskCardMessage.Ticked({ now: Date.now() }))),
      ),
  ],
  view: (h, model) => {
    const { ask, keyed, linked } = h.props
    const asker = askerOf(ask)
    if (ask.state !== "open") {
      // Once the drop is final the card goes, unless it stays as the thread's record.
      if (!undoable(ask, model.now)) {
        if (h.props.closed !== true) return h.div.attr("hidden", "")
        return h.article
          .class(
            "card ask-closed flex min-w-0 flex-col gap-1 border border-faint bg-plate-deep px-3 py-2 opacity-70",
          )
          .attr("aria-label", `${kindLabel[ask.category]} from ${asker}, closed: ${ask.question}`)
          .children(
            h.header
              .class("card-head flex h-6 min-w-0 items-center gap-2")
              .children(
                Mark(h, "quiet"),
                Tag(h, kindLabel[ask.category], { hook: "tag tag-kind" }),
                h.span
                  .class("card-who min-w-0 flex-1 truncate-1 text-13 text-muted")
                  .children(asker),
                h.span
                  .class("card-age font-mono text-11 text-muted whitespace-nowrap")
                  .attr("title", "Asked at")
                  .children(timeOf(ask.created_at)),
              ),
            h.p
              .class("ask-question line-clamp-2 text-13 font-medium text-ink")
              .attr("title", ask.question)
              .children(ask.question),
            h.p
              .class("ask-closed-how wrap-anywhere text-13 text-muted")
              .attr("role", "status")
              .children(Linked(h, closedWords(ask))),
          )
      }
      return h.p
        .class("ask-dropped flex min-w-0 flex-wrap items-baseline gap-2 text-13 text-muted")
        .attr("role", "status")
        .children(
          "Dismissed.",
          Button(h, { kind: "link", label: "Undo", hook: "ask-undo" })
            .disabled(model.busy)
            .on("click", AskCardMessage.ClickedUndo()),
          h.span.class("ask-dropped-what min-w-0 truncate-1").children(`${asker}: ${ask.question}`),
          model.error !== null && h.span.class("text-bad").children(model.error),
        )
    }
    const who = linked ? asker : `${asker} asks`
    const compact = h.props.compact === true
    return h.article
      .class(cardClass(keyed, !linked), compact && "ask-compact")
      .attr("aria-label", `${kindLabel[ask.category]} from ${asker}: ${ask.question}`)
      .children(
        h.header.class("card-head flex min-w-0 items-center gap-2").children(
          // The head's line; then its corner, Dismiss left of the time.
          h.span.class("card-line flex h-6 min-w-0 flex-1 items-center gap-2").children(
            Mark(h, "needs-you"),
            Tag(h, kindLabel[ask.category], { hook: "tag tag-kind", tone: "accent" }),
            compact
              ? h.span.class("min-w-0 flex-1")
              : linked
                ? h.a
                    .class(
                      "card-who group/who flex min-w-0 flex-1 items-baseline gap-2 no-underline whitespace-nowrap",
                    )
                    .attr("href", href(askRoute(ask)))
                    .attr("title", `Open ${asker}'s session`)
                    .children(
                      h.span
                        .class(
                          "card-who-name truncate-1 text-13 text-ink group-hover/who:text-accent",
                        )
                        .children(who),
                    )
                : h.span
                    .class("card-who flex min-w-0 flex-1")
                    .children(
                      h.span.class("card-who-name truncate-1 text-13 text-ink").children(who),
                    ),
          ),
          CardCorner(
            h,
            h.span
              .class("card-age font-mono text-11 text-muted whitespace-nowrap")
              .attr("title", ask.deadline === undefined ? "Asked at" : "Asked at, and until")
              .children(
                timeOf(ask.created_at),
                ask.deadline !== undefined && ` · until ${timeOf(ask.deadline)}`,
              ),
            h.span.class("flex items-center gap-3").children(
              // Talk it over in its own thread, made the first time; not from inside that thread.
              ask.agent === undefined &&
                (h.props.here === undefined || h.props.here !== ask.discussion_thread_id) &&
                Button(h, {
                  kind: "link",
                  label: "Open thread",
                  hook: "ask-thread text-12",
                  ariaLabel: `Open the thread for ${asker}'s question`,
                })
                  .disabled(model.busy)
                  .on("click", AskCardMessage.ClickedOpenThread()),
              // Dismissed without an answer: left of its time, at the card's top right.
              Button(h, {
                kind: "link",
                label: "Dismiss",
                hook: "ask-drop text-12",
                ariaLabel: `Dismiss ${asker}'s question`,
              })
                .disabled(model.busy)
                .on("click", AskCardMessage.ClickedDrop()),
            ),
          ),
        ),
        compact
          ? // The question opens the ask whole, in the Inbox's carousel; Open thread is the way into its thread.
            h.button
              .class(
                "ask-question line-clamp-2 cursor-pointer wrap-anywhere text-left text-13 font-medium text-strong hover:text-accent",
              )
              .attr("type", "button")
              .attr("title", ask.question)
              .on("click", AskCardMessage.ClickedQuestion())
              .children(ask.question)
          : CardTitle(h, ask.question),
        // Its labels filter the Inbox: shown where it is listed, not inside a conversation.
        linked &&
          (ask.labels ?? []).length > 0 &&
          h.div
            .class("ask-labels flex min-w-0 flex-wrap items-center gap-1")
            .children(
              ...(ask.labels ?? []).map((label) =>
                Tag(h, label, { hook: "ask-label max-w-full truncate-1" }),
              ),
            ),
        !compact && ask.why !== undefined && CardProse(h, ask.why),
        // The session's own words about the tool call: shown as text, in a
        // block that renders nothing.
        ...(ask.permission === undefined || compact
          ? []
          : [
              CardDetail(h, ask.permission.tool_name),
              ask.permission.description !== "" && CardDetail(h, ask.permission.description),
              h.pre
                .class(
                  "code-text card-pre max-h-pre overflow-auto whitespace-pre-wrap wrap-anywhere rounded-control border border-line bg-stage px-2 py-1 font-mono text-12 text-ink",
                )
                .children(ask.permission.input_preview),
            ]),
        model.error !== null &&
          h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
        CardActions(
          h,
          ...ask.options.map((option, index) => {
            const link = optionLink(option)
            // A link option is a real <a>: the click answers and the browser
            // follows the link itself, so iOS hands sms: and tel: to its apps.
            return (
              link
                ? h.a
                    .attr("href", link.href)
                    .attr("target", link.kind === "web" ? "_blank" : undefined)
                    .attr("rel", link.kind === "web" ? "noopener noreferrer" : undefined)
                    .attr("title", `Opens ${link.href.slice(0, 120)}`)
                    .attr("data-option-link", link.kind)
                    .attr("aria-disabled", model.busy ? "true" : undefined)
                : h.button.attr("type", "button").disabled(model.busy)
            )
              .key(option.id)
              .class(chipClass(index === 0, false), link && "no-underline")
              .attr("aria-keyshortcuts", keyed && index < 9 ? String(index + 1) : undefined)
              .on("click", AskCardMessage.ClickedOption({ choice: option.id }))
              .children(
                link &&
                  Icon(
                    h,
                    link.kind === "web"
                      ? "external"
                      : link.kind === "sms"
                        ? "link-sms"
                        : link.kind === "tel"
                          ? "link-tel"
                          : "link-mailto",
                  ),
                // The key takes the chip's own colour, so it reads on a primary chip too; a phone has no keys.
                keyed &&
                  index < 9 &&
                  h.kbd
                    .class(
                      "chip-key flex-none border-current text-current opacity-75 max-md:hidden",
                    )
                    .children(String(index + 1)),
                option.label,
              )
          }),
          compact &&
            ask.allow_other &&
            !model.answering &&
            Button(h, { kind: "link", label: "Answer…", hook: "ask-answer" }).on(
              "click",
              AskCardMessage.ClickedAnswer(),
            ),
          ask.allow_other &&
            (!compact || model.answering) &&
            h.form
              .class("own flex min-w-wrap flex-1 items-end gap-2")
              .on("submit", AskCardMessage.SubmittedOther(), { preventDefault: true })
              .children(
                // A reply box like the thread's own: it grows, and the person's send key
                // (sendKey.ts) sends, so Shift+Enter or a phone's return makes a new line.
                h.textarea
                  .class(areaClass("own-field flex-1 resize-none field-sizing-content"))
                  .attr("rows", "1")
                  .attr("aria-label", `Answer ${asker} in your own words`)
                  .attr("placeholder", withSendHint("Or answer in your own words"))
                  .attr("enterkeyhint", enterKeyHint())
                  .attr("autocomplete", "off")
                  .value(model.other)
                  .on("input", ({ value }) => AskCardMessage.UpdatedOther({ value }))
                  .on(
                    "keydown",
                    ({ key, shift, meta, ctrl, composing }) =>
                      sends({ key, shift, meta, ctrl, composing })
                        ? AskCardMessage.SubmittedOther()
                        : undefined,
                    { preventDefault: true },
                  ),
                Button(h, {
                  type: "submit",
                  label: model.busy && model.other.trim() !== "" ? "Sending…" : "Send",
                  pending: model.busy && model.other.trim() !== "",
                }).disabled(model.busy || model.other.trim() === ""),
              ),
        ),
      )
  },
})
