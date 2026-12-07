import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { reasonOf, request } from "../api.ts"
import {
  Ask,
  Message,
  MessageState,
  MessagesAnswer,
  SentAnswer,
  stateOfMessage,
  threadItems,
  timeOf,
  withMessage,
  withoutPending,
} from "../domain/chat.ts"
import { Icon } from "../icons.ts"
import { remember, remembered } from "../storage.ts"
import { pastedFile } from "../terminal/clipboard.ts"
import { filePicker, isHeic, uploadable, uploadFailure } from "../ui/filePicker.ts"
import { Plus } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { Loading } from "../ui/Loading.ts"
import { cx } from "../ui/cx.ts"
import { Prose } from "../ui/Prose.ts"
import { AskCard } from "./AskCard.ts"
import { chatEvents } from "./stream.ts"
import { enterKeyHint, sends, withSendHint } from "../domain/sendKey.ts"

/** Where this browser keeps what was typed and not sent, one per thread. */
export const draftKey = (thread: string): string => `lasso.draft.${thread}`

/** How many messages one reading of the history asks for. */
const page = 50

/**
 * A file the next message will carry: on its way to chat, landed there as
 * `id` (chat keeps it, the person's alone until a message takes it), or refused.
 */
export const ThreadFile = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  image: Schema.Boolean,
  state: Schema.Literals(["sending", "landed", "failed"]),
  id: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
})
export type ThreadFile = typeof ThreadFile.Type

/** A send not yet answered for: its words and the files it carries. */
const Pending = Schema.Struct({
  clientId: Schema.String,
  text: Schema.String,
  files: Schema.optionalKey(Schema.Array(ThreadFile)),
})
type Pending = typeof Pending.Type

export const ThreadPaneMessage = UiSchema.TaggedEnum({
  SucceededLoadMessages: { messages: Schema.Array(Message), older: Schema.NullOr(Schema.String) },
  FailedLoadMessages: { reason: Schema.String },
  ReachedTop: {},
  ClickedEarlier: {},
  SucceededLoadEarlier: { messages: Schema.Array(Message), older: Schema.NullOr(Schema.String) },
  FailedLoadEarlier: { reason: Schema.String },
  UpdatedDraft: { value: Schema.String },
  /** A file pasted, dropped or picked: as it goes, then landed or refused. */
  ChangedFile: { file: ThreadFile },
  RemovedFile: { key: Schema.String },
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
  {
    args: {
      thread: Schema.String,
      text: Schema.String,
      clientId: Schema.String,
      /** Chat's ids of the files it carries, uploaded ahead of it. */
      attachments: Schema.optionalKey(Schema.Array(Schema.String)),
    },
  },
  ({ thread, text, clientId, attachments }) =>
    Effect.promise(async () => {
      const answer = await request(
        "POST",
        `/api/chat/threads/${encodeURIComponent(thread)}/messages`,
        {
          text,
          client_id: clientId,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
        },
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

/** Sends one file's bytes to chat, answering the id chat keeps it by. */
const uploadToChat = async (file: File, name: string): Promise<string> => {
  const answer = await fetch("/api/chat/attachments", {
    method: "POST",
    body: file,
    headers: {
      "content-type": file.type || "application/octet-stream",
      "x-filename": encodeURIComponent(name),
    },
  })
  const body = (await answer.json().catch(() => ({}))) as {
    attachment?: { id?: unknown }
  }
  if (answer.status === 401) {
    throw new Error("lasso's sign-in has lapsed: reload the page to sign in again")
  }
  if (!answer.ok) throw new Error(reasonOf(body, answer.status))
  const id = body.attachment?.id
  if (typeof id !== "string") throw new Error("chat's answer made no sense")
  return id
}

let threadFiles = 0

/**
 * The composer's files: one pasted into the message (a screenshot), dropped
 * on the composer, or picked with its +. Each goes to chat at once and is
 * said as it goes, then landed with chat's id for it, or refused with why.
 * Pasted text stays the textarea's own.
 */
export const ThreadAttach = Mount.makeStream("ThreadAttach", {}, (node: HTMLElement) =>
  Stream.callback<ThreadFile>(
    Effect.fnUntraced(function* (queue) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const send = (files: ReadonlyArray<File>) => {
            for (const file of files) {
              threadFiles += 1
              // A HEIC shows only in Safari; it is a photo again once made a JPEG.
              const image = file.type.startsWith("image/") && !isHeic(file)
              // A pasted screenshot comes as "image.png" or with no name at all.
              const name = file.name || (image ? "pasted-image.png" : "pasted-file")
              const base: ThreadFile = {
                key: `f${Date.now().toString(36)}-${threadFiles}`,
                name,
                image,
                state: "sending",
                id: null,
                error: null,
              }
              Queue.offerUnsafe(queue, base)
              uploadable(file)
                .then((ready) =>
                  uploadToChat(ready, ready === file ? name : ready.name).then((id) => ({
                    id,
                    ready,
                  })),
                )
                .then(
                  ({ id, ready }) =>
                    Queue.offerUnsafe(queue, {
                      ...base,
                      state: "landed",
                      id,
                      name: ready === file ? name : ready.name,
                      image: ready === file ? image : true,
                    }),
                  (error: unknown) =>
                    Queue.offerUnsafe(queue, {
                      ...base,
                      state: "failed",
                      error: uploadFailure(error),
                    }),
                )
            }
          }
          const picker = filePicker(send)
          const onClick = (event: MouseEvent) => {
            const target = event.target as Element | null
            if (target?.closest("[data-thread-attach]")) picker.open()
          }
          const onPaste = (event: ClipboardEvent) => {
            const file = pastedFile(event.clipboardData)
            if (!file) return
            event.preventDefault()
            send([file])
          }
          const onDragOver = (event: DragEvent) => {
            if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
          }
          const onDrop = (event: DragEvent) => {
            const files = Array.from(event.dataTransfer?.files ?? [])
            if (files.length === 0) return
            event.preventDefault()
            send(files)
          }
          node.addEventListener("click", onClick)
          node.addEventListener("paste", onPaste)
          node.addEventListener("dragover", onDragOver)
          node.addEventListener("drop", onDrop)
          return () => {
            picker.dispose()
            node.removeEventListener("click", onClick)
            node.removeEventListener("paste", onPaste)
            node.removeEventListener("dragover", onDragOver)
            node.removeEventListener("drop", onDrop)
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)

/** Where chat serves a file's bytes; an image's inline. */
const fileHref = (id: string) => `/api/chat/attachments/${encodeURIComponent(id)}`

/** The files the next message carries, each a chip: a thumbnail for an image, how far it got, why it failed. */
const Files = (h: Html.H<typeof ThreadPaneMessage.Type>, files: ReadonlyArray<ThreadFile>) =>
  h.ul
    .class("compose-files mb-2 flex flex-wrap gap-2")
    .attr("aria-label", "Attached files")
    .children(
      files.map((file) =>
        h.li
          .key(file.key)
          .class(
            "compose-file flex max-w-full min-w-0 items-center gap-2 rounded-input border bg-surface-deep py-1 pr-1 pl-1 text-12",
            file.state === "failed" ? "border-bad" : "border-line",
          )
          .attr("title", file.name)
          .children(
            file.image && file.id !== null
              ? h.img
                  .class("compose-file-thumb size-6 flex-none rounded-sm object-cover")
                  .attr("src", fileHref(file.id))
                  .attr("alt", "")
              : h.span
                  .class("flex size-6 flex-none items-center justify-center text-muted")
                  .children(Icon(h, "file")),
            h.span.class("flex min-w-0 flex-col").children(
              h.span.class("min-w-0 truncate-1 text-strong").children(file.name),
              file.state === "sending"
                ? h.span
                    .class("font-mono text-11 text-muted")
                    .attr("role", "status")
                    .children("Uploading…")
                : file.state === "failed"
                  ? h.span
                      .class("text-11 text-bad")
                      .attr("role", "alert")
                      .children(
                        `Not attached: ${file.error ?? "it did not upload"}. Remove it to send without it.`,
                      )
                  : false,
            ),
            Button(h, {
              kind: "icon",
              icon: "close",
              ariaLabel: `Remove ${file.name}`,
            }).on("click", ThreadPaneMessage.RemovedFile({ key: file.key })),
          ),
      ),
    )

/** A bot's words as Markdown, in claude.ai's chat layout; links open beside lasso. */
const Rich = <M>(h: Html.H<M>, text: string) => Prose(h, text)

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
  pending: Schema.Array(Pending),
  draft: Schema.String,
  /** The files the next message carries. Not kept past the pane: chat drops unsent ones. */
  files: Schema.Array(ThreadFile),
  error: Schema.NullOr(Schema.String),
  /** The send that last failed: sending the same words and files again is the same send. */
  failed: Schema.NullOr(Pending),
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
 * The send the composer holds, or null when it holds nothing or a file is
 * still uploading. The words and files of the send that last failed keep that
 * send's name, so trying again is a retry and not a second message.
 */
const sending = (model: ThreadPaneModel): Pending | null => {
  // A file still on its way holds the send until it lands; one refused holds
  // it until it is removed, so a message never goes without what it showed.
  if (model.files.some((file) => file.state !== "landed")) return null
  const text = model.draft.trim()
  const files = model.files.filter((file) => file.state === "landed")
  if (text === "" && files.length === 0) return null
  const same =
    model.failed !== null &&
    model.failed.text === text &&
    idsOf(model.failed.files).join(",") === idsOf(files).join(",")
  return {
    text,
    clientId: same && model.failed ? model.failed.clientId : `${model.seed}-${model.sends + 1}`,
    ...(files.length > 0 ? { files } : {}),
  }
}

/** Chat's ids of the files a send carries. */
const idsOf = (files: ReadonlyArray<ThreadFile> | undefined): ReadonlyArray<string> =>
  (files ?? []).flatMap((file) => (file.id === null ? [] : [file.id]))

/** The command that sends `next`. */
const send = (thread: string, next: Pending) =>
  SendMessage.make({
    thread,
    text: next.text,
    clientId: next.clientId,
    ...(next.files ? { attachments: idsOf(next.files) } : {}),
  })

/** A message: the person's on a fill at the right, the bot's on the plate. */
const bubble = (mine: boolean) =>
  cx(
    "msg flex max-w-prose min-w-0 flex-col gap-1",
    mine && "self-end rounded-surface border border-line bg-fill p-3",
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
  // The bot's live activity at the thread's foot (chat/ThreadActivity.ts): the
  // App's to draw, from herdr-core's status and the session's transcript.
  slots: ["activity"],
}).make({
  init: ($) =>
    $.set({
      messages: [],
      older: null,
      loaded: false,
      loadingEarlier: false,
      pending: [],
      draft: remembered(draftKey($.props.thread)) ?? "",
      files: [],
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
    // A file's news for a chip already removed is dropped: only a new one is added.
    ChangedFile: ($, { file }) =>
      $.evolve({
        files: (files) =>
          files.some((one) => one.key === file.key)
            ? files.map((one) => (one.key === file.key ? file : one))
            : file.state === "sending"
              ? [...files, file]
              : files,
      }),
    RemovedFile: ($, { key }) =>
      $.evolve({ files: (files) => files.filter((one) => one.key !== key) }),
    PressedSend: ($) => {
      const next = sending($.model)
      return next === null
        ? $.model
        : $.evolve({
            pending: (pending) => [...pending, next],
            draft: "",
            files: [],
            error: null,
            sends: (count) => count + 1,
          })
            .run(send($.props.thread, next))
            .run(RememberDraft.make({ thread: $.props.thread, text: "" }))
    },
    SubmittedComposer: ($) => {
      const next = sending($.model)
      return next === null
        ? $.model
        : $.evolve({
            pending: (pending) => [...pending, next],
            draft: "",
            files: [],
            error: null,
            sends: (count) => count + 1,
          })
            .run(send($.props.thread, next))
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
      const draft =
        $.model.draft.trim() === ""
          ? lost.text
          : lost.text === ""
            ? $.model.draft
            : `${lost.text}\n${$.model.draft}`
      return $.evolve({
        pending: (pending) => pending.filter((one) => one.clientId !== clientId),
        draft,
        files: (files) => [...(lost.files ?? []), ...files],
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
    const sendable = sending(model) !== null
    // Its asks among its messages: live cards, and settled ones as closed cards
    // that say how they ended (threadItems).
    const { items, trailing } = threadItems(messages, asks, model.older === null)
    const askItem = (ask: (typeof asks)[number]) =>
      h.li
        .key(`ask-${ask.id}`)
        .class("msg msg-ask flex max-w-dialog flex-col")
        .attr("data-ask", ask.id)
        .children(
          AskCard(h, {
            key: ask.id,
            props: {
              ask,
              first: false,
              keyed: false,
              linked: false,
              here: h.props.thread,
              closed: true,
            },
            onEmit: {
              Settled: ({ ask: settled }) => ThreadPaneMessage.SettledAskCard({ ask: settled }),
              // A full card: its question is not a button.
              OpenedAsk: () => undefined,
            },
          }),
        )
    const who = h.span.class("msg-who text-12 font-medium text-strong").children(bot)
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
                    label: model.loadingEarlier ? "Loading earlier…" : "Earlier messages",
                    pending: model.loadingEarlier,
                  })
                    .disabled(model.loadingEarlier)
                    .onMount(WatchTop().pipe(Mount.map(() => ThreadPaneMessage.ReachedTop())))
                    .on("click", ThreadPaneMessage.ClickedEarlier()),
                ),
            !model.loaded && h.li.key("reading").children(Loading(h, "Loading the thread…")),
            model.loaded &&
              messages.length === 0 &&
              model.pending.length === 0 &&
              h.li.key("none").class("empty text-13 text-muted").children(`Write to ${bot} below.`),
            items.map((item) => {
              if (item.kind === "ask") return askItem(item.ask)
              const message = item.message
              const mine = message.role === "person"
              // The person's own bubble says nothing of who wrote it or that it
              // arrived: only a word that needs them, queued or failed.
              const state = stateOfMessage(message, messages)
              const flagged = state === "queued" || state === "failed" ? state : null
              return h.li
                .key(message.id)
                .class(bubble(mine), `msg-${message.role}`, !message.done && "msg-interim")
                .children(
                  (!mine || flagged !== null) &&
                    h.div.class(meta(mine)).children(
                      !mine && who,
                      // The person knows when they wrote; only the bot's replies carry a time.
                      !mine &&
                        h.span
                          .class("msg-time font-mono text-11 text-muted")
                          .attr("title", message.created_at)
                          .children(timeOf(message.created_at)),
                      flagged !== null &&
                        h.span
                          .class(stateClass, flagged === "failed" && "text-bad")
                          .children(flagged),
                      // An interim note says only that it is one: whether the bot works
                      // now is the activity row's to say, from its live status.
                      !mine &&
                        !message.done &&
                        h.span
                          .class(stateClass)
                          .attr("title", "An interim note; the reply comes after it")
                          .children("update"),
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
                        file.kind === "image"
                          ? h.a
                              .key(file.id)
                              .class("msg-image block max-w-full")
                              .attr("href", fileHref(file.id))
                              .attr("target", "_blank")
                              .attr("rel", "noopener")
                              .attr("title", file.name)
                              .children(
                                h.img
                                  .class(
                                    "block h-auto max-h-80 w-auto max-w-full rounded-surface border border-line object-contain",
                                  )
                                  .attr("src", fileHref(file.id))
                                  .attr("alt", file.name)
                                  .attr("loading", "lazy"),
                              )
                          : h.a
                              .key(file.id)
                              .class(
                                "msg-file rounded-chip border border-line px-2 font-mono text-12 text-ink no-underline hover:text-accent",
                              )
                              .attr("href", fileHref(file.id))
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
                  h.div.class(meta(true)).children(h.span.class(stateClass).children("sending…")),
                  one.text !== "" &&
                    h.div
                      .class("msg-body min-w-0 text-14 text-ink")
                      .children(h.p.class("whitespace-pre-wrap").children(one.text)),
                  (one.files ?? []).length > 0 &&
                    h.div
                      .class("msg-files mt-1 flex flex-wrap gap-2 font-mono text-12 text-muted")
                      .children(
                        (one.files ?? []).map((file) => h.span.key(file.key).children(file.name)),
                      ),
                ),
            ),
            trailing.map(askItem),
            h.slots.activity,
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
        .onMount(ThreadAttach().pipe(Mount.map((file) => ThreadPaneMessage.ChangedFile({ file }))))
        .children(
          model.files.length > 0 && Files(h, model.files),
          h.div
            .class(
              "compose-box flex items-end gap-2 rounded-input border border-input bg-fill p-1 focus-within:border-accent",
            )
            .children(
              Button(h, {
                kind: "icon",
                hook: "icon attach",
                ariaLabel: "Attach files",
                label: Plus(h),
              })
                .attr("title", "Attach files · or paste or drop them here")
                // ThreadAttach opens the system's picker on its click.
                .attr("data-thread-attach", ""),
              h.textarea
                .class(
                  "compose-field min-h-child min-w-0 flex-1 resize-none bg-transparent py-1 text-14 text-strong placeholder:text-muted focus:outline-none",
                )
                .attr("rows", "1")
                .attr("aria-label", `Message ${bot}`)
                .attr(
                  "placeholder",
                  running
                    ? withSendHint(`Message ${bot}`)
                    : `${bot} is stopped; it reads this when it starts`,
                )
                .attr("enterkeyhint", enterKeyHint())
                .value(model.draft)
                .on("input", ({ value }) => ThreadPaneMessage.UpdatedDraft({ value }))
                .on(
                  "keydown",
                  ({ key, shift, meta, ctrl, composing }) =>
                    sends({ key, shift, meta, ctrl, composing })
                      ? ThreadPaneMessage.PressedSend()
                      : undefined,
                  { preventDefault: true },
                ),
              Button(h, {
                kind: sendable ? "primary" : "secondary",
                type: "submit",
                label: "Send",
                hook: "compose-send",
              }).disabled(!sendable),
            ),
        ),
    )
  },
})
