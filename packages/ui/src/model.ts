import { Schema } from "effect"
import { TextSettings } from "./domain/text.ts"
import { SdkLive } from "./domain/sdk.ts"
import { builtInThemes, Texture, ThemeDef, themeAgentTitle } from "./domain/themes.ts"
import { World } from "./domain/world.ts"
import { waiting } from "./domain/fleet.ts"
import { AppRoute } from "./routes.ts"
import { MenuAt } from "./shell/Menu.ts"
import { DraftFile } from "./now/answerFiles.ts"
import { AgentDefaultsChange } from "./client.ts"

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
  /** What floats over the page (dialogs, menus, tips, notices) as liquid glass: absent is on. */
  glass: Schema.optionalKey(Schema.Boolean),
  /** Chat and terminal text (domain/text.ts): absent fields are the defaults. */
  text: Schema.optionalKey(TextSettings),
  /** Claude Code's theme: follow (absent) repaints every session as lasso's scheme changes; launch sets it as each starts. */
  claude: Schema.optionalKey(Schema.Literals(["follow", "launch"])),
  /** How a chat's reply box sends (domain/sendKey.ts): Enter (absent) or ⌘/Ctrl+Enter. */
  send: Schema.optionalKey(Schema.Literals(["mod-enter", "enter"])),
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

export const AppModel = Schema.Struct({
  world: World,
  route: AppRoute,
  /** The clock the elapsed counters read, ticked every second. */
  now: Schema.Number,
  /** Below 860px the rail is a tab bar and a list opens a full-screen view. */
  narrow: Schema.Boolean,
  railOpen: Schema.Boolean,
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
  /** What is pinned to the sidebar, in the person's order: terminals by address, bots as bot:<name>. Lasso's, shared by every device. */
  pins: Schema.Array(Schema.String),
  /** How many pin changes this page has made, so a read from before the last one does not undo it. */
  pinRev: Schema.Number,
  /** Unsent text, by field: `answer:<id>:<q>`, `ask:<id>`. */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** Files pasted into a draft, by the same key: what its "[Image 1]" stands for. */
  draftFiles: Schema.Record(Schema.String, Schema.Array(DraftFile)),
  /** Chat or Terminal, per agent: what its page shows. */
  agentView: Schema.Record(Schema.String, Schema.Literals(["chat", "terminal"])),
  /** Open disclosures in a chat (thinking, tool calls, runs, tasks, the todo dock), by `<agent>:<event>`. */
  chatOpen: Schema.Record(Schema.String, Schema.Boolean),
  /** Files attached to a chat's next message, by agent id, in the order they were added. */
  chatFiles: Schema.Record(Schema.String, Schema.Array(ChatFile)),
  /** Agents whose view was just switched here and is still on its way to lasso: a poll leaves them be. */
  agentViewSaving: Schema.Record(Schema.String, Schema.Boolean),
  /** The right sidebar beside an agent or a bot: its width, the same on every page. */
  sidebar: Schema.Struct({
    width: Schema.Number,
  }),
  /**
   * Each page's own sidebar, by an agent's id or `bot:<name>`: open, its tab,
   * the file its Files show. One page's never moves another's.
   */
  sidebars: Schema.Record(
    Schema.String,
    Schema.Struct({
      open: Schema.optionalKey(Schema.Boolean),
      tab: Schema.optionalKey(Schema.Literals(["files", "threads", "changes"])),
      file: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            seq: Schema.Number,
            path: Schema.String,
            line: Schema.NullOr(Schema.Number),
          }),
        ),
      ),
    }),
  ),
  /** On a phone the sidebar is a sheet over the page, shown only when asked for, and not kept. */
  sidebarPhone: Schema.Boolean,
  /** Its edge being dragged: the width is the page's until it is let go and kept. */
  sidebarDrag: Schema.Boolean,
  /** A change of it not yet kept by lasso: a read of lasso's state does not undo it. */
  sidebarSaving: Schema.Boolean,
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
  /** Now's Threads shows every open thread, not only the newest few. */
  threadsAll: Schema.Boolean,
  notice: Schema.NullOr(Notice),
  /** New asks raised at the corner of the screen, oldest first. */
  toasts: Schema.Array(Toast),
  /** Actions held for their Undo, by id. */
  held: Schema.Record(Schema.String, Held),
  /** A terminal lasso just started or resumed, to open once the fleet lists it. */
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
    /** The picks of the Create on its way, saved as lasso's defaults once it starts. */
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
  /** Collapsed commands on cards that the person expanded, by card. */
  expanded: Schema.Record(Schema.String, Schema.Boolean),
  /** The threads drawer, where the main area is too narrow for the sidebar. */
  threadsOpen: Schema.Boolean,
  /** Rail sections folded away: bots, agents, parked, and `kids:<address>`; `bot-threads:<name>` is a bot's threads shown. Kept by lasso. */
  folded: Schema.Record(Schema.String, Schema.Boolean),
  /** The keyboard shortcuts overlay. */
  help: Schema.Boolean,
  /** What the shortcuts dialog's search field holds. */
  helpQuery: Schema.String,
  /** The rail's and the Agents page's agents: most urgent first, or by project. Kept by lasso. */
  agentOrder: Schema.Literals(["priority", "grouped"]),
  /** Each bot's picture's revision, bumped when it is set or removed here. */
  pictureRev: Schema.Record(Schema.String, Schema.Number),
  /** A session's claude.ai page, by terminal address, when its remote control is on; null when off. */
  remote: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  /** An Agent SDK agent's turn as it streams, by its address (domain/sdk.ts). */
  sdkLive: Schema.Record(Schema.String, SdkLive),
  /** Whether lasso's kept UI state has been read once (seeding it from this browser if empty). */
  uiStateRead: Schema.Boolean,
  /** The tooltip that shows, by its id: one at a time. */
  tip: Schema.NullOr(Schema.String),
  /** The Inbox carousel, opened from the footer: one waiting thing at a time, at `focusCard`. */
  inbox: Schema.Boolean,
  /** The next meeting's details, opened from Now. */
  meetingOpen: Schema.Boolean,
  /** What the Inbox and Now's cards show: asks with one label, or one asker's; null for all. */
  inboxFilter: Schema.NullOr(
    Schema.Struct({
      label: Schema.optionalKey(Schema.String),
      asker: Schema.optionalKey(Schema.String),
    }),
  ),
  /**
   * How each agent's splits are arranged, by agent id: the agent's share of
   * the width or height, the child tab on top of a stack, and on a phone
   * which pane shows.
   */
  splits: Schema.Record(
    Schema.String,
    Schema.Struct({
      size: Schema.Number,
      tab: Schema.Number,
      pane: Schema.Number,
      /** The pane filling the work area, by terminal address: a child, or the agent over its children. */
      expanded: Schema.NullOr(Schema.String),
      /** Where the children sit, as the person last chose: beside the agent or below it. Absent: by the width. */
      orientation: Schema.optionalKey(Schema.Literals(["beside", "below"])),
      /**
       * A split that turned the children the other way, kept until the shell it
       * started goes: the way they sat before it (absent: by the width), and
       * that shell's address once the server names it. Its going turns them back.
       */
      flipped: Schema.optionalKey(
        Schema.Struct({
          orientation: Schema.optionalKey(Schema.Literals(["beside", "below"])),
          shell: Schema.NullOr(Schema.String),
        }),
      ),
      /**
       * The children as the person grouped them: each group a pane, its
       * terminals its tabs, `on` the tab showing. Absent: as groupsOf deals them.
       */
      groups: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ kids: Schema.Array(Schema.String), on: Schema.NullOr(Schema.String) }),
        ),
      ),
      /** Where the shell on its way goes: a tab of that group, or a group of its own after it. */
      adding: Schema.optionalKey(
        Schema.Struct({ group: Schema.Number, as: Schema.Literals(["tab", "split"]) }),
      ),
    }),
  ),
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
  /** The folder the person's own themes are files in (~/.config/lasso/themes). */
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
  /** Counts notices and held actions, so each gets a fresh id. */
  made: Schema.Number,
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
  model.narrow && terminal.labels["lasso.kind"] !== "terminal" && agentLike(terminal)
    ? "chat"
    : (model.agentView[terminal.name ?? terminal.address.replaceAll("/", "~")] ??
      // An API-credits agent opens on its Chat everywhere: its terminal is a plain render.
      (isSdkAgent(terminal) ||
      // A phone opens a Claude Code or omp agent on its Chat; a desktop on its Terminal.
      (model.narrow &&
        chatPrograms.has(terminal.program ?? "") &&
        terminal.labels["lasso.kind"] !== "terminal" &&
        model.world.transcripts[terminal.address]?.state !== "absent")
        ? "chat"
        : "terminal"))

/** Where a bot's Chat or Terminal pick is kept: beside the agents' views, under a key no agent id has. */
export const botViewKey = (name: string) => `bot:${name}`

/** The tab a bot opens on: its last pick of Chat or Terminal, and Chat on a phone or before any pick. */
export const botViewOf = (model: AppModel, name: string): "threads" | "terminal" =>
  !model.narrow && model.agentView[botViewKey(name)] === "terminal" ? "terminal" : "threads"

/** The programs whose conversation lasso reads as a chat: Claude Code, and omp (its session read as Claude Code's). */
export const chatPrograms: ReadonlySet<string> = new Set(["claude", "omp"])

/** An agent, not a plain terminal: claude or omp in it, or lasso started it as one (its shell after counts). */
const agentLike = (terminal: {
  readonly program: string | null
  readonly labels: Readonly<Record<string, string>>
}) =>
  chatPrograms.has(terminal.program ?? "") ||
  terminal.labels["lasso.kind"] === "agent" ||
  isSdkAgent(terminal)

/** An agent on the Claude Agent SDK, billed to the API credits: its runner, not `claude`, is its program. */
export const isSdkAgent = (terminal: { readonly labels: Readonly<Record<string, string>> }) =>
  terminal.labels["lasso.sdk"] !== undefined

/** A terminal whose conversation lasso can read as a chat: `claude`, `omp`, or an SDK agent. */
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
    // lasso will once the Undo runs out.
    asks: world.asks.filter(
      (ask) =>
        model.answeredAsks[ask.id] !== true &&
        (ask.agent === undefined || !hidden.has(ask.agent.address)),
    ),
  }
  const filter = liveFilter(shown, model.inboxFilter)
  return filter === null ? shown : { ...shown, filter }
}

/**
 * The Inbox's filter as it applies: one asker's lifts once nothing of theirs
 * waits, so answering an agent's last ask goes on to everything else. A
 * label's stays, saying nothing waits under it.
 */
const liveFilter = (world: World, filter: AppModel["inboxFilter"]): AppModel["inboxFilter"] =>
  filter?.asker === undefined || waiting({ ...world, filter }).length > 0 ? filter : null

/** The Inbox's filter as it applies now (see `liveFilter`). */
export const inboxFilterOf = (model: AppModel): AppModel["inboxFilter"] =>
  shownWorld(model).filter ?? null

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
