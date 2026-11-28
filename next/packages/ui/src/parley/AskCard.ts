import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { Mark } from "../bot/parts.ts"
import { Ask, AskAnswer, timeOf, undoable } from "../domain/parley.ts"
import { href, threadRoute } from "../routes.ts"

export const AskCardMessage = UiSchema.TaggedEnum({
  ClickedOption: { choice: Schema.String },
  PressedDigit: { digit: Schema.Number },
  UpdatedOther: { value: Schema.String },
  SubmittedOther: {},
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

const AskCardProps = Schema.Struct({
  ask: Ask,
  /** The first card of its queue. */
  first: Schema.Boolean,
  /** Whether the keys `1`-`9` press this card's options; the card is drawn as the focused one. */
  keyed: Schema.Boolean,
  /** Whether the card links to its thread; off inside that thread, where it sits inline. */
  linked: Schema.Boolean,
})

const AskCardModel = Schema.Struct({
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

const kindLabel: Record<Ask["category"], string> = {
  money: "Money",
  people: "People",
  other: "Ask",
  permission: "Permission",
}

/**
 * One bot's question: a chip per option, the first the likely one, a line
 * for an answer in the person's own words, and Drop. A dropped ask is one
 * quiet line with Undo for as long as parley lets the drop be taken back.
 */
export const AskCard = Html.component({
  name: "AskCard",
  props: AskCardProps,
  model: AskCardModel,
  message: AskCardMessage,
  events: AskCardEvents,
  restore: false,
}).make({
  init: ($) => $.set({ other: "", busy: false, error: null, now: 0 }),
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
    if (ask.state !== "open") {
      // Nothing once the drop is final: the bot has been told.
      if (!undoable(ask, model.now)) return h.div.attr("hidden", "")
      return h.p
        .class("ask-dropped")
        .attr("role", "status")
        .children(
          "Dropped. ",
          h.button
            .class("link-button ask-undo")
            .attr("type", "button")
            .disabled(model.busy)
            .on("click", AskCardMessage.ClickedUndo())
            .children("Undo"),
          h.span.class("ask-dropped-what").children(`${ask.bot}: ${ask.question}`),
          model.error !== null && h.span.class("text-error").children(model.error),
        )
    }
    const who = linked ? ask.bot : `${ask.bot} asks`
    return h.article
      .class("card", !linked && "card-inline", keyed && "card-focused")
      .attr("aria-label", `${kindLabel[ask.category]} from ${ask.bot}: ${ask.question}`)
      .children(
        h.header.class("card-head").children(
          Mark(h, "needs-you"),
          h.span.class("tag tag-kind").children(kindLabel[ask.category]),
          linked
            ? h.a
                .class("card-who")
                .attr("href", href(threadRoute(ask.bot, ask.thread_id)))
                .attr("title", `Open ${ask.bot}'s thread`)
                .children(h.span.class("card-who-name").children(who))
            : h.span.class("card-who").children(h.span.class("card-who-name").children(who)),
          h.span
            .class("card-age")
            .attr("title", ask.deadline === undefined ? "Asked at" : "Asked at, and until")
            .children(
              timeOf(ask.created_at),
              ask.deadline !== undefined && ` · until ${timeOf(ask.deadline)}`,
            ),
        ),
        h.h2.class("card-title").children(ask.question),
        ask.why !== undefined && h.p.class("card-detail").children(ask.why),
        // The session's own words about the tool call: shown as text, in a
        // block that renders nothing.
        ask.permission !== undefined && [
          h.p.class("card-detail").children(ask.permission.tool_name),
          ask.permission.description !== "" &&
            h.p.class("card-detail").children(ask.permission.description),
          h.pre.class("code-text card-pre").children(ask.permission.input_preview),
        ],
        model.error !== null && h.p.class("text-error").attr("role", "alert").children(model.error),
        h.div.class("card-choices").children(
          ask.options.map((option, index) =>
            h.button
              .key(option.id)
              .class("chip", index === 0 && "chip-primary")
              .attr("type", "button")
              .attr("aria-keyshortcuts", keyed && index < 9 ? String(index + 1) : undefined)
              .disabled(model.busy)
              .on("click", AskCardMessage.ClickedOption({ choice: option.id }))
              .children(
                keyed && index < 9 && h.kbd.class("chip-key").children(String(index + 1)),
                option.label,
              ),
          ),
          ask.allow_other &&
            h.form
              .class("own")
              .on("submit", AskCardMessage.SubmittedOther(), { preventDefault: true })
              .children(
                h.input
                  .class("field own-field")
                  .attr("type", "text")
                  .attr("aria-label", `Answer ${ask.bot} in your own words`)
                  .attr("placeholder", "Or answer in your own words")
                  .attr("autocomplete", "off")
                  .value(model.other)
                  .on("input", ({ value }) => AskCardMessage.UpdatedOther({ value })),
                h.button
                  .class("button button-small")
                  .attr("type", "submit")
                  .disabled(model.busy || model.other.trim() === "")
                  .children(model.busy && model.other.trim() !== "" ? "Sending…" : "Send"),
              ),
          h.button
            .class("link-button ask-drop")
            .attr("type", "button")
            .attr("aria-label", `Drop ${ask.bot}'s question`)
            .disabled(model.busy)
            .on("click", AskCardMessage.ClickedDrop())
            .children("Drop"),
        ),
      )
  },
})
