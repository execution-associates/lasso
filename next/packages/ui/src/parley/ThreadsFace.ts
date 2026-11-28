import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import {
  Ask,
  Thread,
  ThreadAnswer,
  ThreadsAnswer,
  threadsOf,
  titleOfThread,
} from "../domain/parley.ts"
import { ago } from "../domain/time.ts"
import { AppRoute, botRoute, href, threadRoute } from "../routes.ts"
import { parleyEvents } from "./stream.ts"
import { ThreadPane } from "./ThreadPane.ts"

export const ThreadsFaceMessage = UiSchema.TaggedEnum({
  SucceededListThreads: { threads: Schema.Array(Thread) },
  FailedListThreads: { reason: Schema.String },
  ClickedNew: {},
  SucceededCreateThread: { thread: Thread },
  FailedCreateThread: { reason: Schema.String },
  ClickedRename: {},
  UpdatedRename: { value: Schema.String },
  SubmittedRename: {},
  ClickedCancelRename: {},
  SucceededRenameThread: { thread: Thread },
  FailedRenameThread: { reason: Schema.String },
  ClickedArchive: {},
  ClickedKeep: {},
  ClickedConfirmArchive: { id: Schema.String },
  SucceededArchiveThread: { thread: Thread },
  FailedArchiveThread: { reason: Schema.String },
  ChangedThread: { thread: Thread },
  ArrivedMessage: { thread: Schema.String, at: Schema.Number, text: Schema.String },
  OpenedStream: {},
  SettledAskPane: { ask: Ask },
  ClickedToggleThreads: {},
})

export const ThreadsFaceEvents = UiSchema.TaggedEnum({
  /** Parley's word on an ask the person acted on from inside a thread. */
  SettledAsk: { ask: Ask },
  /** The drawer's Close, its scrim, or a thread picked in it: the shell toggles it. */
  ToggledThreads: {},
})

const decodeThreads = Schema.decodeUnknownSync(ThreadsAnswer)
const decodeThread = Schema.decodeUnknownSync(ThreadAnswer)

/** Reads the person's threads; the face keeps the ones with its bot. */
export const ListThreads = Command.make("threads/ListThreads", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/parley/threads")
    if (!answer.ok) return ThreadsFaceMessage.FailedListThreads({ reason: answer.reason })
    try {
      return ThreadsFaceMessage.SucceededListThreads(decodeThreads(answer.body))
    } catch {
      return ThreadsFaceMessage.FailedListThreads({ reason: "parley's answer made no sense" })
    }
  }),
)

/** Opens a new thread with the bot; parley names it from what is said first. */
export const CreateThread = Command.make(
  "threads/CreateThread",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/parley/threads", { bot })
      if (!answer.ok) return ThreadsFaceMessage.FailedCreateThread({ reason: answer.reason })
      try {
        return ThreadsFaceMessage.SucceededCreateThread(decodeThread(answer.body))
      } catch {
        return ThreadsFaceMessage.FailedCreateThread({ reason: "parley's answer made no sense" })
      }
    }),
)

const patch = async (id: string, body: unknown) => {
  const answer = await request("PATCH", `/api/parley/threads/${encodeURIComponent(id)}`, body)
  if (!answer.ok) return answer
  try {
    return { ok: true as const, thread: decodeThread(answer.body).thread }
  } catch {
    return { ok: false as const, reason: "parley's answer made no sense" }
  }
}

export const RenameThread = Command.make(
  "threads/RenameThread",
  { args: { id: Schema.String, title: Schema.String } },
  ({ id, title }) =>
    Effect.promise(async () => {
      const changed = await patch(id, { title })
      return changed.ok
        ? ThreadsFaceMessage.SucceededRenameThread({ thread: changed.thread })
        : ThreadsFaceMessage.FailedRenameThread({ reason: changed.reason })
    }),
)

export const ArchiveThread = Command.make(
  "threads/ArchiveThread",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const changed = await patch(id, { archived: true })
      return changed.ok
        ? ThreadsFaceMessage.SucceededArchiveThread({ thread: changed.thread })
        : ThreadsFaceMessage.FailedArchiveThread({ reason: changed.reason })
    }),
)

const ThreadsFaceProps = Schema.Struct({
  bot: Schema.String,
  /** The thread the URL names, or null for the bot's chat itself. */
  thread: Schema.NullOr(Schema.String),
  /** The asks parley holds for the person, every bot's. */
  asks: Schema.Array(Ask),
  /** Whether the drawer is open where the threads do not fit beside the chat. */
  threadsOpen: Schema.Boolean,
  running: Schema.Boolean,
  now: Schema.Number,
})

const ThreadsFaceModel = Schema.Struct({
  /** Null until parley has listed them. */
  threads: Schema.NullOr(Schema.Array(Thread)),
  /** Each thread's newest message this page has seen: when, and its words. */
  activity: Schema.Record(Schema.String, Schema.Struct({ at: Schema.Number, text: Schema.String })),
  error: Schema.NullOr(Schema.String),
  /** The open thread's title being changed, or null. */
  renaming: Schema.NullOr(Schema.Struct({ id: Schema.String, title: Schema.String })),
  /** The thread whose archiving waits for a second press. */
  archiving: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
})

const upsert = (threads: ReadonlyArray<Thread> | null, thread: Thread): ReadonlyArray<Thread> =>
  threads === null
    ? [thread]
    : threads.some((one) => one.id === thread.id)
      ? threads.map((one) => (one.id === thread.id ? thread : one))
      : [...threads, thread]

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

/** A message's words on one line, with Markdown's marks taken out. */
const plain = (text: string) =>
  text
    .replace(/\*\*|`|\*/g, "")
    .replace(/^\s*[-\d.]+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()

/**
 * The thread a chat opens on: the one the URL names, else one with an open
 * ask, else the first: the main thread, then the one last written in.
 */
export const openThreadOf = (
  threads: ReadonlyArray<Thread>,
  asks: ReadonlyArray<Ask>,
  named: string | null,
): Thread | undefined => {
  if (named !== null) return threads.find((one) => one.id === named)
  const asked = asks.find((ask) => ask.state === "open")
  return threads.find((one) => one.id === asked?.thread_id) ?? threads[0]
}

/**
 * A bot's chat: the open thread fills the area, and its threads sit beside
 * it where the main area is wide, in a drawer where it is not.
 */
export const ThreadsFace = Html.component({
  name: "ThreadsFace",
  props: ThreadsFaceProps,
  model: ThreadsFaceModel,
  message: ThreadsFaceMessage,
  events: ThreadsFaceEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      threads: null,
      activity: {},
      error: null,
      renaming: null,
      archiving: null,
      busy: false,
    }).run(ListThreads.make()),
  update: {
    SucceededListThreads: ($, { threads }) => $.evolve({ threads, error: null }),
    FailedListThreads: ($, { reason }) => $.evolve({ error: reason }),
    ClickedNew: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null, renaming: null, archiving: null }).run(
            CreateThread.make({ bot: $.props.bot }),
          ),
    SucceededCreateThread: ($, { thread }) => {
      const made = $.evolve({ busy: false, threads: (threads) => upsert(threads, thread) }).run(
        go(threadRoute($.props.bot, thread.id)),
      )
      return $.props.threadsOpen ? made.emit(ThreadsFaceEvents.ToggledThreads()) : made
    },
    FailedCreateThread: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedRename: ($) => {
      const open = openThreadOf(
        threadsOf($.model.threads ?? [], $.props.bot, {}),
        $.props.asks.filter((ask) => ask.bot === $.props.bot),
        $.props.thread,
      )
      return open
        ? $.evolve({ renaming: { id: open.id, title: open.title }, archiving: null, error: null })
        : $.model
    },
    UpdatedRename: ($, { value }) =>
      $.evolve({
        renaming: (renaming) => (renaming === null ? null : { ...renaming, title: value }),
      }),
    SubmittedRename: ($) =>
      $.model.busy || $.model.renaming === null
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            RenameThread.make({ id: $.model.renaming.id, title: $.model.renaming.title.trim() }),
          ),
    ClickedCancelRename: ($) => $.evolve({ renaming: null }),
    SucceededRenameThread: ($, { thread }) =>
      $.evolve({ busy: false, renaming: null, threads: (threads) => upsert(threads, thread) }),
    FailedRenameThread: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedArchive: ($) => {
      const open = openThreadOf(
        threadsOf($.model.threads ?? [], $.props.bot, {}),
        $.props.asks.filter((ask) => ask.bot === $.props.bot),
        $.props.thread,
      )
      return open ? $.evolve({ archiving: open.id, renaming: null }) : $.model
    },
    ClickedKeep: ($) => $.evolve({ archiving: null }),
    ClickedConfirmArchive: ($, { id }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, archiving: null, error: null }).run(ArchiveThread.make({ id })),
    // An archived thread leaves the list, and the chat goes back to the bot's first thread.
    SucceededArchiveThread: ($, { thread }) =>
      $.evolve({ busy: false, threads: (threads) => upsert(threads, thread) }).run(
        go(botRoute($.props.bot)),
      ),
    FailedArchiveThread: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ChangedThread: ($, { thread }) => $.evolve({ threads: (threads) => upsert(threads, thread) }),
    ArrivedMessage: ($, { thread, at, text }) =>
      $.evolve({ activity: (activity) => ({ ...activity, [thread]: { at, text } }) }),
    OpenedStream: ($) => $.run(ListThreads.make()),
    SettledAskPane: ($, { ask }) => $.emit(ThreadsFaceEvents.SettledAsk({ ask })),
    ClickedToggleThreads: ($) => $.emit(ThreadsFaceEvents.ToggledThreads()),
  },
  subscriptions: () => [
    Subscription.make("parley", "live", () =>
      parleyEvents.pipe(
        Stream.map((event) =>
          event.type === "thread"
            ? ThreadsFaceMessage.ChangedThread({ thread: event.thread })
            : event.type === "message"
              ? ThreadsFaceMessage.ArrivedMessage({
                  thread: event.message.thread_id,
                  at: Date.parse(event.message.created_at) || Date.now(),
                  text: event.message.text,
                })
              : event.type === "hello"
                ? ThreadsFaceMessage.OpenedStream()
                : null,
        ),
        Stream.filter((message) => message !== null),
      ),
    ),
  ],
  view: (h, model) => {
    const { bot, threadsOpen, running, now } = h.props
    const asks = h.props.asks.filter((ask) => ask.bot === bot)
    const at = Object.fromEntries(Object.entries(model.activity).map(([id, seen]) => [id, seen.at]))
    const threads = model.threads === null ? [] : threadsOf(model.threads, bot, at)
    const open = openThreadOf(threads, asks, h.props.thread)
    const asking = (thread: Thread) =>
      asks.find((ask) => ask.state === "open" && ask.thread_id === thread.id)

    const head = (thread: Thread) => {
      if (model.renaming?.id === thread.id) {
        return h.form
          .class("chat-head chat-head-edit")
          .on("submit", ThreadsFaceMessage.SubmittedRename(), { preventDefault: true })
          .children(
            h.input
              .class("field field-inline")
              .attr("aria-label", `New title for ${titleOfThread(thread)}`)
              .attr("maxlength", "120")
              .value(model.renaming.title)
              .on("input", ({ value }) => ThreadsFaceMessage.UpdatedRename({ value })),
            h.button
              .class("button button-small button-primary")
              .attr("type", "submit")
              .children("Save"),
            h.button
              .class("button button-small button-quiet")
              .attr("type", "button")
              .on("click", ThreadsFaceMessage.ClickedCancelRename())
              .children("Cancel"),
          )
      }
      return h.div.class("chat-head").children(
        h.h2
          .class("chat-title")
          .attr("title", titleOfThread(thread))
          .children(titleOfThread(thread)),
        thread.kind !== "main" &&
          (model.archiving === thread.id
            ? h.span.class("inline-confirm chat-head-actions").children(
                `Archive ${titleOfThread(thread)}?`,
                h.button
                  .class("button button-small button-primary")
                  .attr("type", "button")
                  .on("click", ThreadsFaceMessage.ClickedConfirmArchive({ id: thread.id }))
                  .children("Archive"),
                h.button
                  .class("button button-small button-quiet")
                  .attr("type", "button")
                  .on("click", ThreadsFaceMessage.ClickedKeep())
                  .children("Keep"),
              )
            : h.span.class("chat-head-actions").children(
                h.button
                  .class("link-button")
                  .attr("type", "button")
                  .attr("aria-label", `Rename ${titleOfThread(thread)}`)
                  .on("click", ThreadsFaceMessage.ClickedRename())
                  .children("Rename"),
                h.button
                  .class("link-button")
                  .attr("type", "button")
                  .attr("aria-label", `Archive ${titleOfThread(thread)}`)
                  .on("click", ThreadsFaceMessage.ClickedArchive())
                  .children("Archive"),
              )),
      )
    }

    return h.div.class("work chat").children(
      open !== undefined
        ? h.section
            .class("chat-main")
            .attr("aria-label", titleOfThread(open))
            .children(
              head(open),
              model.error !== null &&
                h.p.class("chat-error text-error").attr("role", "alert").children(model.error),
              ThreadPane(h, {
                key: open.id,
                props: {
                  thread: open.id,
                  bot,
                  asks: asks.filter((ask) => ask.thread_id === open.id),
                  running,
                },
                onEmit: { SettledAsk: ({ ask }) => ThreadsFaceMessage.SettledAskPane({ ask }) },
              }),
            )
        : h.div
            .class("chat-main")
            .children(
              model.error !== null &&
                h.p.class("chat-error text-error").attr("role", "alert").children(model.error),
              h.p
                .class("empty chat-empty")
                .children(
                  model.threads === null
                    ? "Reading the threads…"
                    : h.props.thread !== null
                      ? [
                          "That thread is not here: archived, or another bot's. ",
                          h.a.attr("href", href(botRoute(bot))).children("Back to the chat"),
                        ]
                      : "No threads yet. Start one from Threads.",
                ),
            ),
      h.aside
        .class("threads", threadsOpen && "threads-open")
        .attr("aria-label", `${bot}'s threads`)
        .children(
          h.div
            .class("threads-head")
            .children(
              h.h2.class("threads-title").children("Threads"),
              h.button
                .class("button button-small button-quiet")
                .attr("type", "button")
                .disabled(model.busy)
                .on("click", ThreadsFaceMessage.ClickedNew())
                .children("New thread"),
              h.button
                .class("button button-small button-quiet threads-close")
                .attr("type", "button")
                .on("click", ThreadsFaceMessage.ClickedToggleThreads())
                .children("Close"),
            ),
          h.ul.class("threads-list").children(
            threads.map((thread) => {
              const asked = asking(thread)
              const seen = model.activity[thread.id]
              const on = thread.id === open?.id
              return h.li.key(thread.id).children(
                h.a
                  .class("thread", on && "thread-on", asked !== undefined && "thread-unread")
                  .attr("href", href(threadRoute(bot, thread.id)))
                  .attr("aria-current", on ? "page" : undefined)
                  .children(
                    asked !== undefined
                      ? h.span.class("thread-dot").attr("aria-label", "asks you")
                      : h.span.class("thread-dot-none"),
                    h.span.class("thread-title").children(titleOfThread(thread)),
                    h.span
                      .class("thread-time")
                      .children(ago(now, seen?.at ?? Date.parse(thread.created_at))),
                    h.span
                      .class("thread-last")
                      .children(
                        asked !== undefined
                          ? [h.span.class("thread-asks").children("Asks you: "), asked.question]
                          : seen !== undefined
                            ? plain(seen.text)
                            : thread.kind === "main"
                              ? "The main thread"
                              : "",
                      ),
                  ),
              )
            }),
          ),
        ),
      threadsOpen &&
        h.div
          .class("threads-scrim")
          .attr("aria-hidden", "true")
          .on("click", ThreadsFaceMessage.ClickedToggleThreads()),
    )
  },
})
