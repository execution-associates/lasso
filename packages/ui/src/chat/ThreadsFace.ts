import { Command, Mount, Router, Subscription, UiSchema } from "@effect/ui"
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
} from "../domain/chat.ts"
import { ago } from "../domain/time.ts"
import { AppRoute, botRoute, href, threadRoute } from "../routes.ts"
import { Mark } from "../bot/parts.ts"
import { Icon } from "../icons.ts"
import { InboxCarousel } from "../shell/Inbox.ts"
import { RowMenu } from "../shell/Menu.ts"
import { Button } from "../ui/Button.ts"
import { Loading, Skeleton } from "../ui/Loading.ts"
import { cx } from "../ui/cx.ts"
import { fieldClass } from "../ui/Field.ts"
import { List, Row } from "../ui/Row.ts"
import { chatEvents } from "./stream.ts"
import { AskCard } from "./AskCard.ts"
import { ThreadPane } from "./ThreadPane.ts"
import { FilesFace } from "../files/FilesFace.ts"
import { RightSidebar } from "../shell/RightSidebar.ts"

/** The right sidebar's tab picked, or its edge pressed, dragged to a width, let go, reset or nudged. */
export const SidebarOpFields = {
  op: Schema.Literals(["tab", "start", "drag", "end", "reset", "nudge"]),
  tab: Schema.NullOr(Schema.Literals(["threads", "files"])),
  value: Schema.Number,
}

export const ThreadsFaceMessage = UiSchema.TaggedEnum({
  SucceededListThreads: { threads: Schema.Array(Thread) },
  FailedListThreads: { reason: Schema.String },
  ClickedNew: {},
  SucceededCreateThread: { thread: Thread },
  FailedCreateThread: { reason: Schema.String },
  ClickedRename: {},
  /** A thread row's right click, at where it was pressed. */
  OpenedThreadMenu: { id: Schema.String, x: Schema.Number, y: Schema.Number },
  ClosedThreadMenu: {},
  ChoseThreadMenu: { value: Schema.String },
  /** A thread row's title double-clicked: renamed in place. */
  DoubleClickedThread: { id: Schema.String },
  SucceededNameThread: { thread: Thread },
  FailedNameThread: { id: Schema.String, reason: Schema.String },
  /** A compact ask card's question: the shell shows it in the Inbox's carousel. */
  ClickedAsk: { id: Schema.String },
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
  /** The asks carousel at the foot of the threads settled on this card. */
  WentAsk: { to: Schema.Number },
  /** The sidebar's tab picked or its edge dragged: the shell's to keep. */
  SidebarOp: SidebarOpFields,
  ClickedFileImage: { src: Schema.String },
})

export const ThreadsFaceEvents = UiSchema.TaggedEnum({
  /** Chat's word on an ask the person acted on from inside a thread. */
  SettledAsk: { ask: Ask },
  /** The drawer's Close, its scrim, or a thread picked in it: the shell toggles it. */
  ToggledThreads: {},
  /** An ask to show whole, in the Inbox's carousel, at that ask. */
  OpenedAsk: { id: Schema.String },
  /** The sidebar's tab picked or its edge dragged. */
  SidebarOp: SidebarOpFields,
  /** A picture in the bot's Files, to show full size. */
  OpenedImage: { src: Schema.String },
})

const decodeThreads = Schema.decodeUnknownSync(ThreadsAnswer)
const decodeThread = Schema.decodeUnknownSync(ThreadAnswer)

/** Reads the person's threads; the face keeps the ones with its bot. */
export const ListThreads = Command.make("threads/ListThreads", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/chat/threads")
    if (!answer.ok) return ThreadsFaceMessage.FailedListThreads({ reason: answer.reason })
    try {
      return ThreadsFaceMessage.SucceededListThreads(decodeThreads(answer.body))
    } catch {
      return ThreadsFaceMessage.FailedListThreads({ reason: "lasso's answer made no sense" })
    }
  }),
)

/** Opens a new thread with the bot; chat names it from what is said first. */
export const CreateThread = Command.make(
  "threads/CreateThread",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/chat/threads", { bot })
      if (!answer.ok) return ThreadsFaceMessage.FailedCreateThread({ reason: answer.reason })
      try {
        return ThreadsFaceMessage.SucceededCreateThread(decodeThread(answer.body))
      } catch {
        return ThreadsFaceMessage.FailedCreateThread({ reason: "lasso's answer made no sense" })
      }
    }),
)

const patch = async (id: string, body: unknown) => {
  const answer = await request("PATCH", `/api/chat/threads/${encodeURIComponent(id)}`, body)
  if (!answer.ok) return answer
  try {
    return { ok: true as const, thread: decodeThread(answer.body).thread }
  } catch {
    return { ok: false as const, reason: "lasso's answer made no sense" }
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

/** Lasso's naming model titles the thread from what was said in it ("Name with AI"). */
export const NameThread = Command.make(
  "threads/NameThread",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/thread-names/${encodeURIComponent(id)}`, {})
      if (!answer.ok) return ThreadsFaceMessage.FailedNameThread({ id, reason: answer.reason })
      try {
        return ThreadsFaceMessage.SucceededNameThread(decodeThread(answer.body))
      } catch {
        return ThreadsFaceMessage.FailedNameThread({ id, reason: "lasso's answer made no sense" })
      }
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
  /** The asks chat holds for the person, every bot's. */
  asks: Schema.Array(Ask),
  /** Whether the drawer is open where the threads do not fit beside the chat. */
  threadsOpen: Schema.Boolean,
  running: Schema.Boolean,
  now: Schema.Number,
  /** The right sidebar: its width, whether its edge is being dragged, its tab. */
  width: Schema.Number,
  dragging: Schema.Boolean,
  tab: Schema.Literals(["threads", "files"]),
  /** The bot's folder and machine, for its Files. */
  folder: Schema.String,
  machine: Schema.NullOr(Schema.String),
  /** What fills the work beside the sidebar: the chat, or the bot's terminal (the `terminal` slot). */
  view: Schema.optionalKey(Schema.Literals(["chat", "terminal"])),
  /** An ask that just arrived: the carousel turns to it once, until moved by hand. */
  focusAsk: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const ThreadsFaceModel = Schema.Struct({
  /** Null until chat has listed them. */
  threads: Schema.NullOr(Schema.Array(Thread)),
  /** Each thread's newest message this page has seen: when, and its words. */
  activity: Schema.Record(Schema.String, Schema.Struct({ at: Schema.Number, text: Schema.String })),
  error: Schema.NullOr(Schema.String),
  /** A thread's title being changed, in the band over it or in its row, or null. */
  renaming: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      where: Schema.Literals(["head", "row"]),
    }),
  ),
  /** A thread row's menu, where it was opened; `n` counts openings. */
  menu: Schema.NullOr(
    Schema.Struct({ id: Schema.String, x: Schema.Number, y: Schema.Number, n: Schema.Number }),
  ),
  /** Threads being named by the naming model. */
  naming: Schema.Array(Schema.String),
  /** The thread whose archiving waits for a second press. */
  archiving: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  /** Which of the bot's open asks the carousel under the threads shows. */
  askAt: Schema.Number,
  /** The `focusAsk` the carousel was last moved under: it turns to a newer one. */
  askFocused: Schema.NullOr(Schema.String),
})

const upsert = (threads: ReadonlyArray<Thread> | null, thread: Thread): ReadonlyArray<Thread> =>
  threads === null
    ? [thread]
    : threads.some((one) => one.id === thread.id)
      ? threads.map((one) => (one.id === thread.id ? thread : one))
      : [...threads, thread]

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

/** The 36px band over the conversation and over the threads: a title, and 28px buttons. */
const bandClass = "flex h-menu-item flex-none items-center gap-2 border-b border-line"

/** A message's words on one line, with Markdown's marks taken out. */
const plain = (text: string) =>
  text
    .replace(/\*\*|`|\*/g, "")
    .replace(/^\s*[-\d.]+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()

/** The thread the URL names; none is the bot's own session. */
export const openThreadOf = (
  threads: ReadonlyArray<Thread>,
  named: string | null,
): Thread | undefined => (named === null ? undefined : threads.find((one) => one.id === named))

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
  // The bot's own Claude Code session, as an agent's Chat shows it: the App's to draw.
  // Its terminal, the bot page's, fills the work in the Terminal view.
  slots: ["session", "terminal", "activity"],
}).make({
  init: ($) =>
    $.set({
      threads: null,
      activity: {},
      error: null,
      renaming: null,
      menu: null,
      naming: [],
      archiving: null,
      busy: false,
      askAt: 0,
      askFocused: null,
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
      // The route change closes the phone's sheet; a docked panel stays open.
      return made
    },
    FailedCreateThread: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedRename: ($) => {
      const open = openThreadOf(threadsOf($.model.threads ?? [], $.props.bot, {}), $.props.thread)
      return open
        ? $.evolve({
            renaming: { id: open.id, title: open.title, where: "head" },
            archiving: null,
            error: null,
          })
        : $.model
    },
    OpenedThreadMenu: ($, { id, x, y }) =>
      $.evolve({ menu: (menu) => ({ id, x, y, n: (menu?.n ?? 0) + 1 }) }),
    ClosedThreadMenu: ($) => $.evolve({ menu: null }),
    ChoseThreadMenu: ($, { value }) => {
      const id = $.model.menu?.id
      const thread = (($.model.threads ?? []) as ReadonlyArray<Thread>).find((one) => one.id === id)
      const closed = $.evolve({ menu: null })
      if (thread === undefined) return closed
      if (value === "rename")
        return closed.evolve({
          renaming: { id: thread.id, title: thread.title, where: "row" },
          archiving: null,
          error: null,
        })
      if (value === "name")
        return $.model.naming.includes(thread.id)
          ? closed
          : closed
              .evolve({ naming: (naming) => [...naming, thread.id], error: null })
              .run(NameThread.make({ id: thread.id }))
      if (value === "archive")
        return $.model.busy
          ? closed
          : closed
              .evolve({ busy: true, archiving: null, error: null })
              .run(ArchiveThread.make({ id: thread.id }))
      return closed
    },
    DoubleClickedThread: ($, { id }) => {
      const thread = (($.model.threads ?? []) as ReadonlyArray<Thread>).find((one) => one.id === id)
      return thread === undefined
        ? $.model
        : $.evolve({ renaming: { id, title: thread.title, where: "row" }, archiving: null })
    },
    SucceededNameThread: ($, { thread }) =>
      $.evolve({
        naming: (naming) => naming.filter((one) => one !== thread.id),
        threads: (threads) => upsert(threads, thread),
      }),
    FailedNameThread: ($, { id, reason }) =>
      $.evolve({
        naming: (naming) => naming.filter((one) => one !== id),
        error: `Not named: ${reason}`,
      }),
    ClickedAsk: ($, { id }) => $.emit(ThreadsFaceEvents.OpenedAsk({ id })),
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
      const open = openThreadOf(threadsOf($.model.threads ?? [], $.props.bot, {}), $.props.thread)
      return open ? $.evolve({ archiving: open.id, renaming: null }) : $.model
    },
    ClickedKeep: ($) => $.evolve({ archiving: null }),
    ClickedConfirmArchive: ($, { id }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, archiving: null, error: null }).run(ArchiveThread.make({ id })),
    // An archived thread leaves the list, and the chat goes back to the bot's session.
    SucceededArchiveThread: ($, { thread }) => {
      const archived = $.evolve({ busy: false, threads: (threads) => upsert(threads, thread) })
      return thread.id === $.props.thread
        ? archived.run(go(botRoute($.props.bot, "threads")))
        : archived
    },
    FailedArchiveThread: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ChangedThread: ($, { thread }) => $.evolve({ threads: (threads) => upsert(threads, thread) }),
    ArrivedMessage: ($, { thread, at, text }) =>
      $.evolve({ activity: (activity) => ({ ...activity, [thread]: { at, text } }) }),
    OpenedStream: ($) => $.run(ListThreads.make()),
    SettledAskPane: ($, { ask }) => $.emit(ThreadsFaceEvents.SettledAsk({ ask })),
    SidebarOp: ($, op) =>
      $.emit(ThreadsFaceEvents.SidebarOp({ op: op.op, tab: op.tab, value: op.value })),
    ClickedFileImage: ($, { src }) => $.emit(ThreadsFaceEvents.OpenedImage({ src })),
    ClickedToggleThreads: ($) => $.emit(ThreadsFaceEvents.ToggledThreads()),
    WentAsk: ($, { to }) => $.evolve({ askAt: to, askFocused: $.props.focusAsk ?? null }),
  },
  subscriptions: () => [
    Subscription.make("chat", "live", () =>
      chatEvents.pipe(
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
    // The bot's open asks for the carousel under the threads, its place kept in range.
    // This bot's open asks only; the Inbox holds every bot's.
    const pending = h.props.asks.filter((ask) => ask.state === "open" && ask.bot === bot)
    const focusAsk = h.props.focusAsk ?? null
    const focusAt =
      focusAsk !== null && focusAsk !== model.askFocused
        ? pending.findIndex((ask) => ask.id === focusAsk)
        : -1
    const askAt = focusAt >= 0 ? focusAt : Math.min(model.askAt, Math.max(0, pending.length - 1))
    const asks = h.props.asks.filter((ask) => ask.bot === bot)
    const at = Object.fromEntries(Object.entries(model.activity).map(([id, seen]) => [id, seen.at]))
    const threads = model.threads === null ? [] : threadsOf(model.threads, bot, at)
    const open = openThreadOf(threads, h.props.thread)
    // An ask in one of the bot's own threads belongs to that thread; the rest
    // (filed on the main thread the UI never shows) are pinned in the session.
    const threadIds = new Set(threads.map((thread) => thread.id))
    const openAsks = asks.filter((ask) => ask.state === "open" && !threadIds.has(ask.thread_id))
    const asking = (thread: Thread) =>
      asks.find((ask) => ask.state === "open" && ask.thread_id === thread.id)
    const error =
      model.error !== null &&
      h.p
        .class("chat-error flex-none px-4 py-2 text-13 text-bad")
        .attr("role", "alert")
        .children(model.error)

    const head = (thread: Thread) => {
      if (model.renaming?.id === thread.id && model.renaming.where === "head") {
        return h.form
          .class("chat-head chat-head-edit", bandClass, "px-4")
          .on("submit", ThreadsFaceMessage.SubmittedRename(), { preventDefault: true })
          .children(
            h.input
              .class(fieldClass("flex-1"))
              .attr("aria-label", `New title for ${titleOfThread(thread)}`)
              .attr("maxlength", "120")
              .value(model.renaming.title)
              .on("input", ({ value }) => ThreadsFaceMessage.UpdatedRename({ value })),
            Button(h, { kind: "primary", type: "submit", label: "Save" }),
            Button(h, { kind: "quiet", label: "Cancel" }).on(
              "click",
              ThreadsFaceMessage.ClickedCancelRename(),
            ),
          )
      }
      return h.div.class("chat-head", bandClass, "px-4").children(
        // On a phone the way back to the session is right here, before the title.
        h.a
          .class(
            "thread-back flex-none text-13 text-muted no-underline hover:text-accent md:hidden",
          )
          .attr("href", href(botRoute(bot, "threads")))
          .children("‹ Session"),
        h.h2
          .class("chat-title min-w-0 truncate-1 text-13 font-medium text-ink")
          .attr("title", titleOfThread(thread))
          .children(titleOfThread(thread)),
        model.archiving === thread.id
          ? h.span
              .class("inline-confirm chat-head-actions ml-auto flex flex-none items-center gap-2")
              .children(
                h.span.class("text-12 text-ink").children(`Archive ${titleOfThread(thread)}?`),
                Button(h, { kind: "primary", label: "Archive" }).on(
                  "click",
                  ThreadsFaceMessage.ClickedConfirmArchive({ id: thread.id }),
                ),
                Button(h, { kind: "quiet", label: "Keep" }).on(
                  "click",
                  ThreadsFaceMessage.ClickedKeep(),
                ),
              )
          : h.span.class("chat-head-actions ml-auto flex flex-none items-center gap-3").children(
              Button(h, {
                kind: "link",
                label: "Rename",
                ariaLabel: `Rename ${titleOfThread(thread)}`,
              }).on("click", ThreadsFaceMessage.ClickedRename()),
              Button(h, {
                kind: "link",
                label: "Archive",
                ariaLabel: `Archive ${titleOfThread(thread)}`,
              }).on("click", ThreadsFaceMessage.ClickedArchive()),
            ),
      )
    }

    const terminalView = h.props.view === "terminal"
    return h.div
      .class(
        terminalView
          ? "work bot-terminal relative flex min-h-0 min-w-0 flex-1 bg-plate"
          : "work chat relative flex min-h-0 min-w-0 flex-1 bg-plate",
      )
      .children(
        // The Terminal view: the bot's terminal beside the same sidebar. A thread
        // picked there is a link to its route, which is the Chat view at that thread.
        terminalView
          ? h.slots.terminal
          : open !== undefined
            ? h.section
                .class("chat-main flex min-h-0 min-w-0 flex-1 flex-col")
                .attr("aria-label", titleOfThread(open))
                .children(
                  head(open),
                  error,
                  ThreadPane(h, {
                    key: open.id,
                    props: {
                      thread: open.id,
                      bot,
                      // Filed here, or talked over here: an ask's own thread draws its live card.
                      asks: asks.filter(
                        (ask) => ask.thread_id === open.id || ask.discussion_thread_id === open.id,
                      ),
                      running,
                    },
                    // The bot's live activity at the thread's foot: the App's to draw.
                    slots: { activity: h.slots.activity },
                    onEmit: { SettledAsk: ({ ask }) => ThreadsFaceMessage.SettledAskPane({ ask }) },
                  }),
                )
            : h.props.thread === null
              ? // The session: what the bot asks pinned above its conversation, answerable here.
                // One scrolling column: the asks, the conversation, the composer docked
                // at its foot (app.css). Reversed, so it opens on the newest message.
                h.section
                  .class(
                    "chat-main chat-session flex min-h-0 min-w-0 flex-1 flex-col-reverse overflow-y-auto",
                  )
                  .attr("aria-label", `${bot}'s session`)
                  .children(
                    h.div
                      .class("session-column flex min-h-full min-w-0 flex-none flex-col")
                      .children(
                        error,
                        openAsks.length > 0 &&
                          h.div
                            .class(
                              "session-asks flex flex-none flex-col gap-3 border-b border-line p-4",
                            )
                            .attr(
                              "aria-label",
                              `${openAsks.length} ${openAsks.length === 1 ? "ask" : "asks"}`,
                            )
                            .children(
                              openAsks.map((ask) =>
                                AskCard(h, {
                                  key: ask.id,
                                  props: { ask, first: false, keyed: false, linked: false },
                                  onEmit: {
                                    Settled: ({ ask: settled }) =>
                                      ThreadsFaceMessage.SettledAskPane({ ask: settled }),
                                    OpenedAsk: () => undefined,
                                  },
                                }),
                              ),
                            ),
                        h.div
                          .class("session-chat flex min-w-0 flex-1 flex-col")
                          .children(h.slots.session),
                      ),
                  )
              : h.div.class("chat-main flex min-w-0 flex-1 flex-col").children(
                  error,
                  model.threads === null
                    ? h.div
                        .class("chat-empty px-4 py-6")
                        .children(Loading(h, "Loading the threads…"))
                    : h.p.class("empty chat-empty px-4 py-6 text-13 text-muted").children([
                        "That thread is not here: archived, or another bot's. ",
                        h.a
                          .class("underline decoration-faint underline-offset-4 hover:text-accent")
                          .attr("href", href(botRoute(bot, "threads")))
                          .children(`Back to ${bot}'s session`),
                      ]),
                ),
        // The threads: from a tablet up, docked beside the chat while open (the
        // chat narrows, nothing dims); a whole sheet on a phone.
        RightSidebar(h, {
          shown: threadsOpen,
          label: `${bot}'s threads`,
          hook: "threads-open",
          tabs: [
            { id: "threads", label: "Threads", icon: "threads" },
            { id: "files", label: "Files", icon: "folder" },
          ],
          active: h.props.tab,
          width: h.props.width,
          dragging: h.props.dragging,
          picked: (tab) =>
            ThreadsFaceMessage.SidebarOp({
              op: "tab",
              tab: tab === "threads" ? "threads" : "files",
              value: 0,
            }),
          close: ThreadsFaceMessage.ClickedToggleThreads(),
          dragStart: ThreadsFaceMessage.SidebarOp({ op: "start", tab: null, value: 0 }),
          dragTo: (width) => ThreadsFaceMessage.SidebarOp({ op: "drag", tab: null, value: width }),
          dragEnd: ThreadsFaceMessage.SidebarOp({ op: "end", tab: null, value: 0 }),
          reset: ThreadsFaceMessage.SidebarOp({ op: "reset", tab: null, value: 0 }),
          nudge: (by) => ThreadsFaceMessage.SidebarOp({ op: "nudge", tab: null, value: by }),
          content:
            h.props.tab === "files"
              ? FilesFace(h, {
                  key: `files-${bot}`,
                  props: { host: h.props.machine, root: h.props.folder, request: null },
                  onEmit: {
                    OpenedImage: ({ src }) => ThreadsFaceMessage.ClickedFileImage({ src }),
                    // A bot's Files keep no file: they open on its folder.
                    Showed: () => undefined,
                  },
                })
              : h.div.class("threads-tab flex min-h-0 flex-1 flex-col").children(
                  h.div.class("threads-head", bandClass, "gap-2 pl-2 pr-2").children(
                    Button(h, {
                      kind: "quiet",
                      label: [Icon(h, "plus"), "New thread"],
                      hook: "threads-new",
                    })
                      .attr("title", "New thread")
                      .disabled(model.busy)
                      .on("click", ThreadsFaceMessage.ClickedNew()),
                  ),
                  List(
                    h,
                    { divided: true, hook: "threads-list min-h-0 flex-1 overflow-y-auto" },
                    threads.length === 0 &&
                      (model.threads === null
                        ? h.li
                            .class("threads-loading px-page")
                            .children(Skeleton(h, { label: "Loading the threads…", rows: 3 }))
                        : h.li
                            .class("threads-empty px-page py-3 text-13 text-muted")
                            .children("No threads yet.")),
                    ...threads.map((thread) => {
                      const asked = asking(thread)
                      const seen = model.activity[thread.id]
                      const on = thread.id === open?.id
                      const naming = model.naming.includes(thread.id)
                      // Renamed in place: Enter saves, Escape puts it back.
                      if (model.renaming?.id === thread.id && model.renaming.where === "row") {
                        return h.li
                          .key(thread.id)
                          .class("row thread thread-renaming px-page py-1")
                          .children(
                            h.form
                              .class("flex items-center")
                              .on("submit", ThreadsFaceMessage.SubmittedRename(), {
                                preventDefault: true,
                              })
                              .children(
                                h.input
                                  .class(fieldClass("thread-rename flex-1"))
                                  .attr("aria-label", `New title for ${titleOfThread(thread)}`)
                                  .attr("maxlength", "120")
                                  .attr("autofocus", "")
                                  .value(model.renaming.title)
                                  .on("input", ({ value }) =>
                                    ThreadsFaceMessage.UpdatedRename({ value }),
                                  )
                                  .on("keydown", ({ key }) =>
                                    key === "Escape"
                                      ? ThreadsFaceMessage.ClickedCancelRename()
                                      : undefined,
                                  ),
                              ),
                          )
                      }
                      return Row(h, {
                        context: (x, y) =>
                          ThreadsFaceMessage.OpenedThreadMenu({ id: thread.id, x, y }),
                        key: thread.id,
                        href: href(threadRoute(bot, thread.id)),
                        inset: "page",
                        here: on,
                        hook: cx(
                          "thread",
                          on && "thread-on",
                          asked !== undefined && "thread-unread",
                        ),
                        ...(asked !== undefined ? { mark: Mark(h, "needs-you") } : {}),
                        title: h.span
                          .on("dblclick", ThreadsFaceMessage.DoubleClickedThread({ id: thread.id }))
                          .children(titleOfThread(thread)),
                        titleText: titleOfThread(thread),
                        titleTone: on || asked !== undefined ? "strong" : "ink",
                        second: h.span
                          .class("thread-last")
                          .attr("aria-busy", naming ? "true" : undefined)
                          .children(
                            naming
                              ? h.span.class("thread-naming text-muted").children("Naming…")
                              : asked !== undefined
                                ? [
                                    h.span.class("thread-asks text-accent").children("Asks you: "),
                                    asked.question,
                                  ]
                                : seen !== undefined
                                  ? plain(seen.text)
                                  : "",
                          ),
                        secondTone: "muted",
                        meta: h.span
                          .class("thread-time")
                          .children(ago(now, seen?.at ?? Date.parse(thread.created_at))),
                      })
                    }),
                  ),
                  // The bot's open asks at the foot, one card at a time: a swipe, a
                  // trackpad's two-finger swipe or the dots move along; answerable here.
                  pending.length > 0 &&
                    h.section
                      .class(
                        "threads-asks flex max-h-1/3 flex-none flex-col overflow-y-auto border-t border-line",
                      )
                      .attr("aria-label", `${bot}'s asks`)
                      .children(
                        h.div.class("flex items-center gap-2 px-page pt-2").children(
                          h.h3
                            .class("min-w-0 flex-1 text-12 font-medium text-ink")
                            .children("Asks"),
                          h.span
                            .class("threads-asks-at font-mono text-12 tabular text-muted")
                            .attr("aria-live", "polite")
                            .children(`${askAt + 1} of ${pending.length}`),
                        ),
                        h.div
                          .class("threads-asks-slide carousel overflow-hidden overscroll-x-none")
                          .attr("aria-roledescription", "carousel")
                          .onMount(
                            InboxCarousel({ index: askAt }).pipe(
                              Mount.map((to) => ThreadsFaceMessage.WentAsk({ to })),
                            ),
                          )
                          .children(
                            h.div.class("threads-asks-strip flex items-start touch-pan-y").children(
                              pending.map((ask, index) =>
                                h.div
                                  .key(ask.id)
                                  .class("min-w-0 flex-none basis-full p-3")
                                  .attr("role", "group")
                                  .attr("aria-roledescription", "card")
                                  .attr("aria-label", `${index + 1} of ${pending.length}`)
                                  .attr("aria-hidden", index === askAt ? undefined : "true")
                                  .children(
                                    AskCard(h, {
                                      key: `carousel-${ask.id}`,
                                      props: {
                                        ask,
                                        first: false,
                                        keyed: false,
                                        linked: false,
                                        compact: true,
                                      },
                                      onEmit: {
                                        Settled: ({ ask: settled }) =>
                                          ThreadsFaceMessage.SettledAskPane({ ask: settled }),
                                        OpenedAsk: () =>
                                          ThreadsFaceMessage.ClickedAsk({ id: ask.id }),
                                      },
                                    }),
                                  ),
                              ),
                            ),
                          ),
                        pending.length > 1 &&
                          h.div.class("flex items-center justify-center gap-1 pb-2").children(
                            pending.map((ask, index) =>
                              h.button
                                .key(`dot-${ask.id}`)
                                .class(
                                  "size-2 cursor-pointer rounded-full",
                                  index === askAt ? "bg-strong" : "bg-badge hover:bg-muted",
                                )
                                .attr("type", "button")
                                .attr("aria-label", `Ask ${index + 1}`)
                                .attr("aria-current", index === askAt ? "true" : undefined)
                                .on("click", ThreadsFaceMessage.WentAsk({ to: index })),
                            ),
                          ),
                      ),
                ),
        }),
        // A thread row's menu: rename it here, have the naming model name it, or archive it.
        model.menu !== null &&
          RowMenu(h, {
            key: `thread-menu-${model.menu.n}`,
            x: model.menu.x,
            y: model.menu.y,
            label: "Thread",
            items: [
              { id: "rename", label: "Rename…", danger: false },
              { id: "name", label: "Name with AI", danger: false },
              { id: "archive", label: "Archive", danger: false, apart: true },
            ],
            onChose: (value) => ThreadsFaceMessage.ChoseThreadMenu({ value }),
            onDismissed: ThreadsFaceMessage.ClosedThreadMenu(),
          }),
      )
  },
})
