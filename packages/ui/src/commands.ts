// The app's requests, each a Command whose answer is a message. Reads put
// what the server holds into the world; changes answer with a line for the
// notice. Every one goes through client.ts.
import { Command, Component } from "@effect/ui"
import { Fleet } from "@throne/protocol"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  pageUrl,
  sendToPage,
  postPageEvent,
  pageStateResult,
  pageStateChange,
  queuePageState,
} from "./agent/page-bridge.ts"
import { request } from "./api.ts"
import * as client from "./client.ts"
import { drawGlow, drawGrain } from "./domain/character.ts"
import { openOptionLink } from "./domain/chat.ts"
import { PaneKept } from "./domain/pane.ts"
import { ClaudeEfforts, TapMeta } from "./domain/session.ts"
import { fileTheme, ThemeDef } from "./domain/themes.ts"
import { AppMessage } from "./messages.ts"
import { Appearance } from "./model.ts"
import { notePlanRevision } from "./plan/client.ts"

const message = (text: string, error = false) => AppMessage.Answered({ text, error })

export const LoadSeen = Command.make(
  "app/LoadSeen",
  { args: { marks: Schema.Number, pinRev: Schema.optionalKey(Schema.Number) } },
  ({ marks, pinRev = 0 }) =>
    Effect.promise(async () => {
      // The pins are the person's other marks on terminals, read with these.
      const [read, pins] = await Promise.all([client.loadSeen(), client.loadPins()])
      return read.ok
        ? AppMessage.LoadedSeen({
            marks,
            seen: read.value,
            ...(pins.ok ? { pins: pins.value, pinRev } : {}),
          })
        : Component.noop
    }),
)

/** Pins a terminal or a bot (its key, bot:<name>) to the sidebar, or unpins it, for every device. */
export const SavePin = Command.make(
  "app/SavePin",
  { args: { key: Schema.String, pinned: Schema.Boolean, rev: Schema.Number } },
  ({ key, pinned, rev }) =>
    Effect.promise(async () => {
      const read = key.startsWith("bot:")
        ? await client.pinBot(key.slice(4), pinned)
        : await client.pinTerminal(key, pinned)
      return read.ok
        ? AppMessage.SavedPins({ rev, pins: read.value })
        : AppMessage.FailedPin({ rev, reason: read.reason })
    }),
)

/** Tells the server the person has looked at a terminal's turn. */
export const MarkSeen = Command.make(
  "app/MarkSeen",
  { args: { terminal: Schema.String, turn: Schema.Number } },
  ({ terminal, turn }) =>
    Effect.promise(async () => {
      const read = await client.markSeen(terminal, turn)
      return read.ok
        ? AppMessage.MarkedSeen({ terminal, turn, seen: read.value })
        : AppMessage.FailedMarkSeen({ terminal, turn })
    }),
)

export const LoadBots = Command.make("app/LoadBots", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadBots()
    return read.ok ? AppMessage.LoadedBots({ bots: read.value }) : Component.noop
  }),
)

/** Keeps the order the person put the pins in, on the server, so every device lists them so. */
export const SavePinOrder = Command.make(
  "app/SavePinOrder",
  { args: { pins: Schema.Array(Schema.String), rev: Schema.Number } },
  ({ pins, rev }) =>
    Effect.promise(async () => {
      const read = await client.reorderPins(pins)
      return read.ok
        ? AppMessage.SavedPins({ rev, pins: read.value })
        : AppMessage.FailedPin({ rev, reason: read.reason })
    }),
)

export const LoadParked = Command.make("app/LoadParked", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadParked()
    return read.ok ? AppMessage.LoadedParked({ parked: read.value }) : Component.noop
  }),
)

export const LoadProjects = Command.make("app/LoadProjects", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadProjects()
    return read.ok ? AppMessage.LoadedProjects({ projects: read.value }) : Component.noop
  }),
)

export const LoadModels = Command.make("app/LoadModels", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadModels()
    return read.ok ? AppMessage.LoadedModels({ models: read.value }) : Component.noop
  }),
)

export const LoadProviders = Command.make("app/LoadProviders", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadProviders()
    return read.ok ? AppMessage.LoadedProviders({ providers: read.value }) : Component.noop
  }),
)

export const LoadMachines = Command.make("app/LoadMachines", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadMachines()
    return read.ok ? AppMessage.LoadedMachines({ machines: read.value }) : Component.noop
  }),
)

export const LoadChanges = Command.make(
  "app/LoadChanges",
  { args: { address: Schema.String } },
  ({ address }) =>
    Effect.promise(async () => {
      const read = await client.loadChanges(address)
      return read.ok ? AppMessage.LoadedChanges({ address, changes: read.value }) : Component.noop
    }),
)

export const LoadUsage = Command.make("app/LoadUsage", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadUsage()
    return read.ok
      ? AppMessage.LoadedUsage({
          usage: read.value.providers,
          ...(read.value.host ? { host: read.value.host } : {}),
        })
      : AppMessage.LostUsage({ absent: read.absent })
  }),
)

/** The next meeting on the calendar throne is set up with (calendar.ts on the server). */
export const LoadMeeting = Command.make("app/LoadMeeting", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadMeeting()
    return read.ok
      ? AppMessage.LoadedMeeting({ meeting: read.value })
      : AppMessage.LostMeeting({ absent: read.absent })
  }),
)

/** The asks chat holds open. A throne with no chat answers 404: no asks, and nothing to say. */
export const LoadAsks = Command.make("app/LoadAsks", { args: { rev: Schema.Number } }, ({ rev }) =>
  Effect.promise(async () => {
    const read = await client.loadAsks()
    return read.ok
      ? AppMessage.LoadedAsks({
          rev,
          asks: read.value.open,
          ...(read.value.closed === undefined ? {} : { closed: read.value.closed }),
          now: Date.now(),
        })
      : AppMessage.LostAsks({ absent: read.absent })
  }),
)

const AppearanceAnswer = Schema.Struct({
  appearance: Appearance,
  /** Theme files (ThemeFile and the file each is in); read one by one, so one bad file costs only itself. */
  themes: Schema.optional(Schema.Array(Schema.Unknown)),
  themesDir: Schema.optional(Schema.String),
  themeProblems: Schema.optional(
    Schema.Array(Schema.Struct({ file: Schema.String, problems: Schema.Array(Schema.String) })),
  ),
})
const decodeAppearance = Schema.decodeUnknownSync(AppearanceAnswer)

/**
 * OWED: `GET /api/appearance` answers `{appearance, themes}`: the mode, the
 * theme per scheme, each theme's texture/backdrop/dim, and the person's own
 * themes. Until the server has it, the appearance lives in this page.
 */
export const LoadAppearance = Command.make("app/LoadAppearance", {}, () =>
  Effect.promise(async () => {
    const answer = await client.request("GET", "/api/appearance")
    if (!answer.ok) return AppMessage.LostAppearance({ absent: answer.status === 404 })
    try {
      const read = decodeAppearance(answer.body)
      return AppMessage.LoadedAppearance({
        appearance: read.appearance,
        themes: (read.themes ?? []).flatMap((raw) => {
          const theme = fileTheme(raw)
          return theme ? [theme] : []
        }),
        themesDir: read.themesDir ?? "~/.config/throne/themes",
        themeProblems: read.themeProblems ?? [],
      })
    } catch {
      return AppMessage.LostAppearance({ absent: false })
    }
  }),
)

/** Deletes a person's own theme: its file in the themes folder goes. */
export const DeleteThemeFile = Command.make(
  "app/DeleteThemeFile",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await client.request("DELETE", `/api/themes/${encodeURIComponent(id)}`)
      return answer.ok ? Component.noop : message(`Theme not deleted: ${answer.reason}`, true)
    }),
)

/** `PUT /api/appearance {appearance, themes}`: each theme the page changed is written to its file. */
export const SaveAppearance = Command.make(
  "app/SaveAppearance",
  { args: { appearance: Appearance, themes: Schema.Array(ThemeDef) } },
  ({ appearance, themes }) =>
    Effect.promise(async () => {
      const answer = await client.request("PUT", "/api/appearance", { appearance, themes })
      return answer.ok ? Component.noop : message(`Appearance not saved: ${answer.reason}`, true)
    }),
)

/**
 * The appearance saved, then usage read again: the server answers Codex's
 * windows only once the appearance it keeps asks for them.
 */
export const SaveAppearanceThenUsage = Command.make(
  "app/SaveAppearanceThenUsage",
  { args: { appearance: Appearance, themes: Schema.Array(ThemeDef) } },
  ({ appearance, themes }) =>
    Effect.promise(async () => {
      const answer = await client.request("PUT", "/api/appearance", { appearance, themes })
      if (!answer.ok) return message(`Appearance not saved: ${answer.reason}`, true)
      const read = await client.loadUsage()
      return read.ok
        ? AppMessage.LoadedUsage({
            usage: read.value.providers,
            ...(read.value.host ? { host: read.value.host } : {}),
          })
        : AppMessage.LostUsage({ absent: read.absent })
    }),
)

export const LoadTranscript = Command.make(
  "app/LoadTranscript",
  { args: { address: Schema.String, after: Schema.String } },
  ({ address, after }) =>
    Effect.promise(async () => {
      const read = await client.loadTranscript(address, after)
      return read.ok
        ? AppMessage.LoadedTranscript({
            address,
            records: read.value.records,
            cursor: read.value.cursor,
            from: after,
            older: read.value.older ?? null,
          })
        : AppMessage.LostTranscript({ address, absent: read.absent })
    }),
)

/**
 * A chat back to its newest message: smoothly, unless the reader asked for less
 * motion. Its scroller runs bottom up, so the newest is at the top of its range.
 */
export const ScrollChatToLatest = Command.make(
  "app/ScrollChatToLatest",
  { args: { address: Schema.String } },
  ({ address }) =>
    Effect.sync(() => {
      const node = document.querySelector<HTMLElement>(
        `.chat-scroll[data-chat="${CSS.escape(address)}"]`,
      )
      const scroller = node
      const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
      scroller?.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" })
      return Component.noop
    }),
)

/** A chat scrolled to its last prompt, which its pinned strip names. */
export const ScrollChatToPrompt = Command.make(
  "app/ScrollChatToPrompt",
  { args: { address: Schema.String } },
  ({ address }) =>
    Effect.sync(() => {
      const node = document.querySelector<HTMLElement>(
        `.chat-scroll[data-chat="${CSS.escape(address)}"]`,
      )
      const prompts = node?.querySelectorAll<HTMLElement>(".chat-user")
      const last = prompts?.[prompts.length - 1]
      const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
      last?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" })
      return Component.noop
    }),
)

/** The page before what a chat shows: it was scrolled to its top. */
export const LoadOlderTranscript = Command.make(
  "app/LoadOlderTranscript",
  { args: { address: Schema.String, before: Schema.String } },
  ({ address, before }) =>
    Effect.promise(async () => {
      const read = await client.loadOlderTranscript(address, before)
      return AppMessage.LoadedOlderTranscript({
        address,
        before,
        records: read.ok ? read.value.records : [],
        older: read.ok ? (read.value.older ?? null) : before,
        failed: !read.ok,
      })
    }),
)

// `chat` names the chat whose box the words came from, and `restore` is what
// was in it: a send throne refuses puts them back, so nothing typed is lost.
const ChatOrigin = { chat: Schema.NullOr(Schema.String), restore: Schema.String }

const accepted = (chat: string | null) =>
  chat === null ? Component.noop : AppMessage.AcceptedChat({ id: chat })

const refused = (chat: string | null, restore: string, reason: string) =>
  chat === null
    ? message(reason, true)
    : AppMessage.NotSentChat({ id: chat, text: restore, reason })

const queueChat = async (terminal: string, text: string, chat: string | null, restore: string) => {
  const done = await client.queueToTerminal(terminal, text)
  return done.ok ? accepted(chat) : refused(chat, restore, `Not queued: ${done.reason}`)
}

export const SendToTerminal = Command.make(
  "app/SendToTerminal",
  {
    args: {
      terminal: Schema.String,
      text: Schema.String,
      after: Schema.optionalKey(Schema.String),
      ...ChatOrigin,
    },
  },
  ({ terminal, text, chat, restore, after }) =>
    Effect.promise(async () => {
      // A new turn can start without changing herdr-core's working status.
      // If the log moved since the last poll, let the server check it afresh.
      if (after !== undefined) {
        const latest = await client.loadTranscript(terminal, after)
        if (!latest.ok || latest.value.cursor !== after)
          return queueChat(terminal, text, chat, restore)
      }
      const done = await client.sendToTerminal(terminal, text, chat !== null)
      if (done.ok) {
        // Typed, but the Enter did not start a turn: the words sit in its prompt
        // unsent, and only its terminal shows them. Say so.
        const started = (done.value as { started?: unknown } | null)?.started
        return started === false
          ? refused(chat, restore, "Not submitted. Check the terminal prompt before trying again.")
          : accepted(chat)
      }
      return refused(
        chat,
        restore,
        done.absent
          ? "Sending from the chat is not available yet: type it in the terminal."
          : `Not sent: ${done.reason}`,
      )
    }),
)

export const QueueToTerminal = Command.make(
  "app/QueueToTerminal",
  { args: { terminal: Schema.String, text: Schema.String, ...ChatOrigin } },
  ({ terminal, text, chat, restore }) =>
    Effect.promise(() => queueChat(terminal, text, chat, restore)),
)

/** Takes a queued message back; Edit puts its text in the chat's box, Remove drops it. */
export const UnqueueFromTerminal = Command.make(
  "app/UnqueueFromTerminal",
  {
    args: {
      id: Schema.String,
      terminal: Schema.String,
      queued: Schema.String,
      edit: Schema.Boolean,
    },
  },
  ({ id, terminal, queued, edit }) =>
    Effect.promise(async () => {
      const done = await client.unqueueFromTerminal(terminal, queued)
      if (!done.ok) return message(`The agent already has it: ${done.reason}`, true)
      const text = (done.value as { text?: unknown } | null)?.text
      return edit && typeof text === "string"
        ? AppMessage.UnqueuedChat({ id, text })
        : Component.noop
    }),
)

export const InterruptTerminal = Command.make(
  "app/InterruptTerminal",
  { args: { terminal: Schema.String } },
  ({ terminal }) =>
    Effect.promise(async () => {
      const done = await client.interruptTerminal(terminal)
      if (done.ok) return Component.noop
      return message(
        done.absent
          ? "Interrupting from the chat is not available yet: press Esc in the terminal."
          : `Not interrupted: ${done.reason}`,
        true,
      )
    }),
)

// ---------------------------------------------------------------- actions

export const AnswerQuestion = Command.make(
  "app/AnswerQuestion",
  { args: { terminal: Schema.String, choice: Schema.Number, expect: Schema.String } },
  ({ terminal, choice, expect }) =>
    Effect.promise(async () => {
      const done = await client.answerQuestion(terminal, choice, expect)
      return done.ok ? Component.noop : AppMessage.FailedAnswer({ terminal, reason: done.reason })
    }),
)

export const AnswerQuestionText = Command.make(
  "app/AnswerQuestionText",
  { args: { terminal: Schema.String, text: Schema.String, expect: Schema.String } },
  ({ terminal, text, expect }) =>
    Effect.promise(async () => {
      const done = await client.answerQuestionText(terminal, text, expect)
      return done.ok ? Component.noop : AppMessage.FailedAnswer({ terminal, reason: done.reason })
    }),
)

export const AnswerQuestions = Command.make(
  "app/AnswerQuestions",
  {
    args: {
      terminal: Schema.String,
      answers: Schema.Array(Schema.Array(Schema.String)),
      expect: Schema.String,
    },
  },
  ({ terminal, answers, expect }) =>
    Effect.promise(async () => {
      const done = await client.answerQuestions(terminal, answers, expect)
      return done.ok ? Component.noop : AppMessage.FailedAnswer({ terminal, reason: done.reason })
    }),
)

export const AnswerPermission = Command.make(
  "app/AnswerPermission",
  { args: { terminal: Schema.String, allow: Schema.Boolean, expect: Schema.String } },
  ({ terminal, allow, expect }) =>
    Effect.promise(async () => {
      const done = await client.answerPermission(terminal, allow, expect)
      return done.ok ? Component.noop : AppMessage.FailedAnswer({ terminal, reason: done.reason })
    }),
)

export const PressDialogKey = Command.make(
  "app/PressDialogKey",
  {
    args: {
      terminal: Schema.String,
      key: Schema.Literals(["enter", "esc"]),
      expect: Schema.String,
    },
  },
  ({ terminal, key, expect }) =>
    Effect.promise(async () => {
      const done = await client.pressDialogKey(terminal, key, expect)
      return done.ok ? Component.noop : AppMessage.FailedAnswer({ terminal, reason: done.reason })
    }),
)

export const TrustFolder = Command.make(
  "app/TrustFolder",
  { args: { terminal: Schema.String } },
  ({ terminal }) =>
    Effect.promise(async () => {
      const done = await client.trustFolder(terminal)
      return done.ok ? Component.noop : AppMessage.FailedAnswer({ terminal, reason: done.reason })
    }),
)

/** Waits out a held action's Undo. */
export const Hold = Command.make(
  "app/Hold",
  { args: { id: Schema.Number, ms: Schema.Number } },
  ({ id, ms }) => Effect.sleep(ms).pipe(Effect.as(AppMessage.ElapsedHold({ id }))),
)

export const CloseTerminal = Command.make(
  "app/CloseTerminal",
  { args: { id: Schema.Number, terminal: Schema.String, title: Schema.String } },
  ({ id, terminal, title }) =>
    Effect.promise(async () => {
      const done = await client.closeTerminal(terminal)
      return done.ok
        ? AppMessage.ClosedTerminal({ title, kept: done.value.kept })
        : AppMessage.FailedHeld({ id, reason: `Could not close ${title}: ${done.reason}` })
    }),
)

export const RenameParked = Command.make(
  "app/RenameParked",
  { args: { id: Schema.Number, title: Schema.String } },
  ({ id, title }) =>
    Effect.promise(async () => {
      const done = await client.renameParked(id, title)
      return done.ok
        ? AppMessage.RenamedParked()
        : AppMessage.Noticed({ text: `Could not rename: ${done.reason}` })
    }),
)

/** The rename field's AI button: the naming model titles a running agent or terminal. */
export const NameTerminal = Command.make(
  "app/NameTerminal",
  { args: { terminal: Schema.String } },
  ({ terminal }) =>
    Effect.promise(async () => {
      const done = await client.nameTerminal(terminal)
      const title = done.ok ? (done.value as { readonly title?: unknown }).title : undefined
      return done.ok
        ? AppMessage.Noticed({ text: typeof title === "string" ? `Named ${title}` : "Named" })
        : AppMessage.Noticed({ text: `Could not name it: ${done.reason}` })
    }),
)

/** The same for a done agent, from the conversation throne kept. */
export const NameParked = Command.make(
  "app/NameParked",
  { args: { id: Schema.Number } },
  ({ id }) =>
    Effect.promise(async () => {
      const done = await client.nameParked(id)
      return done.ok
        ? AppMessage.RenamedParked()
        : AppMessage.Noticed({ text: `Could not name it: ${done.reason}` })
    }),
)

export const RenameTerminal = Command.make(
  "app/RenameTerminal",
  { args: { terminal: Schema.String, title: Schema.String } },
  ({ terminal, title }) =>
    Effect.promise(async () => {
      const done = await client.renameTerminal(terminal, title)
      return done.ok
        ? AppMessage.Noticed({ text: title === "" ? "Title reset" : `Renamed to ${title}` })
        : AppMessage.Noticed({ text: `Could not rename: ${done.reason}` })
    }),
)

export const ParkTerminal = Command.make(
  "app/ParkTerminal",
  { args: { id: Schema.Number, terminal: Schema.String, title: Schema.String } },
  ({ id, terminal, title }) =>
    Effect.promise(async () => {
      const done = await client.parkTerminal(terminal)
      return done.ok
        ? AppMessage.ParkedTerminal()
        : AppMessage.FailedHeld({ id, reason: `Could not mark ${title} done: ${done.reason}` })
    }),
)

export const ResumeParked = Command.make(
  "app/ResumeParked",
  { args: { id: Schema.Number, title: Schema.String, message: Schema.String } },
  ({ id, title, message: first }) =>
    Effect.promise(async () => {
      const read = await client.resumeParked(id, first)
      return read.ok
        ? AppMessage.Resumed({ address: read.value, title })
        : message(`Could not resume ${title}: ${read.reason}`, true)
    }),
)

export const ResumeAgent = Command.make(
  "app/ResumeAgent",
  { args: { address: Schema.String, title: Schema.String } },
  ({ address, title }) =>
    Effect.promise(async () => {
      const read = await client.resumeAgent(address)
      return read.ok
        ? AppMessage.Resumed({ address: read.value, title })
        : message(`Could not resume ${title}: ${read.reason}`, true)
    }),
)

export const RestartAgent = Command.make(
  "app/RestartAgent",
  { args: { address: Schema.String, title: Schema.String, open: Schema.Boolean } },
  ({ address, title, open }) =>
    Effect.promise(async () => {
      const read = await client.restartAgent(address)
      return read.ok
        ? AppMessage.Started({ address: read.value, title, open })
        : message(`Could not restart ${title}: ${read.reason}`, true)
    }),
)

export const ForgetParked = Command.make(
  "app/ForgetParked",
  { args: { id: Schema.Number, title: Schema.String } },
  ({ id, title }) =>
    Effect.promise(async () => {
      const done = await client.forgetParked(id)
      return done.ok
        ? message(`Forgot ${title}.`)
        : message(`Could not forget ${title}: ${done.reason}`, true)
    }),
)

export const StartAgent = Command.make(
  "app/StartAgent",
  {
    args: {
      cwd: Schema.String,
      prompt: Schema.String,
      worktree: Schema.Boolean,
      title: Schema.String,
      machine: Schema.NullOr(Schema.String),
      profile: Schema.NullOr(Schema.String),
      branch: Schema.NullOr(Schema.String),
      base: Schema.NullOr(Schema.String),
      /** Fast-forward the local branch it starts from to its upstream first. */
      updateBase: Schema.Boolean,
      scratch: Schema.Boolean,
      /** What it runs, and its model and thinking effort (empty: the harness's own). */
      harness: Schema.Literals(["claude", "omp", "claude-sdk"]),
      model: Schema.String,
      effort: Schema.String,
      /** omp's model preset; empty for none. */
      preset: Schema.String,
      planMode: Schema.Boolean,
      archiveWhenFinished: Schema.Boolean,
      autoTitle: Schema.NullOr(Schema.Boolean),
      /** Whether title names it on the server; else it is only shown here and the server names it. */
      named: Schema.Boolean,
      /** The scheme this screen shows: Claude Code paints its session for it. */
      scheme: Schema.Literals(["light", "dark"]),
      /** This browser's id: reported scheme changes repaint only the agents it launched. */
      screen: Schema.String,
      extraArgs: Schema.String,
      attachments: Schema.Array(Schema.String),
    },
  },
  ({
    harness,
    model,
    effort,
    preset,
    updateBase,
    planMode,
    archiveWhenFinished,
    autoTitle,
    named,
    extraArgs,
    attachments,
    ...args
  }) =>
    Effect.promise(async () => {
      // A title sent is a name: the server then never names it from its prompt.
      const { title, ...rest } = args
      const read = await client.startAgent({
        ...rest,
        ...(named && title !== "" ? { title } : {}),
        scheme: args.scheme,
        checkout: args.worktree ? "worktree" : "none",
        // Every harness takes its model and thinking effort; empty is its own default.
        ...(harness !== "claude" ? { harness } : {}),
        ...(model.trim() === "" ? {} : { model: model.trim() }),
        ...(effort === "" ? {} : { effort }),
        ...(preset === "" ? {} : { preset }),
        ...(updateBase ? { updateBase } : {}),
        ...(planMode ? { planMode } : {}),
        ...(archiveWhenFinished ? { archiveWhenFinished } : {}),
        ...(autoTitle === null ? {} : { autoTitle }),
        ...(extraArgs === "" ? {} : { extraArgs }),
        ...(attachments.length === 0 ? {} : { attachments }),
      })
      return read.ok
        ? AppMessage.Started({ address: read.value.address, title: args.title, open: false })
        : AppMessage.FailedStart({ reason: read.reason })
    }),
)

/** Forks an agent's session into a new agent nested under it, then opens that one. */
export const ForkAgent = Command.make(
  "app/ForkAgent",
  { args: { address: Schema.String, title: Schema.String } },
  ({ address, title }) =>
    Effect.promise(async () => {
      const read = await client.forkAgent(address)
      return read.ok
        ? AppMessage.Started({ address: read.value.address, title: `Fork of ${title}`, open: true })
        : message(`Could not fork ${title}: ${read.reason}`, true)
    }),
)

export const StartTerminal = Command.make(
  "app/StartTerminal",
  {
    args: {
      cwd: Schema.String,
      command: Schema.String,
      title: Schema.String,
      machine: Schema.NullOr(Schema.String),
      parent: Schema.NullOr(Schema.String),
    },
  },
  (args) =>
    Effect.promise(async () => {
      const read = await client.startTerminal(args)
      if (read.ok)
        return AppMessage.Started({
          address: read.value.address,
          title: args.title,
          open: args.parent === null,
          ...(args.parent === null ? {} : { parent: args.parent }),
        })
      return args.parent === null
        ? AppMessage.FailedStart({ reason: read.reason })
        : message(
            read.absent
              ? "Splits are not available yet: the server cannot start a terminal beside an agent."
              : `Could not split: ${read.reason}`,
            true,
          )
    }),
)

export const BotAction = Command.make(
  "app/BotAction",
  { args: { name: Schema.String, action: Schema.Literals(["start", "stop", "restart"]) } },
  ({ name, action }) =>
    Effect.promise(async () => {
      if (action === "restart") {
        const restarted = await client.request(
          "POST",
          `/api/bots/${encodeURIComponent(name)}/restart`,
        )
        if (!restarted.ok && restarted.status === 404) {
          const stopped = await client.stopBot(name)
          if (!stopped.ok) return message(`Could not restart ${name}: ${stopped.reason}`, true)
          const started = await client.startBot(name)
          return started.ok
            ? message(`Restarting ${name}.`)
            : message(`Could not start ${name}: ${started.reason}`, true)
        }
        return restarted.ok
          ? message(`Restarting ${name}.`)
          : message(`Could not restart ${name}: ${restarted.reason}`, true)
      }
      const done = action === "start" ? await client.startBot(name) : await client.stopBot(name)
      if (!done.ok) return message(`Could not ${action} ${name}: ${done.reason}`, true)
      return message(
        action === "start"
          ? `Starting ${name}.`
          : `Stopped ${name}. Throne leaves it alone until you start it.`,
      )
    }),
)

/** A down card's Dismiss: this outage out of the Inbox and off the devices. */
export const DismissBotAlert = Command.make(
  "app/DismissBotAlert",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const done = await client.request("POST", `/api/bots/${encodeURIComponent(name)}/dismiss`)
      return done.ok
        ? AppMessage.ChangedBot()
        : message(`Could not dismiss ${name}'s outage: ${done.reason}`, true)
    }),
)

/** The one dialog's Delete: throne stops the bot if it runs, then forgets it. */
export const DeleteBot = Command.make(
  "app/DeleteBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const done = await client.deleteBot(name)
      return AppMessage.DeletedBot({ name, reason: done.ok ? null : done.reason })
    }),
)

/** An ask option's link, opened from a key press (a tap follows the card's own link). */
export const OpenOptionLink = Command.make(
  "app/OpenOptionLink",
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.sync(() => {
      openOptionLink({ id: "", label: "", url })
      return Component.noop
    }),
)

export const AnswerAsk = Command.make(
  "app/AnswerAsk",
  {
    args: {
      id: Schema.String,
      choice: Schema.NullOr(Schema.String),
      other: Schema.NullOr(Schema.String),
    },
  },
  ({ id, choice, other }) =>
    Effect.promise(async () => {
      const read = await client.answerAsk(id, choice !== null ? { choice } : { other: other ?? "" })
      return read.ok
        ? AppMessage.SettledAsk({ ask: read.value })
        : AppMessage.FailedAsk({ ask: id, reason: read.reason })
    }),
)

/** Answers every question of an agent's dialog of several at once. */
export const AnswerAsks = Command.make(
  "app/AnswerAsks",
  {
    args: {
      answers: Schema.Array(
        Schema.Struct({
          ask: Schema.String,
          choice: Schema.NullOr(Schema.String),
          other: Schema.NullOr(Schema.String),
        }),
      ),
    },
  },
  ({ answers }) =>
    Effect.promise(async () => {
      const read = await client.answerAsks(
        answers.map((one) =>
          one.choice !== null
            ? { ask: one.ask, choice: one.choice }
            : { ask: one.ask, other: one.other ?? "" },
        ),
      )
      return read.ok
        ? AppMessage.SettledAsks({ asks: read.value })
        : AppMessage.FailedAsks({ asks: answers.map((one) => one.ask), reason: read.reason })
    }),
)

/** Dismisses an ask without answering it; chat tells the bot only once its undo window is over. */
export const DropAskNow = Command.make("app/DropAsk", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const read = await client.dropAsk(id)
    return read.ok
      ? AppMessage.SettledDrop({ ask: read.value })
      : AppMessage.FailedAsk({ ask: id, reason: read.reason })
  }),
)

/** Brings back a dropped ask, while chat still allows it. */
export const ReopenAskNow = Command.make(
  "app/ReopenAsk",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const read = await client.reopenAsk(id)
      return read.ok
        ? AppMessage.SettledAsk({ ask: read.value })
        : AppMessage.Answered({ text: `Not brought back: ${read.reason}`, error: true })
    }),
)

// ------------------------------------------------------------ the browser

/** Draws the active theme's texture: the glow pools and the grain tile, as blob URLs for CSS. */
export const RenderTexture = Command.make(
  "app/RenderTexture",
  {
    args: {
      key: Schema.String,
      a: Schema.String,
      b: Schema.String,
      c: Schema.String,
      light: Schema.Boolean,
      k: Schema.Number,
    },
  },
  ({ key, a, b, c, light, k }) =>
    Effect.promise(async () => {
      try {
        const [glow, grain] = await Promise.all([drawGlow(a, b, c, light, k), drawGrain(light, k)])
        return AppMessage.TexturesDrawn({ key, glow, grain })
      } catch {
        // No canvas here (a test's DOM): the theme stays flat.
        return Component.noop
      }
    }),
)

/** Reads an imported theme's file. */
export const ReadThemeFile = Command.make(
  "app/ReadThemeFile",
  { args: { file: Schema.instanceOf(File) } },
  ({ file }) =>
    Effect.promise(async () =>
      AppMessage.LaterThemeFileRead({ text: await file.text().catch(() => "") }),
    ),
)

const decodeFleet = Schema.decodeUnknownSync(Fleet)

/** How long the fleet stream may be down before the page says so. */
const fleetGrace = 6000

/**
 * The server's fleet, whole on every change, for as long as it is read, and
 * null once the stream has been down for longer than a reconnect takes. The
 * browser reopens a dropped stream by itself; one the server refused
 * outright is opened again after a pause.
 */
export const fleetChanges: Stream.Stream<Fleet | null> = Stream.callback<Fleet | null>(
  Effect.fnUntraced(function* (changes) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        let source: EventSource | undefined
        let again: ReturnType<typeof setTimeout> | undefined
        let down: ReturnType<typeof setTimeout> | undefined
        const open = () => {
          const next = new EventSource("/api/fleet")
          next.onmessage = (event) => {
            clearTimeout(down)
            down = undefined
            try {
              const raw: unknown = JSON.parse(event.data)
              notePlanRevision((raw as { readonly planRevision?: unknown } | null)?.planRevision)
              Queue.offerUnsafe(changes, decodeFleet(raw))
            } catch {
              // A frame that does not decode is skipped; the next one is whole.
            }
          }
          next.onerror = () => {
            down ??= setTimeout(() => Queue.offerUnsafe(changes, null), fleetGrace)
            if (next.readyState !== EventSource.CLOSED) return
            next.close()
            again = setTimeout(open, 2000)
          }
          source = next
        }
        open()
        return () => {
          clearTimeout(again)
          clearTimeout(down)
          source?.close()
        }
      }),
      (close) => Effect.sync(close),
    )
  }),
)

/** Where this browser kept how the agents are listed, before throne kept it: read once, to seed throne's. */
export const agentOrderKey = "throne.agent-order"

const UiState = Schema.Struct({
  folded: Schema.Record(Schema.String, Schema.Boolean),
  agentOrder: Schema.optionalKey(Schema.Literals(["priority", "grouped"])),
  agentView: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Literals(["chat", "terminal"])),
  ),
  newAgentView: Schema.optionalKey(Schema.Literals(["chat", "terminal"])),
  panes: Schema.optionalKey(Schema.Record(Schema.String, PaneKept)),
})
const decodeUiState = Schema.decodeUnknownSync(UiState)

/** The UI's state throne keeps: the folded sidebar sections and how the agents are listed. */
export const LoadUiState = Command.make("app/LoadUiState", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/ui-state")
    if (!answer.ok) return Component.noop
    try {
      const state = decodeUiState(answer.body)
      return AppMessage.LoadedUiState({
        folded: state.folded,
        agentOrder: state.agentOrder ?? null,
        agentView: state.agentView ?? {},
        ...(state.newAgentView ? { newAgentView: state.newAgentView } : {}),
        ...(state.panes ? { panes: state.panes } : {}),
      })
    } catch {
      return Component.noop
    }
  }),
)

/** Changes it, a field at a time; the last write wins, and every tab reads it within seconds. */
export const SaveUiState = Command.make(
  "app/SaveUiState",
  {
    args: {
      folded: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
      agentOrder: Schema.optionalKey(Schema.Literals(["priority", "grouped"])),
    },
  },
  (change) =>
    Effect.promise(async () => {
      const answer = await request("PATCH", "/api/ui-state", change)
      return answer.ok
        ? Component.noop
        : AppMessage.Noticed({ text: `The sidebar's state was not kept: ${answer.reason}` })
    }),
)

/**
 * One page's pane (an agent's by its id, a bot's by `bot:<name>`): the fields
 * that changed; a null one is forgotten (its default again).
 */
export const SavePane = Command.make(
  "app/SavePane",
  {
    args: {
      page: Schema.String,
      change: Schema.Struct({
        orientation: Schema.optionalKey(Schema.NullOr(Schema.Literals(["beside", "below"]))),
        size: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        tabs: Schema.optionalKey(Schema.Array(Schema.String)),
        selected: Schema.optionalKey(Schema.NullOr(Schema.String)),
        hidden: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        filesView: Schema.optionalKey(Schema.NullOr(Schema.Literals(["tree", "changes"]))),
        /** The file its Files show; null when they are back on the tree. */
        file: Schema.optionalKey(
          Schema.NullOr(Schema.Struct({ path: Schema.String, line: Schema.NullOr(Schema.Number) })),
        ),
      }),
    },
  },
  ({ page, change }) =>
    Effect.promise(async () => {
      const answer = await request("PATCH", "/api/ui-state", { panes: { [page]: change } })
      return answer.ok
        ? Component.noop
        : AppMessage.Noticed({ text: `This page's layout was not kept: ${answer.reason}` })
    }),
)

export const AccessPageState = Command.make(
  "app/AccessPageState",
  {
    args: {
      page: Schema.String,
      id: Schema.String,
      frame: Schema.String,
      requestId: Schema.Union([Schema.Number, Schema.String]),
      body: Schema.String,
    },
  },
  (input) =>
    Effect.promise(async () => {
      await queuePageState(
        input.frame,
        async () => {
          const answer = await request(
            "POST",
            `${pageUrl(input.page, input.id)}/state`,
            JSON.parse(input.body),
          )
          pageStateResult(
            input,
            answer.ok
              ? { ...(answer.body as object), ok: true }
              : { ok: false, error: answer.reason },
          )
        },
        () => pageStateResult(input, { ok: false, error: "Page state is busy. Try again." }),
      )
      return Component.noop
    }),
)
const changeFields = {
  load: Schema.optionalKey(Schema.Boolean),
  page: Schema.String,
  id: Schema.String,
  scope: Schema.String,
  key: Schema.String,
  value: Schema.optionalKey(Schema.Unknown),
  rev: Schema.Number,
  by: Schema.String,
  origin: Schema.optionalKey(Schema.String),
}
const decodeChange = Schema.decodeUnknownSync(Schema.Struct(changeFields))
export const DeliverPageChange = Command.make(
  "app/DeliverPageChange",
  { args: changeFields },
  (change) =>
    Effect.promise(async () => {
      await pageStateChange(change, async () => {
        const answer = await request("POST", `${pageUrl(change.page, change.id)}/state`, {
          op: "get",
          scope: change.scope,
          key: change.key,
        })
        return answer.ok ? (answer.body as { rev: number; value?: unknown }) : undefined
      })
      return Component.noop
    }),
)

export const PostPageEvent = Command.make(
  "app/PostPageEvent",
  {
    args: {
      page: Schema.String,
      id: Schema.String,
      body: Schema.String,
      eventId: Schema.optionalKey(Schema.String),
    },
  },
  (input) =>
    Effect.promise(async () => {
      await postPageEvent(input)
      return Component.noop
    }),
)

const pageMessage = {
  page: Schema.String,
  id: Schema.String,
  data: Schema.Unknown,
  receipt: Schema.String,
}
const decodePageMessage = Schema.decodeUnknownSync(Schema.Struct(pageMessage))
export const DeliverPageMessage = Command.make(
  "app/DeliverPageMessage",
  { args: pageMessage },
  ({ page, id, data, receipt }) =>
    Effect.promise(async () => {
      const frames = sendToPage(page, id, data)
      await request("POST", `${pageUrl(page, id)}/receipt`, { receipt, frames })
      return Component.noop
    }),
)

const OpenAskWire = Schema.Struct({
  seq: Schema.Number,
  path: Schema.String,
  host: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.Number),
  terminal: Schema.NullOr(Schema.String),
  page: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      openedAt: Schema.optionalKey(Schema.Number),
      url: Schema.optionalKey(Schema.String),
    }),
  ),
})
const decodeOpenAsk = Schema.decodeUnknownSync(OpenAskWire)

/** Files agents ask to show (open_file), as they come, for as long as the page listens. */
export const openFileAsks: Stream.Stream<
  ReturnType<
    | typeof AppMessage.AskedOpenFile
    | typeof AppMessage.ReceivedPageMessage
    | typeof AppMessage.ReceivedPageChange
  >
> = Stream.callback(
  Effect.fnUntraced(function* (asks) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        let source: EventSource
        let again: ReturnType<typeof setTimeout> | undefined
        const open = () => {
          source = new EventSource("/api/files/opened")
          source.onerror = () => {
            // EventSource retries dropped connections, but not a refused stream.
            if (source.readyState === EventSource.CLOSED) again = setTimeout(open, 2000)
          }
          source.addEventListener("page-message", onPageMessage)
          source.onmessage = onOpen
        }
        const onPageMessage = (event: MessageEvent) => {
          try {
            const payload = JSON.parse(event.data)
            Queue.offerUnsafe(
              asks,
              payload.type === "state.change"
                ? AppMessage.ReceivedPageChange(decodeChange(payload))
                : AppMessage.ReceivedPageMessage(decodePageMessage(payload)),
            )
          } catch {
            // Ignore an invalid message without interrupting the stream.
          }
        }
        const onOpen = (event: MessageEvent) => {
          try {
            Queue.offerUnsafe(asks, AppMessage.AskedOpenFile(decodeOpenAsk(JSON.parse(event.data))))
          } catch {
            // One that does not decode is skipped.
          }
        }
        open()
        return () => {
          clearTimeout(again)
          source.close()
        }
      }),
      (close) => Effect.sync(close),
    )
  }),
)

export const ExchangeDraft = Command.make(
  "app/ExchangeDraft",
  {
    args: {
      id: Schema.String,
      terminal: Schema.String,
      original: Schema.String,
      action: Schema.Literals(["read", "clear", "write"]),
      cursor: Schema.optionalKey(Schema.Number),
    },
  },
  ({ id, terminal, original, action, cursor }) =>
    Effect.promise(async () => {
      const field = () =>
        document.querySelector<HTMLTextAreaElement>(`[data-chat-draft="${CSS.escape(id)}"]`)
      const result = await client.editorDraft(
        terminal,
        action === "read"
          ? undefined
          : action === "clear"
            ? { expected: original, text: "", cursor: 0 }
            : { expected: "", text: original, cursor: field()?.selectionStart ?? original.length },
      )
      if (action === "clear" && cursor !== undefined) {
        requestAnimationFrame(() => {
          const input = field()
          if (input?.value === original) input.setSelectionRange(cursor, cursor)
        })
      }
      return AppMessage.ExchangedDraft({
        id,
        terminal,
        original,
        action,
        ...(result.ok ? result.value : { status: "unavailable" as const, text: "", cursor: 0 }),
      })
    }),
)

/** One agent's Chat or Terminal, kept by throne for every reload and device. */
export const SaveAgentView = Command.make(
  "app/SaveAgentView",
  { args: { id: Schema.String, view: Schema.Literals(["chat", "terminal"]) } },
  ({ id, view }) =>
    Effect.promise(async () => {
      const answer = await request("PATCH", "/api/ui-state", { agentView: { [id]: view } })
      return AppMessage.SavedAgentView({ id, ok: answer.ok })
    }),
)

/** Saves what a Create picked as throne's defaults, for every browser's next dialog. */
export const SaveAgentDefaults = Command.make(
  "app/SaveAgentDefaults",
  { args: { change: client.AgentDefaultsChange } },
  ({ change }) =>
    Effect.promise(async () => {
      const saved = await client.saveAgentDefaults(change)
      return saved.ok || saved.absent
        ? Component.noop
        : AppMessage.Noticed({ text: `The dialog's defaults were not saved: ${saved.reason}` })
    }),
)

/** A session's claude.ai page, when its remote control is on: `GET /api/terminals/:address/remote`. */
export const LoadRemote = Command.make(
  "app/LoadRemote",
  { args: { address: Schema.String } },
  ({ address }) =>
    Effect.promise(async () => {
      const answer = await request("GET", `/api/terminals/${encodeURIComponent(address)}/remote`)
      if (!answer.ok) return Component.noop
      const url = (answer.body as { url?: unknown }).url
      return AppMessage.LoadedRemote({
        address,
        url: typeof url === "string" && url.startsWith("https://claude.ai/") ? url : null,
      })
    }),
)

/** Every live agent's and bot's claude.ai page at once: `GET /api/terminals/remote`. */
export const LoadRemotes = Command.make("app/LoadRemotes", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/terminals/remote")
    if (!answer.ok) return Component.noop
    const remote = (answer.body as { remote?: unknown }).remote
    if (remote === null || typeof remote !== "object") return Component.noop
    return AppMessage.LoadedRemotes({
      remote: Object.fromEntries(
        Object.entries(remote).map(([address, url]) => [
          address,
          typeof url === "string" && url.startsWith("https://claude.ai/") ? url : null,
        ]),
      ),
    })
  }),
)

/** An Agent SDK agent's messages since `after`, partial ones included (read_sdk_stream). */
export const LoadSdkStream = Command.make(
  "app/LoadSdkStream",
  { args: { address: Schema.String, after: Schema.Number } },
  ({ address, after }) =>
    Effect.promise(async () => {
      const answer = await request(
        "GET",
        `/api/terminals/${encodeURIComponent(address)}/stream?after=${after}`,
      )
      if (!answer.ok) return Component.noop
      const body = answer.body as {
        events?: ReadonlyArray<unknown>
        next?: number
        busy?: boolean
        error?: string | null
        session?: string | null
        prompt?: string | null
        meta?: unknown
        efforts?: unknown
      }
      const meta = Schema.decodeUnknownOption(TapMeta)(body.meta)
      const efforts = Schema.decodeUnknownOption(ClaudeEfforts)(body.efforts)
      return AppMessage.LoadedSdkStream({
        session: typeof body.session === "string" ? body.session : null,
        prompt: typeof body.prompt === "string" ? body.prompt : null,
        meta: meta._tag === "Some" ? meta.value : null,
        efforts: efforts._tag === "Some" ? efforts.value : null,
        address,
        from: after,
        next: typeof body.next === "number" ? body.next : after,
        events: body.events ?? [],
        busy: body.busy === true,
        error: typeof body.error === "string" ? body.error : null,
      })
    }),
)

/**
 * Puts text on the clipboard; answers with a notice either way. Where the
 * clipboard is refused (no secure context, no permission) the notice points at
 * the read-only JSON box beside the button, to select and copy by hand.
 */
export const CopyText = Command.make(
  "app/CopyText",
  { args: { text: Schema.String, done: Schema.String, fallback: Schema.String } },
  ({ text, done, fallback }) =>
    Effect.promise(async () => {
      try {
        if (!globalThis.navigator?.clipboard) throw new Error("no clipboard")
        await globalThis.navigator.clipboard.writeText(text)
        return message(done)
      } catch {
        return message(fallback, true)
      }
    }),
)

/** How long a landing waits for its page to draw an input before it gives up. */
const landingWaitMs = 8000

/** An input that can take the keys: drawn, and not switched off. */
const typable = (node: HTMLTextAreaElement | null): node is HTMLTextAreaElement =>
  node !== null && !node.disabled && node.getClientRects().length > 0

/**
 * Puts the keys in the input of the page marked data-landing=`key` (an agent's
 * id, or bot:<name>) once it is drawn: its chat's composer, else its terminal,
 * the main one before a split's; given a child's address, that child's
 * terminal (its pane marked data-pane). The page draws after the route changes and a
 * terminal opens after that, so it looks each frame for a while.
 */
export const FocusLanding = Command.make(
  "app/FocusLanding",
  {
    args: {
      key: Schema.String,
      pane: Schema.NullOr(Schema.String),
      composer: Schema.optionalKey(Schema.Boolean),
    },
  },
  ({ key, pane, composer }) =>
    Effect.promise(
      () =>
        new Promise<typeof Component.noop>((resolve) => {
          const until = performance.now() + landingWaitMs
          let held = false
          const look = () => {
            const page = document.querySelector<HTMLElement>(`[data-landing="${CSS.escape(key)}"]`)
            const input = page
              ? composer
                ? page.querySelector<HTMLTextAreaElement>("textarea.compose-field")
                : pane !== null
                  ? [
                      page.querySelector<HTMLTextAreaElement>(
                        `[data-pane="${CSS.escape(pane)}"] .xterm-helper-textarea`,
                      ),
                    ].find(typable)
                  : [
                      ...page.querySelectorAll<HTMLTextAreaElement>("textarea.compose-field"),
                      ...page.querySelectorAll<HTMLTextAreaElement>(
                        ".split-main .xterm-helper-textarea",
                      ),
                      ...page.querySelectorAll<HTMLTextAreaElement>(".xterm-helper-textarea"),
                    ].find(typable)
              : undefined
            // In another of the page's fields by now (a rename, a search): the
            // keys stay where they are. A field on the page left
            // behind does not count, as the palette hands focus back to it.
            const active = document.activeElement
            const typing =
              active instanceof HTMLElement &&
              active !== input &&
              page?.contains(active) === true &&
              (active.matches("input, textarea, select") || active.isContentEditable)
            const closing = document.querySelector(".modal-popup") !== null
            if (typing && !closing) return resolve(Component.noop)
            // The palette hands focus back to where it was as it closes, so the
            // keys go in once it has gone, and again until they stay.
            if (input && !closing && (!composer || typable(input))) {
              if (document.activeElement === input && held) return resolve(Component.noop)
              input.focus({ preventScroll: true })
              held = document.activeElement === input
            }
            if (performance.now() > until) return resolve(Component.noop)
            requestAnimationFrame(look)
          }
          requestAnimationFrame(look)
        }),
    ),
)

/**
 * The themes folder, live (`/api/themes/stream`): every theme again whenever
 * a file in it changes, an agent's at the theme editor's side included.
 */
export const themeChanges: Stream.Stream<ReturnType<typeof AppMessage.ThemesChanged>> =
  Stream.callback(
    Effect.fnUntraced(function* (changes) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const source = new EventSource("/api/themes/stream")
          source.onmessage = (event) => {
            try {
              const read = JSON.parse(event.data) as {
                themes?: ReadonlyArray<unknown>
                themeProblems?: ReadonlyArray<{ file: string; problems: ReadonlyArray<string> }>
              }
              Queue.offerUnsafe(
                changes,
                AppMessage.ThemesChanged({
                  themes: (read.themes ?? []).flatMap((raw) => {
                    const theme = fileTheme(raw)
                    return theme ? [theme] : []
                  }),
                  themeProblems: read.themeProblems ?? [],
                }),
              )
            } catch {
              // One that does not read is skipped; the next change brings all again.
            }
          }
          return () => source.close()
        }),
        (close) => Effect.sync(close),
      )
    }),
  )

/** A computed CSS colour (rgb(), rgba() or color(srgb …)) as its 0-255 channels and alpha. */
const channels = (css: string): [number, number, number, number] | undefined => {
  const srgb = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/.exec(css)
  if (srgb)
    return [
      Number(srgb[1]) * 255,
      Number(srgb[2]) * 255,
      Number(srgb[3]) * 255,
      srgb[4] === undefined ? 1 : Number(srgb[4]),
    ]
  const rgb = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(css)
  return rgb
    ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])]
    : undefined
}

/**
 * The theme colour under a click in the editor's preview: the text's colour
 * where the click is on text, else the nearest ground behind it, matched to
 * the nearest of the theme's roles. A colour throne mixes from two of them
 * finds the closer; one that is nowhere near any says so.
 */
export const PickThemeColour = Command.make(
  "app/PickThemeColour",
  { args: { x: Schema.Number, y: Schema.Number, roles: Schema.String } },
  ({ x, y, roles }) =>
    Effect.sync(() => {
      const list = JSON.parse(roles) as ReadonlyArray<{
        part: "ui" | "ansi" | "claude"
        key: string
        hex: string
      }>
      const under = document
        .elementsFromPoint(x, y)
        .find(
          (one) =>
            !one.classList.contains("theme-preview-pick") &&
            one.closest(".theme-preview-screen") !== null,
        )
      if (!under) return Component.noop
      const onText = [...under.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
      )
      let colour: [number, number, number, number] | undefined
      if (onText) colour = channels(getComputedStyle(under).color)
      for (let at: Element | null = under; !colour && at; at = at.parentElement) {
        const ground = channels(getComputedStyle(at).backgroundColor)
        if (ground && ground[3] > 0.05) colour = ground
        if (at.classList.contains("theme-preview-screen")) break
      }
      if (!colour) return Component.noop
      const [r, g, b] = colour
      let best: { part: "ui" | "ansi" | "claude"; key: string; d: number } | undefined
      for (const one of list) {
        const n = Number.parseInt(one.hex.slice(1), 16)
        const d = (((n >> 16) & 255) - r) ** 2 + (((n >> 8) & 255) - g) ** 2 + ((n & 255) - b) ** 2
        if (!best || d < best.d) best = { part: one.part, key: one.key, d }
      }
      return best && best.d < 48 * 48 * 3
        ? AppMessage.PickedThemeRole({ part: best.part, key: best.key })
        : message("That colour is mixed from the theme's; pick a plainer spot.")
    }),
)

/** Puts a theme editor field in view and focuses it, once the editor has drawn it. */
export const FocusThemeField = Command.make(
  "app/FocusThemeField",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      await new Promise((done) => setTimeout(done, 60))
      const field = document.getElementById(id)
      field?.scrollIntoView({ block: "center", behavior: "smooth" })
      field?.focus({ preventScroll: true })
      return Component.noop
    }),
)

/** Starts the agent beside a theme's editor: Claude Code in a scratch folder, told how to edit the theme. */
export const StartThemeAgent = Command.make(
  "app/StartThemeAgent",
  {
    args: {
      id: Schema.String,
      title: Schema.String,
      prompt: Schema.String,
      scheme: Schema.Literals(["light", "dark"]),
    },
  },
  ({ id, title, prompt, scheme }) =>
    Effect.promise(async () => {
      const read = await client.startAgent({
        cwd: `theme-${id}`,
        scratch: true,
        checkout: "none",
        title,
        autoTitle: false,
        prompt,
        scheme,
      })
      return read.ok
        ? AppMessage.ThemeAgentStarted({ id, address: read.value.address, reason: null })
        : AppMessage.ThemeAgentStarted({ id, address: null, reason: read.reason })
    }),
)

/** A theme card's menu (its right click, its ⋯): what was picked, as the message that does it. */
export const ThemeMenuChoice = Command.make(
  "app/ThemeMenuChoice",
  { args: { id: Schema.String, choice: Schema.String } },
  ({ id, choice }) =>
    Effect.sync(() =>
      choice === "use"
        ? AppMessage.SelectedThemeCard({ id })
        : choice === "edit"
          ? AppMessage.OpenedThemeEditor({ id })
          : choice === "duplicate"
            ? AppMessage.DuplicatedTheme({ id })
            : choice === "copy"
              ? AppMessage.CopiedTheme({ what: "theme", id })
              : choice === "delete"
                ? AppMessage.DeletedTheme({ id })
                : Component.noop,
    ),
)
