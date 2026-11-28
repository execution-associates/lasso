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
import { AppRoute, botFaceRoute, botThreadRoute } from "../routes.ts"
import { parleyEvents } from "./stream.ts"
import { ThreadPane } from "./ThreadPane.ts"

export const ThreadsFaceMessage = UiSchema.TaggedEnum({
  SucceededListThreads: { threads: Schema.Array(Thread) },
  FailedListThreads: { reason: Schema.String },
  ClickedNew: {},
  UpdatedNewTitle: { value: Schema.String },
  SubmittedNew: {},
  ClickedCancelNew: {},
  SucceededCreateThread: { thread: Thread },
  FailedCreateThread: { reason: Schema.String },
  ClickedRename: { id: Schema.String },
  UpdatedRename: { value: Schema.String },
  SubmittedRename: {},
  ClickedCancelRename: {},
  SucceededRenameThread: { thread: Thread },
  FailedRenameThread: { reason: Schema.String },
  ClickedArchive: { id: Schema.String },
  ClickedKeep: {},
  ClickedConfirmArchive: { id: Schema.String },
  SucceededArchiveThread: { thread: Thread },
  FailedArchiveThread: { reason: Schema.String },
  ChangedThread: { thread: Thread },
  ArrivedMessage: { thread: Schema.String, at: Schema.Number },
  OpenedStream: {},
  SettledAskPane: { ask: Ask },
})

export const ThreadsFaceEvents = UiSchema.TaggedEnum({
  /** Parley's word on an ask the person acted on from inside a thread. */
  SettledAsk: { ask: Ask },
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

export const CreateThread = Command.make(
  "threads/CreateThread",
  { args: { bot: Schema.String, title: Schema.String } },
  ({ bot, title }) =>
    Effect.promise(async () => {
      const answer = await request(
        "POST",
        "/api/parley/threads",
        title === "" ? { bot } : { bot, title },
      )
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
  /** The thread the URL names, or null for the bot's page itself. */
  thread: Schema.NullOr(Schema.String),
  /** The asks parley holds for the person, every bot's. */
  asks: Schema.Array(Ask),
})

const ThreadsFaceModel = Schema.Struct({
  /** Null until parley has listed them. */
  threads: Schema.NullOr(Schema.Array(Thread)),
  /** When each thread last had a message, as far as this page has seen. */
  activity: Schema.Record(Schema.String, Schema.Number),
  error: Schema.NullOr(Schema.String),
  /** The title of a thread being made, or null when none is. */
  creating: Schema.NullOr(Schema.String),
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

/**
 * A bot's threads: the list, the main one first, and beside it the open
 * one. At phone width the list and the thread are two screens, and the URL
 * says which.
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
      creating: null,
      renaming: null,
      archiving: null,
      busy: false,
    }).run(ListThreads.make()),
  update: {
    SucceededListThreads: ($, { threads }) => $.evolve({ threads, error: null }),
    FailedListThreads: ($, { reason }) => $.evolve({ error: reason }),
    ClickedNew: ($) => $.evolve({ creating: "", renaming: null, archiving: null, error: null }),
    UpdatedNewTitle: ($, { value }) => $.evolve({ creating: value }),
    SubmittedNew: ($) =>
      $.model.busy || $.model.creating === null
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            CreateThread.make({ bot: $.props.bot, title: $.model.creating.trim() }),
          ),
    ClickedCancelNew: ($) => $.evolve({ creating: null }),
    SucceededCreateThread: ($, { thread }) =>
      $.evolve({
        busy: false,
        creating: null,
        threads: (threads) => upsert(threads, thread),
      }).run(go(botThreadRoute($.props.bot, thread.id))),
    FailedCreateThread: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedRename: ($, { id }) => {
      const thread = $.model.threads?.find((one) => one.id === id)
      return thread
        ? $.evolve({
            renaming: { id, title: thread.title },
            creating: null,
            archiving: null,
            error: null,
          })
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
    ClickedArchive: ($, { id }) => $.evolve({ archiving: id, renaming: null, creating: null }),
    ClickedKeep: ($) => $.evolve({ archiving: null }),
    ClickedConfirmArchive: ($, { id }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, archiving: null, error: null }).run(ArchiveThread.make({ id })),
    // An archived thread leaves the list; if it was the open one, so does the person.
    SucceededArchiveThread: ($, { thread }) => {
      const next = $.evolve({ busy: false, threads: (threads) => upsert(threads, thread) })
      return $.props.thread === thread.id
        ? next.run(go(botFaceRoute($.props.bot, "threads")))
        : next
    },
    FailedArchiveThread: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ChangedThread: ($, { thread }) => $.evolve({ threads: (threads) => upsert(threads, thread) }),
    ArrivedMessage: ($, { thread, at }) =>
      $.evolve({ activity: (activity) => ({ ...activity, [thread]: at }) }),
    OpenedStream: ($) => $.run(ListThreads.make()),
    SettledAskPane: ($, { ask }) => $.emit(ThreadsFaceEvents.SettledAsk({ ask })),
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
    const { bot, asks } = h.props
    const threads = model.threads === null ? [] : threadsOf(model.threads, bot, model.activity)
    // With no thread in the URL the main one is open, beside the list.
    const open =
      threads.find((one) => one.id === h.props.thread) ??
      (h.props.thread === null ? threads[0] : undefined)
    const waitingIn = (thread: Thread) =>
      asks.filter((ask) => ask.state === "open" && ask.thread_id === thread.id).length
    const row = (thread: Thread) => {
      const count = waitingIn(thread)
      if (model.renaming?.id === thread.id) {
        return h.li
          .key(thread.id)
          .class("threads-row")
          .children(
            h.form
              .class("threads-edit")
              .on("submit", ThreadsFaceMessage.SubmittedRename(), { preventDefault: true })
              .children(
                h.input
                  .class("field-input")
                  .attr("aria-label", `New title for ${titleOfThread(thread)}`)
                  .attr("maxlength", "120")
                  .value(model.renaming.title)
                  .on("input", ({ value }) => ThreadsFaceMessage.UpdatedRename({ value })),
                h.button.class("action action-primary").attr("type", "submit").children("Save"),
                h.button
                  .class("action")
                  .attr("type", "button")
                  .on("click", ThreadsFaceMessage.ClickedCancelRename())
                  .children("Cancel"),
              ),
          )
      }
      if (model.archiving === thread.id) {
        return h.li
          .key(thread.id)
          .class("threads-row threads-row-asking")
          .children(
            h.span.class("threads-confirm").children(`Archive ${titleOfThread(thread)}?`),
            h.button
              .class("action action-danger")
              .on("click", ThreadsFaceMessage.ClickedConfirmArchive({ id: thread.id }))
              .children("Archive"),
            h.button.class("action").on("click", ThreadsFaceMessage.ClickedKeep()).children("Keep"),
          )
      }
      return h.li
        .key(thread.id)
        .class(thread.id === open?.id ? "threads-row threads-row-open" : "threads-row")
        .attr("data-attention", count > 0 ? "needs-you" : "quiet")
        .children(
          h.a
            .class("threads-link")
            .attr("href", AppRoute.print(botThreadRoute(bot, thread.id)))
            .attr("aria-current", thread.id === open?.id ? "page" : undefined)
            .children(
              h.span.class("dot"),
              h.span.class("threads-name").children(titleOfThread(thread)),
              count > 0 && h.span.class("threads-count").children(`${count} waiting`),
            ),
          thread.kind !== "main" && [
            h.button
              .class("row-close row-park")
              .attr("aria-label", `Rename ${titleOfThread(thread)}`)
              .on("click", ThreadsFaceMessage.ClickedRename({ id: thread.id }))
              .children("Rename"),
            h.button
              .class("row-close")
              .attr("aria-label", `Archive ${titleOfThread(thread)}`)
              .on("click", ThreadsFaceMessage.ClickedArchive({ id: thread.id }))
              .children("Archive…"),
          ],
        )
    }
    return h.div
      .class(h.props.thread === null ? "threads threads-at-list" : "threads threads-at-thread")
      .children(
        h.aside
          .class("threads-list")
          .attr("aria-label", "Threads")
          .children(
            h.div
              .class("threads-head")
              .children(
                h.h3.class("page-title").children("Threads"),
                model.creating === null &&
                  h.button
                    .class("now-subaction")
                    .on("click", ThreadsFaceMessage.ClickedNew())
                    .children("New thread"),
              ),
            model.creating !== null &&
              h.form
                .class("threads-edit")
                .on("submit", ThreadsFaceMessage.SubmittedNew(), { preventDefault: true })
                .children(
                  h.input
                    .class("field-input")
                    .attr("aria-label", "Title of the new thread")
                    .attr("placeholder", "Title (optional)")
                    .attr("maxlength", "120")
                    .value(model.creating)
                    .on("input", ({ value }) => ThreadsFaceMessage.UpdatedNewTitle({ value })),
                  h.button
                    .class("action action-primary")
                    .attr("type", "submit")
                    .children(model.busy ? "Opening…" : "Open"),
                  h.button
                    .class("action")
                    .attr("type", "button")
                    .on("click", ThreadsFaceMessage.ClickedCancelNew())
                    .children("Cancel"),
                ),
            model.error !== null &&
              h.p.class("thread-error").attr("role", "alert").children(model.error),
            model.threads === null
              ? h.p.class("thread-note").children("Reading the threads…")
              : threads.length === 0
                ? h.p
                    .class("thread-note")
                    .children(`No thread with ${bot} yet. Its main thread opens with its inbox.`)
                : h.ul.class("threads-rows").children(threads.map(row)),
          ),
        open
          ? ThreadPane(h, {
              key: open.id,
              props: {
                thread: open.id,
                bot,
                title: titleOfThread(open),
                back: AppRoute.print(botFaceRoute(bot, "threads")),
                asks: asks.filter((ask) => ask.thread_id === open.id),
              },
              onEmit: { SettledAsk: ({ ask }) => ThreadsFaceMessage.SettledAskPane({ ask }) },
            })
          : h.section
              .class("thread thread-none")
              .children(
                model.threads !== null &&
                  h.props.thread !== null &&
                  h.p
                    .class("thread-note")
                    .children(
                      "That thread is not here: archived, or another bot's. ",
                      h.a
                        .attr("href", AppRoute.print(botFaceRoute(bot, "threads")))
                        .children("All threads"),
                    ),
              ),
      )
  },
})
