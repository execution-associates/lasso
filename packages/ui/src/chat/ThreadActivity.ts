import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { monoKinds, toolIcon } from "../agent/Chat.ts"
import { ChatEvent } from "../domain/transcript.ts"
import { toolLabel, type Turn, workLine } from "../domain/turns.ts"
import { Icon } from "../icons.ts"
import { Button } from "../ui/Button.ts"
import { Orb } from "../ui/Orb.ts"

// A bot's live activity at the foot of a thread: the agent Chat's working
// line (pulsing dots, "Working 3m 33s · ran 2 commands"), the step it is on,
// and the turn's tool rows under it on demand. What it shows comes from
// domain/botActivity.ts; this only draws it and asks for an interrupt.

export const ThreadActivityProps = Schema.Struct({
  bot: Schema.String,
  state: Schema.Literals(["working", "stalled", "blocked", "elsewhere"]),
  /** When the turn started, and when the session last wrote anything. */
  since: Schema.Number,
  quietSince: Schema.Number,
  now: Schema.Number,
  /** The turn's work so far: tool calls, subagents, narration. */
  work: Schema.Array(ChatEvent),
  /** herdr-core's word on what it is at, when it says. */
  status: Schema.NullOr(Schema.String),
  /** A dialog's text, while one waits on the person. */
  waiting: Schema.NullOr(Schema.String),
  /** What a turn known not to be this thread's is busy with; null draws the working row. */
  busyWith: Schema.NullOr(Schema.String),
  /** Where its session is answered, and where its terminal is. */
  sessionHref: Schema.String,
  terminalHref: Schema.String,
})
export type ThreadActivityProps = typeof ThreadActivityProps.Type

export const ThreadActivityMessage = UiSchema.TaggedEnum({
  ToggledOpen: {},
  ClickedInterrupt: {},
  ClickedKeepGoing: {},
  ClickedConfirmInterrupt: {},
})

export const ThreadActivityEvents = UiSchema.TaggedEnum({
  /** Interrupt confirmed: Esc to the bot's terminal. */
  Interrupted: {},
})

const ThreadActivityModel = Schema.Struct({
  open: Schema.Boolean,
  confirming: Schema.Boolean,
})

/** Work under way is the orb; held (waiting, stalled, busy elsewhere) is three still dots. */
const Dots = <M>(h: Html.H<M>, still = false) =>
  still
    ? h.span
        .class("typing-dots inline-flex flex-none gap-1")
        .attr("aria-hidden", "true")
        .children([0, 1, 2].map((at) => h.span.key(String(at)).class("size-1 bg-warn")))
    : Orb(h)

/** A tool call as the agent Chat's row draws it: its glyph, the verb by state, its target, quieter context. */
const ToolRow = <M>(h: Html.H<M>, event: ChatEvent, key: string) => {
  if (event.kind === "task")
    return h.li
      .key(key)
      .class("chat-subagent flex min-w-0 items-center gap-2 text-13")
      .children(
        Icon(h, "tool-subagent").class("size-3 flex-none text-accent"),
        h.span.class("chat-verb flex-none text-strong").children(event.name ?? "Subagent"),
        h.span.class("chat-target min-w-0 truncate-1 text-ink").children(event.text ?? ""),
      )
  if (event.kind === "text")
    return h.li
      .key(key)
      .class("chat-narration min-w-0 truncate-1 text-13 text-muted")
      .children((event.text ?? "").split("\n")[0] ?? "")
  const label = toolLabel(event)
  return h.li
    .key(key)
    .class("chat-tool flex min-w-0 items-center gap-2 text-13")
    .attr("data-tool", label.kind)
    .children(
      Icon(h, toolIcon[label.kind]).class(
        "size-3 flex-none",
        label.failed ? "text-bad" : label.running ? "text-working" : "text-muted",
      ),
      h.span
        .class(
          "chat-verb flex-none",
          label.failed ? "text-bad" : label.running ? "text-strong" : "text-muted",
        )
        .children(label.verb),
      h.span
        .class(
          "chat-target min-w-0 truncate-1 text-ink",
          monoKinds.has(label.kind) && "font-mono text-12",
        )
        .attr("title", label.kind === "command" ? label.detail : (event.target ?? ""))
        .children(label.target),
      label.context !== ""
        ? h.span
            .class("chat-context min-w-0 shrink truncate-1 text-12 text-faint")
            .children(label.context)
        : false,
    )
}

/** Whole minutes, as the stall line says them: "4m", "1h 2m". */
const minutes = (ms: number): string => {
  const m = Math.max(1, Math.floor(ms / 60000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}

const rowClass = "thread-activity msg flex max-w-prose min-w-0 flex-col gap-1 text-13"

/**
 * The bot's activity on this thread: working (live, expandable to its tool
 * rows), quiet too long (a warning, the terminal, an interrupt), waiting on
 * a dialog (its text and the way to answer), or busy with another thread or
 * job it names. Never "something else": an origin nobody knows is working.
 */
export const ThreadActivity = Html.component({
  name: "ThreadActivity",
  props: ThreadActivityProps,
  model: ThreadActivityModel,
  message: ThreadActivityMessage,
  events: ThreadActivityEvents,
  restore: false,
}).make({
  init: ($) => $.set({ open: false, confirming: false }),
  update: {
    ToggledOpen: ($) => $.evolve({ open: (open) => !open }),
    ClickedInterrupt: ($) => $.evolve({ confirming: true }),
    ClickedKeepGoing: ($) => $.evolve({ confirming: false }),
    ClickedConfirmInterrupt: ($) =>
      $.evolve({ confirming: false }).emit(ThreadActivityEvents.Interrupted()),
  },
  view: (h, model) => {
    const props = h.props
    const { bot } = props
    if (props.state === "elsewhere" && props.busyWith !== null)
      return h.p
        .class("thread-activity thread-elsewhere flex items-center gap-2 text-12 text-muted")
        .attr("role", "status")
        .children(Dots(h, true), `${bot} is busy with ${props.busyWith}`)
    if (props.state === "blocked")
      return h.div
        .class(rowClass, "thread-waiting border-l-2 border-warn pl-3")
        .attr("role", "status")
        .children(
          h.p
            .class("flex items-center gap-2 font-medium text-strong")
            .children(Dots(h, true), "Waiting for you"),
          h.p.class("text-ink whitespace-pre-wrap wrap-anywhere").children(props.waiting ?? ""),
          h.a
            .class(
              "self-start text-12 text-accent underline decoration-faint underline-offset-4 hover:decoration-current",
            )
            .attr("href", props.sessionHref)
            .children(`Answer in ${bot}'s session`),
        )
    const turn: Turn = {
      index: 0,
      prompt: { kind: "user", at: props.since },
      lead: [],
      work: props.work.map((event, index) => ({ event, index })),
      answer: [],
      after: [],
    }
    const tools = props.work.filter((event) => event.kind !== "text")
    const latest = tools.at(-1)
    const stalled = props.state === "stalled"
    return h.div
      .class(rowClass, "thread-working", stalled && "thread-stalled")
      .attr("aria-live", "polite")
      .children(
        h.button
          .class(
            "chat-work-head flex min-h-child w-full cursor-pointer items-center gap-2 text-left text-13 text-ink hover:text-strong",
          )
          .attr("type", "button")
          .attr("aria-expanded", model.open ? "true" : "false")
          .on("click", ThreadActivityMessage.ToggledOpen())
          .children(
            Dots(h, stalled),
            h.span
              .class("chat-work-line min-w-0 truncate-1")
              .children(workLine(turn, true, props.now)),
            props.work.length > 0 &&
              h.span
                .class(
                  "caret grid size-3 flex-none place-items-center text-muted transition-transform",
                  model.open && "caret-open rotate-90",
                )
                .attr("aria-hidden", "true")
                .children(Icon(h, "chevron").class("size-3")),
          ),
        // What herdr-core says it is at, then the step it is on, as the agent Chat's tail keeps it.
        props.status !== null &&
          h.p.class("thread-status ml-1 truncate-1 pl-3 text-ink").children(props.status),
        !model.open &&
          latest &&
          h.ul
            .class("thread-latest ml-1 border-l border-line pl-3")
            .children(ToolRow(h, latest, "latest")),
        model.open &&
          h.ul
            .class(
              "thread-steps chat-work-body ml-1 flex min-w-0 flex-col gap-1 border-l border-line pl-3",
            )
            .attr("aria-label", "This turn's steps")
            .children(props.work.map((event, index) => ToolRow(h, event, String(index)))),
        stalled &&
          h.div
            .class("thread-stall flex flex-wrap items-center gap-3 text-12")
            .attr("role", "alert")
            .children(
              h.span
                .class("text-warn")
                .children(
                  `No activity for ${minutes(props.now - props.quietSince)} — may be stuck`,
                ),
              h.a
                .class("text-muted underline decoration-faint underline-offset-4 hover:text-accent")
                .attr("href", props.terminalHref)
                .children("Open terminal"),
              model.confirming
                ? h.span
                    .class("inline-confirm flex items-center gap-2")
                    .children(
                      h.span.class("text-ink").children(`Interrupt ${bot}'s turn?`),
                      Button(h, { kind: "danger", label: "Interrupt" }).on(
                        "click",
                        ThreadActivityMessage.ClickedConfirmInterrupt(),
                      ),
                      Button(h, { kind: "quiet", label: "Keep going" }).on(
                        "click",
                        ThreadActivityMessage.ClickedKeepGoing(),
                      ),
                    )
                : Button(h, { kind: "link", label: "Interrupt…" }).on(
                    "click",
                    ThreadActivityMessage.ClickedInterrupt(),
                  ),
            ),
      )
  },
})
