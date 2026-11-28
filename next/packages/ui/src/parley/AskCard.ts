import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { Ask, AskAnswer, threadPath, timeOf, undoable } from "../domain/parley.ts"

export const AskCardMessage = UiSchema.TaggedEnum({
  ClickedOption: { choice: Schema.String },
  PressedDigit: { digit: Schema.Number },
  ClickedOther: {},
  UpdatedOther: { value: Schema.String },
  SubmittedOther: {},
  ClickedCancelOther: {},
  ClickedDrop: {},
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
  /** Parley's word on the ask after the person acted on it: answered, dropped or open again. */
  Settled: { ask: Ask },
})

const decodeAsk = Schema.decodeUnknownSync(AskAnswer)

type Settled =
  | { readonly ok: true; readonly ask: Ask }
  | { readonly ok: false; readonly reason: string }

const settle = async (id: string, verb: string, body?: unknown): Promise<Settled> => {
  const answer = await request("POST", `/api/parley/asks/${encodeURIComponent(id)}/${verb}`, body)
  if (!answer.ok) return answer
  try {
    return { ok: true, ask: decodeAsk(answer.body).ask }
  } catch {
    return { ok: false, reason: "parley's answer made no sense" }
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

/** Dismisses an ask without answering it. Parley waits a while before it tells the bot. */
export const DropAsk = Command.make("asks/DropAsk", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const settled = await settle(id, "drop")
    return settled.ok
      ? AskCardMessage.SucceededDropAsk({ ask: settled.ask })
      : AskCardMessage.FailedDropAsk({ reason: settled.reason })
  }),
)

/** Undoes a drop, while parley still allows it. */
export const ReopenAsk = Command.make("asks/ReopenAsk", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const settled = await settle(id, "reopen")
    return settled.ok
      ? AskCardMessage.SucceededReopenAsk({ ask: settled.ask })
      : AskCardMessage.FailedReopenAsk({ reason: settled.reason })
  }),
)

const Other = Html.ref("AskCard.other", "input")

const focusOther = HtmlCommand.focus(Other, () => Component.noop)

const AskCardProps = Schema.Struct({
  ask: Ask,
  /** The first card of its queue, drawn larger. */
  first: Schema.Boolean,
  /** Whether the keys `1`-`9` press this card's options. */
  keyed: Schema.Boolean,
  /** Whether the card links to its thread; off inside that thread. */
  linked: Schema.Boolean,
})

const AskCardModel = Schema.Struct({
  /** Whether the one-line answer is open in place of the buttons. */
  otherOpen: Schema.Boolean,
  other: Schema.String,
  /** A request is on its way; nothing else is sent meanwhile. */
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** The time, while a drop can still be undone; the line goes when it cannot. */
  now: Schema.Number,
})

const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

/** How often a dropped ask checks whether its undo has run out. */
export const undoEvery = "5 seconds"

const kindOf = (ask: Ask): string => (ask.category === "other" ? "ask" : ask.category)

/**
 * One bot's question: one button per option, a line for an answer in the
 * person's own words, and Drop. A dropped ask is one quiet line with Undo
 * for as long as parley lets the drop be taken back.
 */
export const AskCard = Html.component({
  name: "AskCard",
  props: AskCardProps,
  model: AskCardModel,
  message: AskCardMessage,
  events: AskCardEvents,
  restore: false,
}).make({
  init: ($) => $.set({ otherOpen: false, other: "", busy: false, error: null, now: 0 }),
  update: {
    ClickedOption: ($, { choice }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            AnswerAsk.make({ id: $.props.ask.id, choice, other: null }),
          ),
    PressedDigit: ($, { digit }) => {
      const option = $.props.ask.options[digit - 1]
      return $.model.busy || $.props.ask.state !== "open" || option === undefined
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            AnswerAsk.make({ id: $.props.ask.id, choice: option.id, other: null }),
          )
    },
    ClickedOther: ($) => $.evolve({ otherOpen: true, error: null }).run(focusOther),
    UpdatedOther: ($, { value }) => $.evolve({ other: value }),
    SubmittedOther: ($) =>
      $.model.busy || $.model.other.trim() === ""
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            AnswerAsk.make({ id: $.props.ask.id, choice: null, other: $.model.other.trim() }),
          ),
    ClickedCancelOther: ($) => $.evolve({ otherOpen: false }),
    ClickedDrop: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(DropAsk.make({ id: $.props.ask.id })),
    ClickedUndo: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(ReopenAsk.make({ id: $.props.ask.id })),
    SucceededAnswerAsk: ($, { ask }) =>
      $.evolve({ busy: false, otherOpen: false, other: "" }).emit(AskCardEvents.Settled({ ask })),
    FailedAnswerAsk: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    SucceededDropAsk: ($, { ask }) =>
      $.evolve({ busy: false, otherOpen: false }).emit(AskCardEvents.Settled({ ask })),
    FailedDropAsk: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    SucceededReopenAsk: ($, { ask }) =>
      $.evolve({ busy: false }).emit(AskCardEvents.Settled({ ask })),
    FailedReopenAsk: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    Ticked: ($, { now }) => $.evolve({ now }),
  },
  subscriptions: ({ props, model }) => [
    props.keyed &&
      props.ask.state === "open" &&
      !model.otherOpen &&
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
    const { ask, first, keyed, linked } = h.props
    const thread = threadPath(ask.bot, ask.thread_id)
    if (ask.state !== "open") {
      // Nothing once the drop is final: the bot has been told.
      if (!undoable(ask, model.now)) return h.div.attr("hidden", "")
      return h.p
        .class("ask-dropped")
        .attr("role", "status")
        .children(
          "Dropped. ",
          h.button
            .class("ask-undo")
            .disabled(model.busy)
            .on("click", AskCardMessage.ClickedUndo())
            .children("Undo"),
          h.span.class("ask-dropped-what").children(`${ask.bot}: ${ask.question}`),
          model.error !== null && h.span.class("ask-dropped-error").children(model.error),
        )
    }
    return h.article
      .class(first ? "card card-first" : "card")
      .attr("data-attention", "needs-you")
      .attr("aria-label", `${ask.bot} asks: ${ask.question}`)
      .children(
        h.header
          .class("card-head")
          .children(
            h.span.class("card-who").children(ask.bot),
            h.span
              .class("card-kind")
              .children(
                kindOf(ask),
                ask.deadline !== undefined && ` · until ${timeOf(ask.deadline)}`,
              ),
          ),
        h.p.class("card-text").children(ask.question),
        ask.why !== undefined && h.p.class("card-why").children(ask.why),
        // The session's own words about the tool call: shown as text, in a
        // block that renders nothing.
        ask.permission !== undefined && [
          h.p.class("card-detail").children(ask.permission.tool_name),
          ask.permission.description !== "" &&
            h.p.class("card-why").children(ask.permission.description),
          h.pre.class("card-pre").children(ask.permission.input_preview),
        ],
        model.error !== null && h.p.class("now-error").attr("role", "alert").children(model.error),
        model.otherOpen
          ? h.form
              .class("ask-other")
              .on("submit", AskCardMessage.SubmittedOther(), { preventDefault: true })
              .children(
                h.input
                  .class("field-input")
                  .ref(Other)
                  .attr("aria-label", `Your answer to ${ask.bot}`)
                  .attr("placeholder", "Your answer")
                  .attr("autocomplete", "off")
                  .value(model.other)
                  .on("input", ({ value }) => AskCardMessage.UpdatedOther({ value }))
                  .on(
                    "keydown",
                    ({ key }) =>
                      key === "Escape" ? AskCardMessage.ClickedCancelOther() : undefined,
                    { preventDefault: true },
                  ),
                h.button
                  .class("action action-primary")
                  .attr("type", "submit")
                  .disabled(model.busy)
                  .children(model.busy ? "Sending…" : "Send"),
                h.button
                  .class("action")
                  .attr("type", "button")
                  .on("click", AskCardMessage.ClickedCancelOther())
                  .children("Cancel"),
              )
          : h.div.class("card-actions").children(
              ask.options.map((option, index) =>
                h.button
                  .key(option.id)
                  .class("action action-primary")
                  .disabled(model.busy)
                  .on("click", AskCardMessage.ClickedOption({ choice: option.id }))
                  .children(keyed && h.kbd.children(String(index + 1)), option.label),
              ),
              ask.allow_other &&
                h.button
                  .class("action")
                  .on("click", AskCardMessage.ClickedOther())
                  .children("Other…"),
              linked && h.a.class("action").attr("href", thread).children("Open thread"),
              h.button
                .class("action action-quiet")
                .attr("aria-label", `Drop ${ask.bot}'s question`)
                .disabled(model.busy)
                .on("click", AskCardMessage.ClickedDrop())
                .children("Drop"),
            ),
      )
  },
})
