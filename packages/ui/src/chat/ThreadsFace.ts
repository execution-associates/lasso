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
} from "../domain/chat.ts"
import { AppRoute, botRoute, href } from "../routes.ts"
import { Button } from "../ui/Button.ts"
import { Loading } from "../ui/Loading.ts"
import { fieldClass, NameWithAi } from "../ui/Field.ts"
import { chatEvents } from "./stream.ts"
import { ThreadPane } from "./ThreadPane.ts"
import { FilesFace, OpenAsk } from "../files/FilesFace.ts"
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
  ClickedRename: {},
  SucceededNameThread: { thread: Thread },
  FailedNameThread: { id: Schema.String, reason: Schema.String },
  UpdatedRename: { value: Schema.String },
  SubmittedRename: {},
  ClickedCancelRename: {},
  /** The rename field's AI button: the naming model titles the thread instead. */
  ClickedNameWithAi: {},
  SucceededRenameThread: { thread: Thread },
  FailedRenameThread: { reason: Schema.String },
  ClickedArchive: {},
  ClickedKeep: {},
  ClickedConfirmArchive: { id: Schema.String },
  SucceededArchiveThread: { thread: Thread },
  FailedArchiveThread: { reason: Schema.String },
  ChangedThread: { thread: Thread },
  OpenedStream: {},
  SettledAskPane: { ask: Ask },
  ClickedToggleThreads: {},
  /** The sidebar's tab picked or its edge dragged: the shell's to keep. */
  SidebarOp: SidebarOpFields,
  ClickedFileImage: { src: Schema.String },
  ShowedFile: { path: Schema.NullOr(Schema.String) },
})

export const ThreadsFaceEvents = UiSchema.TaggedEnum({
  /** Chat's word on an ask the person acted on from inside a thread. */
  SettledAsk: { ask: Ask },
  /** The drawer's Close, its scrim, or a thread picked in it: the shell toggles it. */
  ToggledThreads: {},
  /** The sidebar's tab picked or its edge dragged. */
  SidebarOp: SidebarOpFields,
  /** A picture in the bot's Files, to show full size. */
  OpenedImage: { src: Schema.String },
  /** The file the bot's Files show, or null for its tree: the shell's to keep. */
  ShowedFile: { path: Schema.NullOr(Schema.String) },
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
  /** Whether its Files are open: docked beside the chat, or a phone's sheet. */
  threadsOpen: Schema.Boolean,
  running: Schema.Boolean,
  /** The right sidebar: its width, and whether its edge is being dragged. */
  width: Schema.Number,
  dragging: Schema.Boolean,
  /** The bot's folder and machine, for its Files. */
  folder: Schema.String,
  machine: Schema.NullOr(Schema.String),
  /** The file its Files show: one the bot asked to show (open_file) or the person opened. */
  file: Schema.NullOr(OpenAsk),
  /** What fills the work beside the sidebar: the chat, or the bot's terminal (the `terminal` slot). */
  view: Schema.optionalKey(Schema.Literals(["chat", "terminal"])),
})

const ThreadsFaceModel = Schema.Struct({
  /** Null until chat has listed them. */
  threads: Schema.NullOr(Schema.Array(Thread)),
  error: Schema.NullOr(Schema.String),
  /** A thread's title being changed in the band over it, or null. */
  renaming: Schema.NullOr(Schema.Struct({ id: Schema.String, title: Schema.String })),
  /** Threads being named by the naming model. */
  naming: Schema.Array(Schema.String),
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

/** The 36px band over the conversation and over the threads: a title, and 28px buttons. */
const bandClass = "flex h-menu-item flex-none items-center gap-2 border-b border-line"

/** The thread the URL names; none is the bot's own session. */
export const openThreadOf = (
  threads: ReadonlyArray<Thread>,
  named: string | null,
): Thread | undefined => (named === null ? undefined : threads.find((one) => one.id === named))

/**
 * A bot's chat: its session, or the open thread, fills the area; its Files sit
 * beside it where the main area is wide, in a drawer where it is not. Its
 * threads are listed in the rail.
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
      error: null,
      renaming: null,
      naming: [],
      archiving: null,
      busy: false,
    }).run(ListThreads.make()),
  update: {
    SucceededListThreads: ($, { threads }) => $.evolve({ threads, error: null }),
    FailedListThreads: ($, { reason }) => $.evolve({ error: reason }),
    ClickedRename: ($) => {
      const open = openThreadOf(threadsOf($.model.threads ?? [], $.props.bot, {}), $.props.thread)
      return open
        ? $.evolve({
            renaming: { id: open.id, title: open.title },
            archiving: null,
            error: null,
          })
        : $.model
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
    ClickedNameWithAi: ($) => {
      const id = $.model.renaming?.id
      if (id === undefined) return $.model
      const closed = $.evolve({ renaming: null, error: null })
      return $.model.naming.includes(id)
        ? closed
        : closed.evolve({ naming: (naming) => [...naming, id] }).run(NameThread.make({ id }))
    },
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
    OpenedStream: ($) => $.run(ListThreads.make()),
    SettledAskPane: ($, { ask }) => $.emit(ThreadsFaceEvents.SettledAsk({ ask })),
    SidebarOp: ($, op) =>
      $.emit(ThreadsFaceEvents.SidebarOp({ op: op.op, tab: op.tab, value: op.value })),
    ClickedFileImage: ($, { src }) => $.emit(ThreadsFaceEvents.OpenedImage({ src })),
    ShowedFile: ($, { path }) => $.emit(ThreadsFaceEvents.ShowedFile({ path })),
    ClickedToggleThreads: ($) => $.emit(ThreadsFaceEvents.ToggledThreads()),
  },
  subscriptions: () => [
    Subscription.make("chat", "live", () =>
      chatEvents.pipe(
        Stream.map((event) =>
          event.type === "thread"
            ? ThreadsFaceMessage.ChangedThread({ thread: event.thread })
            : event.type === "hello"
              ? ThreadsFaceMessage.OpenedStream()
              : null,
        ),
        Stream.filter((message) => message !== null),
      ),
    ),
  ],
  view: (h, model) => {
    const { bot, threadsOpen, running } = h.props
    const asks = h.props.asks.filter((ask) => ask.bot === bot)
    const threads = model.threads === null ? [] : threadsOf(model.threads, bot, {})
    const open = openThreadOf(threads, h.props.thread)
    const error =
      model.error !== null &&
      h.p
        .class("chat-error flex-none px-4 py-2 text-13 text-bad")
        .attr("role", "alert")
        .children(model.error)

    const head = (thread: Thread) => {
      if (model.renaming?.id === thread.id) {
        return h.form
          .class("chat-head chat-head-edit", bandClass, "px-4")
          .on("submit", ThreadsFaceMessage.SubmittedRename(), { preventDefault: true })
          .children(
            h.div.class("relative min-w-0 flex-1").children(
              h.input
                .class(fieldClass("pr-9"))
                .attr("aria-label", `New title for ${titleOfThread(thread)}`)
                .attr("maxlength", "120")
                .value(model.renaming.title)
                .on("input", ({ value }) => ThreadsFaceMessage.UpdatedRename({ value })),
              NameWithAi(h, titleOfThread(thread)).on(
                "click",
                ThreadsFaceMessage.ClickedNameWithAi(),
              ),
            ),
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
              ? // The session: one scrolling column, the conversation and the composer docked
                // at its foot (app.css). Reversed, so it opens on the newest message. Its asks
                // are the Inbox's, opened from the header's count, as an agent's are.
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
        // Files beside the chat: from a tablet up, docked while open (the chat
        // narrows, nothing dims); a whole sheet on a phone. The threads are the rail's.
        RightSidebar(h, {
          shown: threadsOpen,
          label: `${bot}'s files`,
          hook: "threads-open",
          tabs: [{ id: "files", label: "Files", icon: "folder" }],
          active: "files",
          width: h.props.width,
          dragging: h.props.dragging,
          picked: () => ThreadsFaceMessage.SidebarOp({ op: "tab", tab: "files", value: 0 }),
          close: ThreadsFaceMessage.ClickedToggleThreads(),
          dragStart: ThreadsFaceMessage.SidebarOp({ op: "start", tab: null, value: 0 }),
          dragTo: (width) => ThreadsFaceMessage.SidebarOp({ op: "drag", tab: null, value: width }),
          dragEnd: ThreadsFaceMessage.SidebarOp({ op: "end", tab: null, value: 0 }),
          reset: ThreadsFaceMessage.SidebarOp({ op: "reset", tab: null, value: 0 }),
          nudge: (by) => ThreadsFaceMessage.SidebarOp({ op: "nudge", tab: null, value: by }),
          content: FilesFace(h, {
            key: `files-${bot}`,
            props: { host: h.props.machine, root: h.props.folder, request: h.props.file },
            onEmit: {
              OpenedImage: ({ src }) => ThreadsFaceMessage.ClickedFileImage({ src }),
              Showed: ({ path }) => ThreadsFaceMessage.ShowedFile({ path }),
            },
          }),
        }),
      )
  },
})
