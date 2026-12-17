// The New task box: one line, and under it what the server will make of it,
// worked out here as it is typed (where, the day, the star, the bot, what it
// comes after). It starts on the area or project being looked at. Enter adds
// the task and keeps the box open for the next; Escape closes it.
import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { PlanSnapshot } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { Modal } from "../ui/Modal.ts"
import { addTask } from "./client.ts"
import { afterOf, botOf, parseCapture, placeOf } from "./capture.ts"
import { dayLabel } from "./days.ts"

export const CaptureMessage = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  Submitted: {},
  Added: { said: Schema.String },
  Failed: { reason: Schema.String },
  Closed: {},
})
export type CaptureMessage = typeof CaptureMessage.Type

export const CaptureEvents = UiSchema.TaggedEnum({
  Closed: {},
  /** A task was added: the Plan has a new revision to load. */
  Added: { said: Schema.String },
})

const Context = Schema.Struct({
  areaId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
})

const Add = Command.make(
  "plan/AddTask",
  { args: { text: Schema.String, context: Context } },
  ({ text, context }) =>
    Effect.promise(async () => {
      const where = /(?:^|\s)#\S/.test(text)
      const got = await addTask({
        text,
        ...(where ? {} : { areaId: context.areaId, projectId: context.projectId }),
      })
      return got.ok
        ? CaptureMessage.Added({ said: got.value.said })
        : CaptureMessage.Failed({ reason: got.reason })
    }),
)

const CaptureModel = Schema.Struct({
  text: Schema.String,
  pending: Schema.Boolean,
  /** The server's last word: what it added, or why it could not. */
  said: Schema.NullOr(Schema.String),
  error: Schema.Boolean,
})

export const Capture = Html.component({
  name: "Capture",
  props: Schema.Struct({
    plan: Schema.NullOr(PlanSnapshot),
    context: Context,
    text: Schema.String,
  }),
  model: CaptureModel,
  message: CaptureMessage,
  events: CaptureEvents,
  restore: false,
}).make({
  init: ($) => $.set({ text: $.props.text, pending: false, said: null, error: false }),
  update: {
    Typed: ($, { text }) => $.evolve({ text }),
    Submitted: ($) => {
      const text = $.model.text.trim()
      if (text === "" || $.model.pending) return $.model
      return $.evolve({ pending: true }).run(Add.make({ text, context: $.props.context }))
    },
    Added: ($, { said }) =>
      $.evolve({ text: "", pending: false, said: said || "Added.", error: false }).emit(
        CaptureEvents.Added({ said }),
      ),
    Failed: ($, { reason }) => $.evolve({ pending: false, said: reason, error: true }),
    Closed: ($) => $.emit(CaptureEvents.Closed()),
  },
  view: (h, model) => {
    const props = h.props
    return Modal(h, {
      key: "capture",
      open: true,
      onClose: CaptureMessage.Closed(),
      place: "top",
      initialFocus: false,
      popupClass: "plan-capture",
      content: (dialog) =>
        h.form
          .class("flex flex-col")
          .on("submit", CaptureMessage.Submitted(), { preventDefault: true })
          .children(
            dialog.title(h.h2.class("sr-only")).children("New task"),
            h.div.class("flex items-center gap-3 border-b border-line px-4").children(
              h.input
                .class(
                  "plan-capture-input h-bar min-w-0 flex-1 bg-transparent text-14 text-strong placeholder:text-muted focus:outline-none",
                )
                .attr("type", "text")
                .attr("aria-label", "New task")
                .attr("placeholder", "A task… #where fri ! @bot after …")
                .attr("autofocus", "")
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .attr("aria-busy", model.pending ? "true" : undefined)
                .value(model.text)
                .on("input", ({ value }) => CaptureMessage.Typed({ text: value })),
              h.span.class("flex-none font-mono text-11 text-muted").children("⌘E"),
            ),
            props.plan !== null && Chips(h, props.plan, props.context, model.text),
            h.div
              .class("flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-12 text-muted")
              .children(
                model.said !== null &&
                  h.span
                    .class(
                      "plan-capture-said min-w-0 flex-1 truncate-1",
                      model.error ? "text-bad" : "text-ink",
                    )
                    .attr("role", model.error ? "alert" : "status")
                    .children(model.said),
                h.span.class("ml-auto flex-none").children("↵ add, and stay for the next"),
                h.span.class("flex-none").children("Esc close"),
              ),
          ),
    })
  },
})

type H = Html.H<CaptureMessage>

/** What the line will make: where, the day, the star, who carries it, what it comes after. */
const Chips = (
  h: H,
  plan: PlanSnapshot,
  context: { readonly areaId: string | null; readonly projectId: string | null },
  text: string,
) => {
  const captured = parseCapture(text, plan.today)
  const place = placeOf(plan, captured.where, context)
  const bot = botOf(captured, place)
  const after = afterOf(plan, captured.after)
  const where = place.ambiguous
    ? `#${captured.where ?? ""}: which one?`
    : place.unknown
      ? `#${captured.where ?? ""}: no such place`
      : place.project
        ? `${place.area?.name ?? ""} › ${place.project.client ? `${place.project.client} · ` : ""}${place.project.name}`
        : (place.area?.name ?? "No area")
  const who = captured.me
    ? bot.bot
      ? `you · ${bot.bot} gets it ready`
      : "you"
    : bot.bot === null
      ? "to route: no bot covers it"
      : bot.how === "named"
        ? bot.bot
        : `${bot.bot}, its lead`
  const chip = (hook: string, value: string, hint: string, tone = "text-ink") =>
    h.span
      .key(hook)
      .class(`plan-chip-${hook}`, "flex min-w-0 flex-col gap-1")
      .children(
        h.span.class("truncate-1 text-13", tone).children(value),
        h.span.class("truncate-1 text-11 text-muted").children(hint),
      )
  return h.div
    .class("plan-chips flex flex-wrap items-start gap-x-8 gap-y-2 border-b border-line px-4 py-3")
    .attr("aria-live", "polite")
    .children(
      chip("where", where, "#where", place.ambiguous || place.unknown ? "text-warn" : "text-ink"),
      chip("day", captured.due ? dayLabel(captured.due, plan.today) : "no day", "a day"),
      chip(
        "star",
        captured.starred ? "★" : "☆",
        "!",
        captured.starred ? "text-accent" : "text-muted",
      ),
      chip(
        "bot",
        who,
        "@bot for another · @me if only you can",
        bot.bot === null ? "text-warn" : "text-ink",
      ),
      captured.after !== undefined &&
        chip(
          "after",
          after ? `after ${after.title}` : `after "${captured.after}": no one task`,
          "after …",
          after ? "text-ink" : "text-warn",
        ),
    )
}
