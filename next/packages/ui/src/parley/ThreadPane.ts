import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { request } from "../api.ts"
import {
  Ask,
  Message,
  MessageState,
  MessagesAnswer,
  SentAnswer,
  stateOfMessage,
  timeOf,
  withMessage,
  withoutPending,
} from "../domain/parley.ts"
import { remember, remembered } from "../storage.ts"
import { AskCard } from "./AskCard.ts"
import { parleyEvents } from "./stream.ts"

/** Where this browser keeps what was typed and not sent, one per thread. */
export const draftKey = (thread: string): string => `lasso.draft.${thread}`

/** How many messages one reading of the history asks for. */
const page = 50

export const ThreadPaneMessage = UiSchema.TaggedEnum({
  SucceededLoadMessages: { messages: Schema.Array(Message), older: Schema.NullOr(Schema.String) },
  FailedLoadMessages: { reason: Schema.String },
  ReachedTop: {},
  ClickedEarlier: {},
  SucceededLoadEarlier: { messages: Schema.Array(Message), older: Schema.NullOr(Schema.String) },
  FailedLoadEarlier: { reason: Schema.String },
  UpdatedDraft: { value: Schema.String },
  PressedSend: {},
  SubmittedComposer: {},
  SucceededSendMessage: { clientId: Schema.String, message: Message },
  FailedSendMessage: { clientId: Schema.String, reason: Schema.String },
  ArrivedMessage: { message: Message },
  ChangedMessageState: { thread: Schema.String, message: Schema.String, state: MessageState },
  OpenedStream: {},
  SettledAskCard: { ask: Ask },
})

export const ThreadPaneEvents = UiSchema.TaggedEnum({
  /** Parley's word on an ask the person acted on from inside the thread. */
  SettledAsk: { ask: Ask },
})

const decodeMessages = Schema.decodeUnknownSync(MessagesAnswer)
const decodeSent = Schema.decodeUnknownSync(SentAnswer)

const historyPath = (thread: string, before: string | null) =>
  `/api/parley/threads/${encodeURIComponent(thread)}/messages?limit=${page}${
    before === null ? "" : `&before=${encodeURIComponent(before)}`
  }`

/** Reads the newest page of a thread's history. */
export const LoadMessages = Command.make(
  "threads/LoadMessages",
  { args: { thread: Schema.String } },
  ({ thread }) =>
    Effect.promise(async () => {
      const answer = await request("GET", historyPath(thread, null))
      if (!answer.ok) return ThreadPaneMessage.FailedLoadMessages({ reason: answer.reason })
      try {
        const read = decodeMessages(answer.body)
        return ThreadPaneMessage.SucceededLoadMessages({
          messages: read.messages,
          older: read.older_cursor,
        })
      } catch {
        return ThreadPaneMessage.FailedLoadMessages({ reason: "parley's answer made no sense" })
      }
    }),
)

/** Reads the page of history before the oldest message on screen. */
export const LoadEarlier = Command.make(
  "threads/LoadEarlier",
  { args: { thread: Schema.String, before: Schema.String } },
  ({ thread, before }) =>
    Effect.promise(async () => {
      const answer = await request("GET", historyPath(thread, before))
      if (!answer.ok) return ThreadPaneMessage.FailedLoadEarlier({ reason: answer.reason })
      try {
        const read = decodeMessages(answer.body)
        return ThreadPaneMessage.SucceededLoadEarlier({
          messages: read.messages,
          older: read.older_cursor,
        })
      } catch {
        return ThreadPaneMessage.FailedLoadEarlier({ reason: "parley's answer made no sense" })
      }
    }),
)

/**
 * Sends a message. `client_id` names this send, so parley takes a second
 * try of the same one as the first and never doubles the message.
 */
export const SendMessage = Command.make(
  "threads/SendMessage",
  { args: { thread: Schema.String, text: Schema.String, clientId: Schema.String } },
  ({ thread, text, clientId }) =>
    Effect.promise(async () => {
      const answer = await request(
        "POST",
        `/api/parley/threads/${encodeURIComponent(thread)}/messages`,
        { text, client_id: clientId },
      )
      if (!answer.ok) {
        return ThreadPaneMessage.FailedSendMessage({ clientId, reason: answer.reason })
      }
      try {
        return ThreadPaneMessage.SucceededSendMessage({
          clientId,
          message: decodeSent(answer.body).message,
        })
      } catch {
        return ThreadPaneMessage.FailedSendMessage({
          clientId,
          reason: "parley's answer made no sense",
        })
      }
    }),
)

export const RememberDraft = Command.make(
  "threads/RememberDraft",
  { args: { thread: Schema.String, text: Schema.String } },
  ({ thread, text }) =>
    Effect.sync(() => {
      remember(draftKey(thread), text)
      return Component.noop
    }),
)

/**
 * Says each time the top of the history comes into view, which is the
 * person scrolling up for more.
 */
export const WatchTop = Mount.makeStream("WatchTop", {}, (node: HTMLElement) =>
  Stream.callback<true>(
    Effect.fnUntraced(function* (seen) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof IntersectionObserver === "undefined") return undefined
          const observer = new IntersectionObserver(
            (entries) => {
              if (entries.some((entry) => entry.isIntersecting)) Queue.offerUnsafe(seen, true)
            },
            { root: node.closest(".thread-scroll") },
          )
          observer.observe(node)
          return observer
        }),
        (observer) => Effect.sync(() => observer?.disconnect()),
      )
    }),
  ),
)

const ThreadPaneProps = Schema.Struct({
  /** The thread's id. A pane is one thread's for its whole life. */
  thread: Schema.String,
  bot: Schema.String,
  title: Schema.String,
  /** Where the list of threads is, for the way back at phone width. */
  back: Schema.String,
  /** The asks this thread holds: open, or dropped a moment ago. */
  asks: Schema.Array(Ask),
})

const ThreadPaneModel = Schema.Struct({
  messages: Schema.Array(Message),
  /** The cursor of the page before the oldest message here; null at the thread's start. */
  older: Schema.NullOr(Schema.String),
  loaded: Schema.Boolean,
  loadingEarlier: Schema.Boolean,
  /** Sent and shown at once, not yet answered for by parley. */
  pending: Schema.Array(Schema.Struct({ clientId: Schema.String, text: Schema.String })),
  draft: Schema.String,
  error: Schema.NullOr(Schema.String),
  /** The send that last failed: sending the same words again is the same send. */
  failed: Schema.NullOr(Schema.Struct({ clientId: Schema.String, text: Schema.String })),
  /** What makes this pane's sends its own, and how many it has made. */
  seed: Schema.String,
  sends: Schema.Number,
})
type ThreadPaneModel = typeof ThreadPaneModel.Type

/** The history with an older page in front of it, no message twice. */
const withEarlier = (
  messages: ReadonlyArray<Message>,
  earlier: ReadonlyArray<Message>,
): ReadonlyArray<Message> => [
  ...earlier.filter((one) => !messages.some((held) => held.id === one.id)),
  ...messages,
]

/** The history once its newest page was read again: what was above it stays. */
const withNewest = (
  messages: ReadonlyArray<Message>,
  newest: ReadonlyArray<Message>,
): ReadonlyArray<Message> => {
  const first = newest[0]
  const cut = first === undefined ? -1 : messages.findIndex((one) => one.id === first.id)
  return cut <= 0 ? newest : [...messages.slice(0, cut), ...newest]
}

/**
 * The send the composer holds, or null when it holds nothing. The words of
 * the send that last failed keep that send's name, so trying again is a
 * retry and not a second message.
 */
const sending = (model: ThreadPaneModel): { clientId: string; text: string } | null => {
  const text = model.draft.trim()
  if (text === "") return null
  return {
    text,
    clientId:
      model.failed?.text === text ? model.failed.clientId : `${model.seed}-${model.sends + 1}`,
  }
}

/**
 * One thread: its messages oldest first, earlier ones as the person scrolls
 * up, and a composer. A message shows the moment it is sent and is put back
 * in the composer if parley refuses it.
 */
export const ThreadPane = Html.component({
  name: "ThreadPane",
  props: ThreadPaneProps,
  model: ThreadPaneModel,
  message: ThreadPaneMessage,
  events: ThreadPaneEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      messages: [],
      older: null,
      loaded: false,
      loadingEarlier: false,
      pending: [],
      draft: remembered(draftKey($.props.thread)) ?? "",
      error: null,
      failed: null,
      seed: `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      sends: 0,
    }).run(LoadMessages.make({ thread: $.props.thread })),
  update: {
    SucceededLoadMessages: ($, { messages, older }) =>
      $.evolve({
        messages: (held) => withNewest(held, messages),
        // A second reading must not forget how far up the person has read.
        older: (cursor) => ($.model.loaded ? cursor : older),
        loaded: true,
        error: null,
        pending: (pending) =>
          pending.filter((one) => !messages.some((sent) => sent.client_id === one.clientId)),
      }),
    FailedLoadMessages: ($, { reason }) => $.evolve({ loaded: true, error: reason }),
    ReachedTop: ($) =>
      $.model.older === null || $.model.loadingEarlier
        ? $.model
        : $.evolve({ loadingEarlier: true }).run(
            LoadEarlier.make({ thread: $.props.thread, before: $.model.older }),
          ),
    ClickedEarlier: ($) =>
      $.model.older === null || $.model.loadingEarlier
        ? $.model
        : $.evolve({ loadingEarlier: true }).run(
            LoadEarlier.make({ thread: $.props.thread, before: $.model.older }),
          ),
    SucceededLoadEarlier: ($, { messages, older }) =>
      $.evolve({
        messages: (held) => withEarlier(held, messages),
        older,
        loadingEarlier: false,
      }),
    FailedLoadEarlier: ($, { reason }) => $.evolve({ loadingEarlier: false, error: reason }),
    UpdatedDraft: ($, { value }) =>
      $.evolve({ draft: value }).run(RememberDraft.make({ thread: $.props.thread, text: value })),
    PressedSend: ($) => {
      const next = sending($.model)
      return next === null
        ? $.model
        : $.evolve({
            pending: (pending) => [...pending, next],
            draft: "",
            error: null,
            sends: (count) => count + 1,
          })
            .run(SendMessage.make({ thread: $.props.thread, ...next }))
            .run(RememberDraft.make({ thread: $.props.thread, text: "" }))
    },
    SubmittedComposer: ($) => {
      const next = sending($.model)
      return next === null
        ? $.model
        : $.evolve({
            pending: (pending) => [...pending, next],
            draft: "",
            error: null,
            sends: (count) => count + 1,
          })
            .run(SendMessage.make({ thread: $.props.thread, ...next }))
            .run(RememberDraft.make({ thread: $.props.thread, text: "" }))
    },
    // The stream may say so first; either way it is there once.
    SucceededSendMessage: ($, { clientId, message }) =>
      $.evolve({
        messages: (held) => withMessage(held, message),
        pending: (pending) => pending.filter((one) => one.clientId !== clientId),
        failed: null,
      }),
    // Not sent: it leaves the history and goes back where it can be sent again.
    FailedSendMessage: ($, { clientId, reason }) => {
      const lost = $.model.pending.find((one) => one.clientId === clientId)
      if (!lost) return $.model
      const draft = $.model.draft.trim() === "" ? lost.text : `${lost.text}\n${$.model.draft}`
      return $.evolve({
        pending: (pending) => pending.filter((one) => one.clientId !== clientId),
        draft,
        failed: lost,
        error: `Not sent: ${reason}`,
      }).run(RememberDraft.make({ thread: $.props.thread, text: draft }))
    },
    // Every thread's messages come down the one stream; only this thread's are its own.
    ArrivedMessage: ($, { message }) =>
      message.thread_id === $.props.thread
        ? $.evolve({
            messages: (held) => withMessage(held, message),
            pending: (pending) => withoutPending(pending, message),
          })
        : $.model,
    ChangedMessageState: ($, { thread, message, state }) =>
      thread === $.props.thread
        ? $.evolve({
            messages: (held) => held.map((one) => (one.id === message ? { ...one, state } : one)),
          })
        : $.model,
    // A stream that opened again may have missed a message.
    OpenedStream: ($) =>
      $.model.loaded ? $.run(LoadMessages.make({ thread: $.props.thread })) : $.model,
    SettledAskCard: ($, { ask }) => $.emit(ThreadPaneEvents.SettledAsk({ ask })),
  },
  subscriptions: () => [
    Subscription.make("parley", "live", () =>
      parleyEvents.pipe(
        Stream.map((event) =>
          event.type === "message"
            ? ThreadPaneMessage.ArrivedMessage({ message: event.message })
            : event.type === "message_state"
              ? ThreadPaneMessage.ChangedMessageState({
                  thread: event.thread_id,
                  message: event.message_id,
                  state: event.state,
                })
              : event.type === "hello"
                ? ThreadPaneMessage.OpenedStream()
                : null,
        ),
        Stream.filter((message) => message !== null),
      ),
    ),
  ],
  view: (h, model) => {
    const { bot, title, back, asks } = h.props
    const messages = model.messages
    return h.section
      .class("thread")
      .attr("aria-label", `${title} with ${bot}`)
      .children(
        h.header
          .class("thread-head")
          .children(
            h.a.class("thread-back").attr("href", back).children("Threads"),
            h.h3.class("thread-title").children(title),
          ),
        // Drawn from the bottom up, so the newest message is in view and an
        // older page arriving above moves nothing the person is reading.
        h.div.class("thread-scroll").children(
          h.div
            .class("thread-log")
            .attr("role", "log")
            .attr("aria-label", "Messages")
            .children(
              model.older !== null &&
                h.button
                  .class("thread-earlier")
                  .disabled(model.loadingEarlier)
                  .onMount(WatchTop().pipe(Mount.map(() => ThreadPaneMessage.ReachedTop())))
                  .on("click", ThreadPaneMessage.ClickedEarlier())
                  .children(model.loadingEarlier ? "Reading…" : "Earlier messages"),
              !model.loaded && h.p.class("thread-note").children("Reading the thread…"),
              model.loaded &&
                messages.length === 0 &&
                model.pending.length === 0 &&
                h.p.class("thread-note").children(`Nothing yet. Write to ${bot} below.`),
              messages.map((message) => {
                const state = stateOfMessage(message, messages)
                return h.div
                  .key(message.id)
                  .class(message.done ? "msg" : "msg msg-interim")
                  .attr("data-role", message.role)
                  .children(
                    h.p.class("msg-text").children(message.text),
                    (message.attachments ?? []).map((file) =>
                      h.a
                        .key(file.id)
                        .class("msg-file")
                        .attr("href", `/api/parley/attachments/${encodeURIComponent(file.id)}`)
                        .attr("download", file.name)
                        .children(file.name),
                    ),
                    h.span
                      .class(state === "failed" ? "msg-meta msg-failed" : "msg-meta")
                      .children(
                        timeOf(message.created_at),
                        state !== null && ` · ${state}`,
                        message.role === "bot" && !message.done && " · still working",
                      ),
                  )
              }),
              model.pending.map((one) =>
                h.div
                  .key(one.clientId)
                  .class("msg msg-pending")
                  .attr("data-role", "person")
                  .children(
                    h.p.class("msg-text").children(one.text),
                    h.span.class("msg-meta").children("sending…"),
                  ),
              ),
              asks.map((ask) =>
                AskCard(h, {
                  key: ask.id,
                  props: { ask, first: false, keyed: false, linked: false },
                  onEmit: {
                    Settled: ({ ask: settled }) =>
                      ThreadPaneMessage.SettledAskCard({ ask: settled }),
                  },
                }),
              ),
            ),
        ),
        model.error !== null &&
          h.p.class("thread-error").attr("role", "alert").children(model.error),
        h.form
          .class("composer")
          .on("submit", ThreadPaneMessage.SubmittedComposer(), { preventDefault: true })
          .children(
            h.textarea
              .class("field-input composer-text")
              .attr("aria-label", `Message to ${bot}`)
              .attr("placeholder", `Write to ${bot}`)
              .attr("rows", "1")
              .attr("enterkeyhint", "send")
              .value(model.draft)
              .on("input", ({ value }) => ThreadPaneMessage.UpdatedDraft({ value }))
              .on(
                "keydown",
                ({ key, shift, composing }) =>
                  key === "Enter" && !shift && !composing
                    ? ThreadPaneMessage.PressedSend()
                    : undefined,
                { preventDefault: true },
              ),
            h.button
              .class("action action-primary")
              .attr("type", "submit")
              .disabled(model.draft.trim() === "")
              .children("Send"),
          ),
      )
  },
})
