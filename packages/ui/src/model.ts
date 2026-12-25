import { Schema } from "effect"
import { TextSettings } from "./domain/text.ts"
import { SdkLive } from "./domain/sdk.ts"
import { builtInThemes, Texture, ThemeDef, themeAgentTitle } from "./domain/themes.ts"
import { World } from "./domain/world.ts"
import { AppRoute, JobTab } from "./routes.ts"
import { MenuAt } from "./shell/Menu.ts"
import { DraftFile } from "./now/answerFiles.ts"
import { Pane } from "./domain/pane.ts"
import { AgentDefaultsChange } from "./client.ts"
import { OmpCatalog } from "./domain/session.ts"
import { NeedsMe, PlanSnapshot } from "@throne/protocol"
import { Availability } from "./domain/world.ts"
import { RunSummary } from "./jobs/client.ts"
import { TaskChange } from "./plan/client.ts"

/**
 * An action held for the few seconds its Undo shows, then sent. Until then
 * what it acts on is hidden, as if it were done.
 */
export const Held = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("close"), terminal: Schema.String, title: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("park"), terminal: Schema.String, title: Schema.String }),
])
export type Held = typeof Held.Type

/** A line at the foot of the screen about what just happened, with an undo when there is one. */
export const Notice = Schema.Struct({
  text: Schema.String,
  n: Schema.Number,
  /** The held actions its Undo takes back, by their ids in `held`. */
  undo: Schema.Array(Schema.Number),
  /** An agent the notice can open: "Started <title>" and Open. */
  open: Schema.NullOr(Schema.String),
  /** A dropped ask its Undo brings back, while chat still lets it. */
  reopen: Schema.optionalKey(Schema.String),
  /** A rhythm whose hit today its Undo takes back. */
  unlog: Schema.optionalKey(Schema.String),
  /** A past day's hit just marked (`on`) or taken back: its Undo marks it back the other way. */
  rehit: Schema.optionalKey(
    Schema.Struct({ id: Schema.String, day: Schema.String, on: Schema.Boolean }),
  ),
  /** Tasks just changed from a row, its menu or the bar of picked ones: each one's change back. */
  restoreTasks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, change: TaskChange })),
  ),
  /** A deleted theme its Undo writes back, and the light and dark picks it had. */
  restoreTheme: Schema.optionalKey(
    Schema.Struct({ theme: ThemeDef, light: Schema.String, dark: Schema.String }),
  ),
  error: Schema.Boolean,
})
export type Notice = typeof Notice.Type

/** A toast for a new ask (shell/toasts.ts); `n` tells this showing from any other. */
export const Toast = Schema.Struct({ ask: Schema.String, n: Schema.Number })
export type Toast = typeof Toast.Type

export const Appearance = Schema.Struct({
  mode: Schema.Literals(["system", "light", "dark"]),
  light: Schema.String,
  dark: Schema.String,
  prefs: Schema.Record(
    Schema.String,
    Schema.Struct({
      texture: Texture,
      backdrop: Schema.String,
      dim: Schema.Number,
      /** How opaque the surfaces are with the backdrop across the whole window. */
      surface: Schema.optionalKey(Schema.Number),
    }),
  ),
  /** The backdrop under the whole window, every theme: absent is on. */
  whole: Schema.optionalKey(Schema.Boolean),
  /** The backdrop moves, where it has a loop: absent is on. */
  motion: Schema.optionalKey(Schema.Boolean),
  /** What floats over the page (dialogs, menus, tips, notices) as liquid glass: absent is on. */
  glass: Schema.optionalKey(Schema.Boolean),
  /** Chat and terminal text (domain/text.ts): absent fields are the defaults. */
  text: Schema.optionalKey(TextSettings),
  /** Claude Code's theme: follow (absent) repaints every session as throne's scheme changes; launch sets it as each starts. */
  claude: Schema.optionalKey(Schema.Literals(["follow", "launch"])),
  /** How a chat's reply box sends (domain/sendKey.ts): Enter (absent) or ⌘/Ctrl+Enter. */
  send: Schema.optionalKey(Schema.Literals(["mod-enter", "enter"])),
  /** The person's keys for throne's shortcuts (domain/shortcuts.ts). */
  keys: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** Codex's usage windows in the footer beside Claude Code's: off when absent. */
  codexUsage: Schema.optionalKey(Schema.Boolean),
})
export type Appearance = typeof Appearance.Type

export const defaultAppearance: Appearance = {
  mode: "system",
  light: "ocai",
  dark: "execution-associates",
  prefs: {},
}

/**
 * A file attached to a chat's next message: on its way to the agent's machine
 * (`sent` of `size` bytes so far), landed at `path`, or refused with `error`.
 */
/** A slash command a session takes, as Claude Code lists it. */
export const SessionCommand = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: Schema.String,
})
export type SessionCommand = typeof SessionCommand.Type

export const ChatFile = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  image: Schema.Boolean,
  state: Schema.Literals(["sending", "landed", "failed"]),
  sent: Schema.Number,
  size: Schema.Number,
  path: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
})
export type ChatFile = typeof ChatFile.Type

/** The tasks picked on the page, to act on together, and the one a shift-click ranges from. */
export const TaskPicks = Schema.Struct({
  ids: Schema.Array(Schema.String),
  anchor: Schema.NullOr(Schema.String),
})

/**
 * A small dialog about tasks: a message about one, to the bot or agent
 * carrying it or to Duet; or a due day picked for one or several.
 */
export const TaskDialog = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("message"),
    task: Schema.String,
    /** What it is about, when that is not a task (a rhythm's name). */
    about: Schema.optionalKey(Schema.String),
    /** Duet, or the terminal of the bot or agent carrying it. */
    to: Schema.Literals(["duet", "terminal"]),
    address: Schema.String,
    label: Schema.String,
    text: Schema.String,
    sending: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("due"),
    ids: Schema.Array(Schema.String),
    day: Schema.String,
  }),
])
export type TaskDialog = typeof TaskDialog.Type

/** Where an ask a notification opened shows: Now's carousel (a phone) or the Inbox's (a desk). */
export const OpenAsk = Schema.Struct({
  id: Schema.String,
  in: Schema.Literals(["now", "inbox"]),
})
export type OpenAsk = typeof OpenAsk.Type

export const AppModel = Schema.Struct({
  world: World,
  route: AppRoute,
  /** The clock the elapsed counters read, ticked every second. */
  now: Schema.Number,
  /** Below 860px the rail is a tab bar and a list opens a full-screen view. */
  narrow: Schema.Boolean,
  railOpen: Schema.Boolean,
  /** The page Settings was opened from: the footer's gear goes back to it. */
  beforeSettings: Schema.NullOr(AppRoute),
  /** The page the Library was opened from: the Library's button goes back to it. */
  beforeLibrary: Schema.NullOr(AppRoute),
  /** The tab last open on each job's page: a run's back link returns to it. */
  jobTabs: Schema.Record(Schema.String, Schema.Literals(["overview", ...JobTab.literals])),
  /** Whether the viewport is 1440px or 1248px wide: with the rail open or folded, a main area of 1200px. */
  atLeast1440: Schema.Boolean,
  atLeast1248: Schema.Boolean,
  /** Wider than a tablet: the header's Split puts terminals beside the agent. */
  atLeast1024: Schema.Boolean,
  /** Whether the page is in view; the shared marks are read again only then. */
  visible: Schema.Boolean,
  palette: Schema.Boolean,
  menu: Schema.NullOr(MenuAt),
  menus: Schema.Number,
  /** The agent whose Close waits for a second word, because it has terminals beside it or changes in its worktree. */
  confirm: Schema.NullOr(Schema.String),
  /** The bot whose Delete waits for the dialog's word; `busy` while the server stops and forgets it. */
  deletingBot: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      busy: Schema.Boolean,
      error: Schema.NullOr(Schema.String),
    }),
  ),
  /** The agent being renamed, by id, and the title typed so far. */
  /** A rename under way: in a dialog (the rail's Rename…), or in place in a header's title. */
  renaming: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      draft: Schema.String,
      inline: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  /** The turn of each terminal the person has looked at, as the server last said. */
  seen: Schema.Record(Schema.String, Schema.Number),
  /** Marks on their way to the server; a card they hide comes back if one fails. */
  marking: Schema.Record(Schema.String, Schema.Number),
  /** How many marks this page has made, to tell an older answer from a newer one. */
  marks: Schema.Number,
  /** What is pinned to the sidebar, in the person's order: terminals by address, bots as bot:<name>. Throne's, shared by every device. */
  pins: Schema.Array(Schema.String),
  /** How many pin changes this page has made, so a read from before the last one does not undo it. */
  pinRev: Schema.Number,
  /** Unsent text, by field: `answer:<id>:<q>`, `ask:<id>`. */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** Only one handoff per agent. A conflict keeps both drafts until the person reconciles them. */
  draftTransfers: Schema.Record(Schema.String, Schema.Literals(["pending", "conflict"])),
  /** Files pasted into a draft, by the same key: what its "[Image 1]" stands for. */
  draftFiles: Schema.Record(Schema.String, Schema.Array(DraftFile)),
  /** Chat or Terminal, per agent: what its page shows. */
  agentView: Schema.Record(Schema.String, Schema.Literals(["chat", "terminal"])),
  /** What an agent opens on until it is switched (Settings › Agents). */
  newAgentView: Schema.Literals(["chat", "terminal"]),
  /** Open disclosures in a chat (thinking, tool calls, runs, tasks, the todo dock), by `<agent>:<event>`. */
  chatOpen: Schema.Record(Schema.String, Schema.Boolean),
  /** Files attached to a chat's next message, by agent id, in the order they were added. */
  chatFiles: Schema.Record(Schema.String, Schema.Array(ChatFile)),
  /** The slash commands each session takes, by its terminal's address (the throne mod's word). */
  sessionCommands: Schema.Record(Schema.String, Schema.Array(SessionCommand)),
  /** Visible until the terminal or the queue acknowledges this send. */
  chatSending: Schema.Record(
    Schema.String,
    Schema.Struct({ text: Schema.String, files: Schema.Array(ChatFile) }),
  ),
  /** Agents whose view was just switched here and is still on its way to throne: a poll leaves them be. */
  agentViewSaving: Schema.Record(Schema.String, Schema.Boolean),
  /**
   * Chats scrolled up away from their newest message, by terminal address: how
   * many events they held when the reader left, so the way back can say what is new.
   */
  chatAway: Schema.Record(Schema.String, Schema.Number),
  /** Chats whose last prompt is scrolled out of view, by terminal address: they pin it at their top. */
  promptOutOfView: Schema.Record(Schema.String, Schema.Boolean),
  /** The chat image open full size, by its URL; null when none is. */
  chatImage: Schema.NullOr(Schema.String),
  /** The files whose diffs are unfolded in each agent's Changes, by agent. */
  diffsOpen: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  /** Picks in a dialog of several questions, by `<agent>:<question>`. */
  picks: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  /** Cards answered here whose terminal has not yet moved on: hidden meanwhile, by address and the status they answered. */
  answered: Schema.Record(Schema.String, Schema.String),
  /** Asks answered here, hidden until chat's word on them arrives. */
  answeredAsks: Schema.Record(Schema.String, Schema.Boolean),
  /** The ask last dropped here, until when ⌘Z can bring it back (epoch ms). */
  lastDrop: Schema.NullOr(Schema.Struct({ ask: Schema.String, until: Schema.Number })),
  quietOpen: Schema.Boolean,
  /** Done shows everything it holds, not only the last week's few. */
  doneAll: Schema.Boolean,
  notice: Schema.NullOr(Notice),
  /** New asks raised at the corner of the screen, oldest first. */
  toasts: Schema.Array(Toast),
  /** Actions held for their Undo, by id. */
  held: Schema.Record(Schema.String, Held),
  /** A terminal throne just started or resumed, to open once the fleet lists it. */
  awaiting: Schema.NullOr(Schema.String),
  /**
   * The new-agent dialog: open or not, its kind, a project the opener asked
   * for, and when it opened. `n` counts openings, so each is a fresh one.
   */
  creator: Schema.Struct({
    open: Schema.Boolean,
    kind: Schema.Literals(["git", "scratch", "terminal"]),
    preset: Schema.String,
    n: Schema.Number,
    opened: Schema.Number,
    /** What the server said when it refused, shown in the dialog. */
    problem: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    /** The opener asked for the kind picked last. */
    last: Schema.Boolean,
    /** The picks of the Create on its way, saved as throne's defaults once it starts. */
    picks: Schema.NullOr(AgentDefaultsChange),
    /** The Create on its way had "Go to" off: the dialog stays open for the next one. */
    stay: Schema.Boolean,
    /** How many started from this opening with "Go to" off. */
    made: Schema.Number,
  }),
  /** The kind the new-agent dialog was last created as, for ⌘N's "last". */
  lastKind: Schema.NullOr(Schema.Literals(["git", "scratch", "terminal"])),
  /** The Now card the keyboard is on (j/k move it). */
  focusCard: Schema.Number,
  /** Collapsed commands on cards that the person expanded, by card; `ask-min:<id>` is an ask minimized in its agent's Chat. */
  expanded: Schema.Record(Schema.String, Schema.Boolean),
  /** Rail sections folded away: bots, agents, parked, and `kids:<address>`. Kept by throne. */
  folded: Schema.Record(Schema.String, Schema.Boolean),
  /** The keyboard shortcuts overlay. */
  help: Schema.Boolean,
  /** What the shortcuts dialog's search field holds. */
  helpQuery: Schema.String,
  /** The shortcut awaiting its new keys (Settings › Appearance). */
  recordingShortcut: Schema.NullOr(Schema.String),
  /** The rail's and the Agents page's agents: most urgent first, or by project. Kept by throne. */
  agentOrder: Schema.Literals(["priority", "grouped"]),
  /** Each bot's picture's revision, bumped when it is set or removed here. */
  pictureRev: Schema.Record(Schema.String, Schema.Number),
  /** A session's claude.ai page, by terminal address, when its remote control is on; null when off. */
  remote: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  /** An Agent SDK agent's turn as it streams, by its address (domain/sdk.ts). */
  sdkLive: Schema.Record(Schema.String, SdkLive),
  /**
   * omp's roles and thinking levels on each machine, by machine ("" for this
   * one): read from its config when an omp agent's Chat first shows. Its full
   * model catalog is the picker's own, read when that Chat shows.
   */
  ompCatalogs: Schema.optionalKey(Schema.Record(Schema.String, OmpCatalog)),
  /** Whether throne's kept UI state has been read once (seeding it from this browser if empty). */
  uiStateRead: Schema.Boolean,
  /** The tooltip that shows, by its id: one at a time. */
  tip: Schema.NullOr(Schema.String),
  /** The Inbox carousel, opened from the sidebar: one waiting thing at a time, at `focusCard`. */
  inbox: Schema.Boolean,
  /**
   * The ask a notification opened the page at (`/now?ask=…`), until the
   * Inbox's cards are known: then its card is focused, in Now's carousel or
   * in the Inbox's, as `in` says.
   */
  openAsk: Schema.NullOr(OpenAsk),
  /** The next meeting's details, opened from Now. */
  meetingOpen: Schema.Boolean,
  /**
   * Each page's one pane, by an agent's id or `bot:<name>`: where its side area
   * sits, the agent's share, the side area's tabs and the one shown, the file
   * its Files show. Read once from throne as the page loads; each change kept there.
   */
  panes: Schema.Record(Schema.String, Pane),
  /** The pane of an agent's page that last held focus, by terminal address: what ⌘⇧Enter expands. */
  focusedPane: Schema.NullOr(Schema.String),
  /**
   * A pinned row pressed for a drag: where the press began and the pointer is
   * now, whether it has moved far enough to be a drag (a press that never does
   * is a click), and the rows' boxes, measured as it began.
   */
  pinDrag: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      startY: Schema.Number,
      y: Schema.Number,
      active: Schema.Boolean,
      rows: Schema.Array(
        Schema.Struct({ name: Schema.String, top: Schema.Number, height: Schema.Number }),
      ),
    }),
  ),
  /** Where a dragged tab would land: before or after the tab it is over, on that page. */
  tabDrop: Schema.NullOr(
    Schema.Struct({ page: Schema.String, onto: Schema.String, after: Schema.Boolean }),
  ),
  /** A divider being dragged, and the box it divides, measured when the drag began. */
  drag: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      horizontal: Schema.Boolean,
      left: Schema.Number,
      top: Schema.Number,
      width: Schema.Number,
      height: Schema.Number,
    }),
  ),
  /**
   * Appearance: System, Light or Dark; the theme for each scheme; per theme,
   * its texture, backdrop and dim. The server keeps it (`/api/appearance`,
   * owed); until it does it lives in this page's memory, never localStorage.
   */
  appearance: Appearance,
  /** Whether the server stores the appearance: unknown until it answers. */
  appearanceStored: Schema.Literals(["unknown", "present", "absent"]),
  /** What the device's own scheme is now. */
  systemDark: Schema.Boolean,
  /** Themes the person imported or duplicated; kept with the appearance. */
  customThemes: Schema.Array(ThemeDef),
  /** The folder the person's own themes are files in (~/.config/throne/themes). */
  themesDir: Schema.String,
  /** Files there that are not themes, with what is wrong with each. */
  themeProblems: Schema.Array(
    Schema.Struct({ file: Schema.String, problems: Schema.Array(Schema.String) }),
  ),
  /** The texture images for the active theme, as blob URLs, and what they were drawn for. */
  fx: Schema.Struct({ key: Schema.String, glow: Schema.String, grain: Schema.String }),
  /** The theme whose card Settings › Appearance has open, and the custom one being edited. */
  themeCard: Schema.String,
  editingTheme: Schema.NullOr(Schema.String),
  /** The editor's tab, and the theme as it was when the editor opened (Revert). */
  themeEditorTab: Schema.Literals(["general", "interface", "shape", "terminal", "claude", "type"]),
  /** By hand (the fields beside the preview) or with the agent (its chat beside the preview). */
  themeEditorMode: Schema.Literals(["hand", "agent"]),
  themeOriginal: Schema.NullOr(ThemeDef),
  /**
   * The editor's History: each step of the theme being edited, by whom (the
   * person here, or a change from outside: an agent writing its file), oldest
   * first. Any step can be gone back to.
   */
  themeHistory: Schema.Array(
    Schema.Struct({
      who: Schema.Literals(["you", "outside"]),
      label: Schema.String,
      at: Schema.Number,
      theme: ThemeDef,
    }),
  ),
  /** The theme editor's preview: which screen, on what device, beside the theme as it opened or not. */
  themePreview: Schema.Struct({
    screen: Schema.Literals(["home", "chat", "settings", "terminal", "claude"]),
    device: Schema.Literals(["desktop", "phone"]),
    compare: Schema.Boolean,
    /** Where the panel is too narrow for three columns: the preview or the agent beside the fields. */
    side: Schema.Literals(["preview", "agent"]),
  }),
  /** The agent beside each theme's editor, by theme id: its address once started, or "starting". */
  themeAgents: Schema.Record(Schema.String, Schema.String),
  /** The themes this page saved lately, as files: their echo from the folder is not news. */
  themeEchoes: Schema.Array(Schema.String),
  importProblems: Schema.Array(Schema.String),
  /** Plan's snapshot, every lens cut from it; null until read. */
  plan: Schema.NullOr(PlanSnapshot),
  /** Whether throne answers for Plan: unknown until it does, absent on one with no /api/plan. */
  planState: Availability,
  /** What Now draws below the asks: the work only the person can do, what is slipping. */
  needsMe: Schema.NullOr(NeedsMe),
  /**
   * Jobs as the rail marks them: the runs going or waiting, and how many
   * failed in the last day. Null until throne has answered.
   */
  jobRuns: Schema.NullOr(Schema.Struct({ live: Schema.Array(RunSummary), failed: Schema.Number })),
  /** The task whose sheet is open over the page, by id. */
  sheet: Schema.NullOr(Schema.String),
  /** The New task box (⌘E): open or not, the text it opened with, and `n` for a fresh one each time. */
  capture: Schema.Struct({ open: Schema.Boolean, text: Schema.String, n: Schema.Number }),
  /** Counts notices and held actions, so each gets a fresh id. */
  made: Schema.Number,
  /** Tasks picked on the page on screen. */
  taskPicks: TaskPicks,
  /** Tasks whose ring was just pressed: drawn done for a moment before throne is told. */
  completing: Schema.Array(Schema.String),
  taskDialog: Schema.NullOr(TaskDialog),
  /** A rhythm's Edit… chosen from its menu: Plan opens its form in place, then says so. */
  rhythmEdit: Schema.NullOr(Schema.Struct({ id: Schema.String, n: Schema.Number })),
})
export type AppModel = typeof AppModel.Type

export const draftOf = (model: AppModel, key: string): string => model.drafts[key] ?? ""

/** The files pasted into a draft. */
export const draftFilesOf = (model: AppModel, key: string): ReadonlyArray<DraftFile> =>
  model.draftFiles[key] ?? []

export const allThemes = (model: AppModel): ReadonlyArray<ThemeDef> => [
  ...builtInThemes,
  ...model.customThemes,
]

export const themeById = (model: AppModel, id: string): ThemeDef =>
  allThemes(model).find((theme) => theme.id === id) ?? builtInThemes[0]!

/** The theme on screen: the mode's, with System following the device. */
export const activeTheme = (model: AppModel): ThemeDef => {
  const a = model.appearance
  const dark = a.mode === "dark" || (a.mode === "system" && model.systemDark)
  return themeById(model, dark ? a.dark : a.light)
}

/** A theme's texture, backdrop and dim: the person's choice, else the theme's defaults. */
export const prefsOf = (model: AppModel, theme: ThemeDef) =>
  model.appearance.prefs[theme.id] ?? {
    texture: theme.texture,
    backdrop: theme.backdrop,
    dim: theme.dim,
  }

/**
 * What an agent's page shows: the person's choice, else Chat for a Claude
 * Code agent whose transcript the server can read, and Terminal otherwise.
 */
export const viewOf = (
  model: AppModel,
  terminal: {
    readonly name: string | null
    readonly address: string
    readonly program: string | null
    readonly labels: Readonly<Record<string, string>>
  },
): "chat" | "terminal" =>
  // A phone shows an agent only as its Chat: a terminal does not work well there.
  model.narrow && terminal.labels["throne.kind"] !== "terminal" && agentLike(terminal)
    ? "chat"
    : (model.agentView[terminal.name ?? terminal.address.replaceAll("/", "~")] ??
      // An API-credits agent opens on its Chat everywhere: its terminal is a plain render.
      (isSdkAgent(terminal) ||
      // A phone opens a Claude Code or omp agent on its Chat; a desktop on what Settings › Agents says.
      ((model.narrow || model.newAgentView === "chat") &&
        chatPrograms.has(terminal.program ?? "") &&
        terminal.labels["throne.kind"] !== "terminal" &&
        model.world.transcripts[terminal.address]?.state !== "absent")
        ? "chat"
        : "terminal"))

/** Where a bot's Chat or Terminal pick is kept: beside the agents' views, under a key no agent id has. */
export const botViewKey = (name: string) => `bot:${name}`

/** The tab a bot opens on: its last pick of Chat or Terminal, and Chat on a phone or before any pick. */
export const botViewOf = (model: AppModel, name: string): "chat" | "terminal" =>
  !model.narrow && model.agentView[botViewKey(name)] === "terminal" ? "terminal" : "chat"

/** The programs whose conversation throne reads as a chat: Claude Code, and omp (its session read as Claude Code's). */
export const chatPrograms: ReadonlySet<string> = new Set(["claude", "omp"])

/** An agent, not a plain terminal: claude or omp in it, or throne started it as one (its shell after counts). */
const agentLike = (terminal: {
  readonly program: string | null
  readonly labels: Readonly<Record<string, string>>
}) =>
  chatPrograms.has(terminal.program ?? "") ||
  terminal.labels["throne.kind"] === "agent" ||
  isSdkAgent(terminal)

/** An agent on the Claude Agent SDK, billed to the API credits: its runner, not `claude`, is its program. */
export const isSdkAgent = (terminal: { readonly labels: Readonly<Record<string, string>> }) =>
  terminal.labels["throne.sdk"] !== undefined

/**
 * An agent whose reply streams into its Chat: an SDK agent, Claude Code throne
 * started through its tap, or omp started through throne's stream.
 */
export const streamsLive = (terminal: { readonly labels: Readonly<Record<string, string>> }) =>
  isSdkAgent(terminal) ||
  terminal.labels["throne.tap"] === "1" ||
  terminal.labels["throne.ompStream"] === "1"

/** A terminal whose conversation throne can read as a chat: `claude`, `omp`, or an SDK agent. */
export const hasClaudeSession = (terminal: {
  readonly program: string | null
  readonly labels: Readonly<Record<string, string>>
}) => chatPrograms.has(terminal.program ?? "") || isSdkAgent(terminal)

/** What the person has seen: the server's marks, and the ones still on their way. */
export const seenOf = (model: AppModel): Readonly<Record<string, number>> => ({
  ...model.seen,
  ...model.marking,
})

/** The terminals hidden while an action on them is held for its Undo. */
export const heldTerminals = (model: AppModel): ReadonlySet<string> =>
  new Set(Object.values(model.held).map((held) => held.terminal))

/**
 * The world as the screen shows it: terminals whose close or park is held
 * are gone already, cards answered here are gone until the terminal moves
 * on, and asks answered here are gone until chat says so. A terminal's
 * status is herdr-core's as it is: one answered here stays blocked until
 * herdr-core says otherwise, and is only left out of the Inbox meanwhile.
 */
export const shownWorld = (model: AppModel): World => {
  const hidden = heldTerminals(model)
  const world = model.world
  const answered = model.answered
  const terminals = world.terminals.filter((terminal) => !hidden.has(terminal.address))
  const answering = terminals
    .filter((terminal) => {
      const said = answered[terminal.address]
      return (
        said !== undefined && terminal.status?.state === "blocked" && statusKey(terminal) === said
      )
    })
    .map((terminal) => terminal.address)
  const shown: World = {
    ...world,
    terminals,
    ...(answering.length > 0 ? { answering } : {}),
    // An agent being archived or closed takes its asks with it at once, as
    // throne will once the Undo runs out.
    asks: world.asks.filter(
      (ask) =>
        model.answeredAsks[ask.id] !== true &&
        (ask.agent === undefined || !hidden.has(ask.agent.address)),
    ),
  }
  return shown
}

/** What a blocked terminal's dialog is, to tell when it has moved on. */
export const statusKey = (terminal: {
  readonly status: { readonly kind: string | null; readonly msg: string | null } | null
}): string => `${terminal.status?.kind ?? ""}:${terminal.status?.msg ?? ""}`

/**
 * The agent beside the open theme editor: the one this page started for the
 * theme, else a live one titled for it (started before a reload, or on another
 * device). Undefined while none is, or while it starts.
 */
export const themeAgentOf = (model: AppModel) => {
  const id = model.editingTheme
  if (id === null) return undefined
  const started = model.themeAgents[id]
  return model.world.terminals.find(
    (one) =>
      one.live &&
      ((started !== undefined && one.address === started) || one.title === themeAgentTitle(id)),
  )
}
