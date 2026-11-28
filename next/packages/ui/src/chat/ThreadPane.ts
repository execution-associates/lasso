import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html, Markdown, MarkdownParser } from "@effect/ui/html"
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
} from "../domain/chat.ts"
import { remember, remembered } from "../storage.ts"
import { Button } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { AskCard } from "./AskCard.ts"
import { chatEvents } from "./stream.ts"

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
  /** Chat's word on an ask the person acted on from inside the thread. */
  SettledAsk: { ask: Ask },
})

const decodeMessages = Schema.decodeUnknownSync(MessagesAnswer)
const decodeSent = Schema.decodeUnknownSync(SentAnswer)

const historyPath = (thread: string, before: string | null) =>
  `/api/chat/threads/${encodeURIComponent(thread)}/messages?limit=${page}${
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
        return ThreadPaneMessage.FailedLoadMessages({ reason: "lasso's answer made no sense" })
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
        return ThreadPaneMessage.FailedLoadEarlier({ reason: "lasso's answer made no sense" })
      }
    }),
)

/**
 * Sends a message. `client_id` names this send, so chat takes a second
 * try of the same one as the first and never doubles the message.
 */
export const SendMessage = Command.make(
  "threads/SendMessage",
  { args: { thread: Schema.String, text: Schema.String, clientId: Schema.String } },
  ({ thread, text, clientId }) =>
    Effect.promise(async () => {
      const answer = await request(
        "POST",
        `/api/chat/threads/${encodeURIComponent(thread)}/messages`,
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
          reason: "lasso's answer made no sense",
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
            { root: node.closest(".msgs-scroll") },
          )
          observer.observe(node)
          return observer
        }),
        (observer) => Effect.sync(() => observer?.disconnect()),
      )
    }),
  ),
)

const parsed = new Map<string, Markdown.Document>()

/** A bot's words as light Markdown, parsed once per text. Blocks 8px apart, lists marked, code on a fill; links open beside lasso. */
const Rich = <M>(h: Html.H<M>, text: string) => {
  let document = parsed.get(text)
  if (!document) {
    document = MarkdownParser.parseMarkdown(text)
    if (parsed.size > 500) parsed.clear()
    parsed.set(text, document)
  }
  return Markdown.view(h, document, {
    views: {
      Strong: (inner, _strong, content) =>
        inner.strong.class("font-semibold text-strong").children(content),
      Emphasis: (inner, _emphasis, content) => inner.em.class("text-strong").children(content),
      InlineCode: (inner, { value }) =>
        inner.code.class("border border-line bg-fill px-1 font-mono text-12").children(value),
      List: (inner, list, items) =>
        list.isOrdered
          ? inner.ol
              .class("flex list-decimal flex-col gap-1 pl-6 marker:text-muted")
              .children(items)
          : inner.ul.class("flex list-disc flex-col gap-1 pl-6 marker:text-muted").children(items),
      Link: (inner, link, content) =>
        inner.a
          .class(
            "underline decoration-faint underline-offset-4 hover:text-accent hover:decoration-current",
          )
          .attr("href", link.url)
          .attr("target", "_blank")
          .attr("rel", "noreferrer")
          .children(content),
    },
  }).class("prose flex flex-col items-start gap-2")
}

const ThreadPaneProps = Schema.Struct({
  /** The thread's id. A pane is one thread's for its whole life. */
  thread: Schema.String,
  bot: Schema.String,
  /** The asks this thread holds: open, or dropped a moment ago. */
  asks: Schema.Array(Ask),
  /** Whether the bot runs; a stopped bot's messages wait in chat until it starts. */
  running: Schema.Boolean,
})

const ThreadPaneModel = Schema.Struct({
  messages: Schema.Array(Message),
  /** The cursor of the page before the oldest message here; null at the thread's start. */
  older: Schema.NullOr(Schema.String),
  loaded: Schema.Boolean,
  loadingEarlier: Schema.Boolean,
  /** Sent and shown at once, not yet answered for by chat. */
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

/** Whether the bot has the newest word and has not answered it: it is writing. */
const writing = (messages: ReadonlyArray<Message>): boolean => {
  const last = messages.at(-1)
  return last !== undefined && last.role === "person" && last.state === "delivered"
}

/** A message: the person's on a fill at the right, the bot's on the plate. */
const bubble = (mine: boolean) =>
  cx(
    "msg flex max-w-prose min-w-0 flex-col gap-1",
    mine && "self-end border border-line bg-fill p-3",
  )

/** Who wrote it and when, over the words. */
const meta = (mine: boolean) =>
  cx("msg-meta flex flex-wrap items-baseline gap-2", mine && "justify-end")

const stateClass = "msg-state font-mono text-11 text-muted"

/**
 * One thread: its messages oldest first, earlier ones as the person scrolls
 * up, the thread's asks inline as cards, and a composer. A message shows the
 * moment it is sent and is put back in the composer if chat refuses it.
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
    Subscription.make("chat", "live", () =>
      chatEvents.pipe(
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
    const { bot, asks, running } = h.props
    const messages = model.messages
    // A message that carries a live ask is drawn as that ask's card, in its place.
    const carried = new Map(
      messages.flatMap((message) => {
        const ask = message.ask_id && asks.find((one) => one.id === message.ask_id)
        return ask ? [[message.id, ask] as const] : []
      }),
    )
    const placed = new Set([...carried.values()].map((ask) => ask.id))
    const askItem = (ask: (typeof asks)[number]) =>
      h.li
        .key(`ask-${ask.id}`)
        .class("msg msg-ask flex max-w-dialog flex-col")
        .attr("data-ask", ask.id)
        .children(
          AskCard(h, {
            key: ask.id,
            props: { ask, first: false, keyed: false, linked: false, here: h.props.thread },
            onEmit: {
              Settled: ({ ask: settled }) => ThreadPaneMessage.SettledAskCard({ ask: settled }),
            },
          }),
        )
    const who = (mine: boolean) =>
      h.span
        .class("msg-who text-12 font-medium", mine ? "text-muted" : "text-strong")
        .children(mine ? "You" : bot)
    return h.div.class("chat-thread flex min-h-0 min-w-0 flex-1 flex-col").children(
      // Drawn from the bottom up, so the newest message is in view and an
      // older page arriving above moves nothing the person is reading.
      h.div.class("msgs-scroll flex min-h-0 flex-1 flex-col-reverse overflow-y-auto").children(
        h.ol
          .class("msgs flex w-full flex-col gap-4 p-4")
          .attr("role", "log")
          .attr("aria-label", "Messages")
          .attr("aria-live", "polite")
          .children(
            model.older !== null &&
              h.li
                .key("earlier")
                .class("msgs-earlier self-center")
                .children(
                  Button(h, {
                    kind: "link",
                    label: model.loadingEarlier ? "Reading…" : "Earlier messages",
                  })
                    .disabled(model.loadingEarlier)
                    .onMount(WatchTop().pipe(Mount.map(() => ThreadPaneMessage.ReachedTop())))
                    .on("click", ThreadPaneMessage.ClickedEarlier()),
                ),
            !model.loaded &&
              h.li.key("reading").class("empty text-13 text-muted").children("Reading the thread…"),
            model.loaded &&
              messages.length === 0 &&
              model.pending.length === 0 &&
              h.li.key("none").class("empty text-13 text-muted").children(`Write to ${bot} below.`),
            messages.map((message) => {
              const live = carried.get(message.id)
              if (live) return askItem(live)
              const state = stateOfMessage(message, messages)
              const mine = message.role === "person"
              return h.li
                .key(message.id)
                .class(bubble(mine), `msg-${message.role}`, !message.done && "msg-interim")
                .children(
                  h.div
                    .class(meta(mine))
                    .children(
                      who(mine),
                      h.span
                        .class("msg-time font-mono text-11 text-muted")
                        .attr("title", message.created_at)
                        .children(timeOf(message.created_at)),
                      state !== null &&
                        h.span.class(stateClass, state === "failed" && "text-bad").children(state),
                      !mine && !message.done && h.span.class(stateClass).children("still working"),
                    ),
                  h.div
                    .class("msg-body min-w-0 text-14", message.done ? "text-ink" : "text-muted")
                    .children(
                      mine
                        ? h.p.class("whitespace-pre-wrap").children(message.text)
                        : Rich(h, message.text),
                    ),
                  (message.attachments ?? []).length > 0 &&
                    h.div.class("msg-files mt-1 flex flex-wrap gap-2").children(
                      (message.attachments ?? []).map((file) =>
                        h.a
                          .key(file.id)
                          .class(
                            "msg-file border border-line px-2 font-mono text-12 text-ink no-underline hover:text-accent",
                          )
                          .attr("href", `/api/chat/attachments/${encodeURIComponent(file.id)}`)
                          .attr("download", file.name)
                          .children(file.name),
                      ),
                    ),
                )
            }),
            model.pending.map((one) =>
              h.li
                .key(one.clientId)
                .class(bubble(true), "msg-person msg-pending opacity-70")
                .children(
                  h.div
                    .class(meta(true))
                    .children(who(true), h.span.class(stateClass).children("sending…")),
                  h.div
                    .class("msg-body min-w-0 text-14 text-ink")
                    .children(h.p.class("whitespace-pre-wrap").children(one.text)),
                ),
            ),
            asks.filter((ask) => !placed.has(ask.id)).map(askItem),
            running &&
              writing(messages) &&
              model.pending.length === 0 &&
              h.li
                .key("typing")
                .class("msg msg-typing flex items-center gap-2 text-13 text-muted")
                .attr("role", "status")
                .children(
                  h.span
                    .class("typing-dots inline-flex gap-1")
                    .attr("aria-hidden", "true")
                    .children(
                      h.span.class("size-1 animate-pulse bg-working"),
                      h.span.class("size-1 animate-pulse bg-working"),
                      h.span.class("size-1 animate-pulse bg-working"),
                    ),
                  `${bot} is writing`,
                ),
          ),
      ),
      model.error !== null &&
        h.p
          .class("compose-error flex-none px-4 pb-2 text-13 text-bad")
          .attr("role", "alert")
          .children(model.error),
      h.form
        .class("compose flex-none px-4 pb-3")
        .on("submit", ThreadPaneMessage.SubmittedComposer(), { preventDefault: true })
        .children(
          h.div
            .class(
              "compose-box flex items-end gap-2 rounded-input border border-input bg-fill p-1 pl-3 focus-within:border-accent",
            )
            .children(
              h.textarea
                .class(
                  "compose-field min-h-child min-w-0 flex-1 resize-none bg-transparent py-1 text-14 text-strong placeholder:text-muted focus:outline-none",
                )
                .attr("rows", String(Math.min(8, Math.max(1, model.draft.split("\n").length))))
                .attr("aria-label", `Message ${bot}`)
                .attr(
                  "placeholder",
                  running
                    ? `Message ${bot} · Enter sends, Shift+Enter new line`
                    : `${bot} is stopped; it reads this when it starts`,
                )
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
              Button(h, {
                kind: model.draft.trim() !== "" ? "primary" : "secondary",
                type: "submit",
                label: "Send",
                hook: "compose-send",
              }).disabled(model.draft.trim() === ""),
            ),
        ),
    )
  },
})
