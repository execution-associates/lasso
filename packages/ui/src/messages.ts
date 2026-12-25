import { StoredPage } from "./docs/client.ts"
import { UiSchema } from "@effect/ui"
import {
  Bot,
  Changes,
  Fleet,
  Machine,
  Meeting,
  ModelSettings,
  Parked,
  Project,
  Provider,
} from "@throne/protocol"
import { Schema } from "effect"
import { AgentDefaultsChange } from "./client.ts"
import { Ask } from "./domain/chat.ts"
import { PaneKept } from "./domain/pane.ts"
import { ClaudeEfforts, OmpCatalog, TapMeta } from "./domain/session.ts"
import { ThemeDef } from "./domain/themes.ts"
import { UsageProvider, HostStats } from "./domain/world.ts"
import { Appearance, ChatFile, SessionCommand } from "./model.ts"
import { AppRoute } from "./routes.ts"
import { AnswerFileEvent } from "./now/answerFiles.ts"
import { NeedsMe, PlanSnapshot } from "@throne/protocol"
import { RunSummary } from "./jobs/client.ts"
import { TaskChange } from "./plan/client.ts"

const SeenMarks = Schema.Record(Schema.String, Schema.Number)
const Kind = Schema.Literals(["git", "scratch", "terminal"])

/**
 * Everything that can happen in the app. Named for what happened, past
 * tense: a person's action, or the server's answer (`Loaded…`, `Succeeded…`,
 * `Failed…`).
 */
export const AppMessage = UiSchema.TaggedEnum({
  // Where the person is.
  ChangedRoute: { route: AppRoute },
  ClickedGo: { route: AppRoute },
  Ticked: { now: Schema.Number },
  ChangedNarrow: { narrow: Schema.Boolean },
  ChangedWide: { at: Schema.Literals(["1440", "1248", "1024"]), on: Schema.Boolean },
  ChangedVisibility: { visible: Schema.Boolean },
  ToggledRail: {},
  OpenedPalette: {},
  DismissedPalette: {},
  ChosePalette: { id: Schema.String },
  PressedNext: {},
  OpenedMenu: { target: Schema.String, x: Schema.Number, y: Schema.Number },
  ChoseMenu: { target: Schema.String, id: Schema.String },
  DismissedMenu: { n: Schema.Number },
  /** Every live agent's and bot's claude.ai link, read at once. */
  TickedRemotes: {},
  LoadedRemotes: { remote: Schema.Record(Schema.String, Schema.NullOr(Schema.String)) },
  ConfirmedClose: { id: Schema.String },
  ConfirmedCloseOnly: { id: Schema.String },
  CancelledConfirm: {},
  TypedRename: { text: Schema.String },
  SubmittedRename: {},
  CancelledRename: {},
  /** A rename field's AI button: the naming model titles what is being renamed instead. */
  NamedWithAi: {},
  /** A parked agent took its new title: read the list again. */
  RenamedParked: {},
  TickedNotice: { n: Schema.Number },
  /** A new ask's toast: its time up, dismissed, or opened in the Inbox's carousel. */
  TickedToast: { n: Schema.Number },
  ClosedToast: { n: Schema.Number },
  OpenedToast: { n: Schema.Number, ask: Schema.String },
  ClickedUndo: {},
  /** A line for the notice from a part of the screen that keeps its own state. */
  Noticed: { text: Schema.String },
  /** Settings changed a part of the world: read it again. */
  SettingsChanged: {
    what: Schema.Literals(["models", "providers", "machines", "projects", "usage", "calendar"]),
  },

  // Jobs.
  /** The runs going or waiting, and how many failed in the last day, for the rail. */
  LoadedJobRuns: { live: Schema.Array(RunSummary), failed: Schema.Number },
  TickedJobRuns: {},

  // Plan.
  LoadedPlan: { plan: PlanSnapshot },
  FailedPlan: { status: Schema.Number, reason: Schema.String },
  LoadedNeedsMe: { needsMe: NeedsMe },
  /** The fleet stream carried a new plan revision: read Plan again if it moved. */
  ChangedPlanRevision: { revision: Schema.Number },
  /** A task's sheet, over the page on screen; closed again. */
  OpenedTask: { id: Schema.String },
  ClosedTask: {},
  /** The New task box (⌘E, + › New task, ⌘K's last row), with what was typed. */
  OpenedCapture: { text: Schema.String },
  ClosedCapture: {},
  /** A change to a task from a row, a card or its sheet, on its way to throne. */
  ChangedTask: { id: Schema.String, change: TaskChange },
  /** A task's ring, pressed: drawn done at once, told to throne a moment later (pressed again, kept open). */
  CompletedTask: { id: Schema.String },
  /** The moment after a ring was pressed: now throne hears it. */
  SettledTask: { id: Schema.String },
  /** One change to several tasks at once (the bar of picked ones, a selection's menu). */
  ChangedTasks: { ids: Schema.Array(Schema.String), change: TaskChange },
  /** Throne took a change to tasks: its words, and each task's change back for Undo. */
  WroteTasks: {
    said: Schema.String,
    restore: Schema.Array(Schema.Struct({ id: Schema.String, change: TaskChange })),
  },
  /** The tasks picked on the page, after a pick box, x, a shift- or ⌘-click, Esc or Clear. */
  PickedTasks: { ids: Schema.Array(Schema.String), anchor: Schema.NullOr(Schema.String) },
  /** A task row's right click or long press: its menu, or the picked ones' when it is one of them. */
  OpenedTaskMenu: { id: Schema.String, x: Schema.Number, y: Schema.Number },
  /** A button of the bar of picked ones that opens a list: status, due, area or bot. */
  OpenedPicksMenu: { page: Schema.String, x: Schema.Number, y: Schema.Number },
  /** The task dialog's text, its due day, sent, or closed. */
  EditedTaskDialog: { text: Schema.String },
  SubmittedTaskDialog: {},
  ClosedTaskDialog: {},
  SentTaskMessage: { said: Schema.String },
  FailedTaskMessage: { reason: Schema.String },
  /**
   * A rhythm's open circle, clicked: today's hit logged, or taken back with
   * `undo`; with `day`, a past day's, from its strip or its menu.
   */
  LoggedRhythm: { id: Schema.String, undo: Schema.Boolean, day: Schema.optionalKey(Schema.String) },
  /** Throne took a hit: what it said, with an Undo (always for a past day; today's only when logged). */
  LoggedHit: {
    id: Schema.String,
    undo: Schema.Boolean,
    said: Schema.String,
    day: Schema.optionalKey(Schema.String),
  },
  /** A rhythm row's right click, long press or ⋯: its menu, at that point. */
  OpenedRhythmMenu: { id: Schema.String, x: Schema.Number, y: Schema.Number },
  /** Plan opened the Edit… a rhythm's menu asked for. */
  StartedEditRhythm: {},
  /** Throne took a write to Plan: what it said, and read Plan again. */
  WrotePlan: { said: Schema.String },
  FailedPlanWrite: { reason: Schema.String },

  // The server, read.
  ChangedFleet: { fleet: Fleet },
  LostFleet: {},
  TickedReads: {},
  /** `pins`: what is pinned to the sidebar, when it was read too. */
  LoadedSeen: {
    marks: Schema.Number,
    seen: SeenMarks,
    pins: Schema.optionalKey(Schema.Array(Schema.String)),
    /** The page's pin changes when the read began: pins read before a later change are stale. */
    pinRev: Schema.optionalKey(Schema.Number),
  },
  /** The server's pins after the save at `rev`. */
  SavedPins: { rev: Schema.Number, pins: Schema.Array(Schema.String) },
  FailedPin: { rev: Schema.Number, reason: Schema.String },
  MarkedSeen: { terminal: Schema.String, turn: Schema.Number, seen: SeenMarks },
  FailedMarkSeen: { terminal: Schema.String, turn: Schema.Number },
  LoadedBots: { bots: Schema.Array(Bot) },
  LoadedParked: { parked: Schema.Array(Parked) },
  LoadedProjects: { projects: Schema.Array(Project) },
  LoadedModels: { models: ModelSettings },
  LoadedProviders: { providers: Schema.Array(Provider) },
  LoadedMachines: { machines: Schema.Array(Machine) },
  LoadedChanges: { address: Schema.String, changes: Changes },
  LoadedUsage: {
    usage: Schema.Array(UsageProvider),
    host: Schema.optionalKey(HostStats),
  },
  LostUsage: { absent: Schema.Boolean },
  /** The next meeting, or none coming; lost when the calendar could not be read, absent when none is set up. */
  LoadedMeeting: { meeting: Schema.NullOr(Meeting) },
  LostMeeting: { absent: Schema.Boolean },
  /** The next meeting's details, opened from Now and closed again. */
  OpenedMeeting: {},
  ClosedMeeting: {},
  /** `closed`: the asks settled lately, when they were read too. */
  LoadedAsks: {
    rev: Schema.Number,
    asks: Schema.Array(Ask),
    closed: Schema.optionalKey(Schema.Array(Ask)),
    now: Schema.Number,
  },
  LostAsks: { absent: Schema.Boolean },
  OpenedChatStream: {},
  ChangedAsk: { ask: Ask, now: Schema.Number },
  LoadedAppearance: {
    appearance: Appearance,
    themes: Schema.Array(ThemeDef),
    /** Where the person's own themes live, as a person would write it. */
    themesDir: Schema.String,
    /** Files in that folder that are not themes, and what is wrong with each. */
    themeProblems: Schema.Array(
      Schema.Struct({ file: Schema.String, problems: Schema.Array(Schema.String) }),
    ),
  },
  LostAppearance: { absent: Schema.Boolean },
  /** The server's word after an action: a line, and whether it was a refusal. */
  Answered: { text: Schema.String, error: Schema.Boolean },

  // Keys on Now, and the shortcuts overlay.
  MovedCardFocus: { by: Schema.Number },
  PickedFocused: { n: Schema.Number },
  PressedYes: {},
  PressedNo: {},
  PressedOpenFocused: {},
  OpenedHelp: {},
  ClosedHelp: {},
  ChangedHelpQuery: { value: Schema.String },
  ToggledAgentOrder: {},
  LoadedUiState: {
    folded: Schema.Record(Schema.String, Schema.Boolean),
    agentOrder: Schema.NullOr(Schema.Literals(["priority", "grouped"])),
    /** Each agent's Chat or Terminal as throne keeps it, by agent id. */
    agentView: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Literals(["chat", "terminal"])),
    ),
    /** What an agent opens on until it is switched (Settings › Agents). */
    newAgentView: Schema.optionalKey(Schema.Literals(["chat", "terminal"])),
    /** Each page's pane as throne keeps it, by agent id or `bot:<name>`. */
    panes: Schema.optionalKey(Schema.Record(Schema.String, PaneKept)),
  },
  TickedUiState: {},
  /** An agent's view reached throne (or did not): a poll may now take it over. */
  SavedAgentView: { id: Schema.String, ok: Schema.Boolean },
  ExchangedDraft: {
    id: Schema.String,
    terminal: Schema.String,
    action: Schema.Literals(["read", "clear", "write"]),
    status: Schema.Literals(["ok", "conflict", "unavailable"]),
    text: Schema.String,
    cursor: Schema.Number,
    original: Schema.String,
  },
  /** A changed file opened in Files, from its diff in Changes. */
  OpenedChangeInFiles: { path: Schema.String },
  /** The person opened a file in a page's Files (or went back to its tree: null). */
  ShowedPaneFile: { page: Schema.String, path: Schema.NullOr(Schema.String) },
  /** A page's card in the Library: its tab shown on its owner's page. */
  OpenedLibraryPage: { stored: StoredPage, open: Schema.Boolean },
  RequestedPageState: {
    page: Schema.String,
    id: Schema.String,
    frame: Schema.String,
    requestId: Schema.Union([Schema.Number, Schema.String]),
    body: Schema.String,
  },
  ReceivedPageChange: {
    load: Schema.optionalKey(Schema.Boolean),
    page: Schema.String,
    id: Schema.String,
    scope: Schema.String,
    key: Schema.String,
    value: Schema.optionalKey(Schema.Unknown),
    rev: Schema.Number,
    by: Schema.String,
    origin: Schema.optionalKey(Schema.String),
  },
  EmittedPageEvent: {
    eventId: Schema.optionalKey(Schema.String),
    page: Schema.String,
    id: Schema.String,
    body: Schema.String,
  },
  ReceivedPageMessage: {
    page: Schema.String,
    id: Schema.String,
    receipt: Schema.String,
    data: Schema.Unknown,
  },
  /** An agent asked to show the person a file (open_file), or a page in a tab of its own (open_page). */
  AskedOpenFile: {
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
  },
  TickedRemote: {},
  TickedSdkStream: {},
  TickedLiveReveal: { address: Schema.String },
  LoadedSdkStream: {
    address: Schema.String,
    from: Schema.Number,
    next: Schema.Number,
    events: Schema.Array(Schema.Unknown),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** The session it was read from: another one (after /clear) starts the live reply over. */
    session: Schema.optionalKey(Schema.NullOr(Schema.String)),
    /** What the turn asked, while an omp session's transcript is not written yet. */
    prompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    meta: Schema.optionalKey(Schema.NullOr(TapMeta)),
    efforts: Schema.optionalKey(Schema.NullOr(ClaudeEfforts)),
  },
  /** A Claude Code session's model or effort picked under its Chat: sent as /model or /effort. */
  PickedSessionSetting: {
    id: Schema.String,
    setting: Schema.Literals(["model", "effort"]),
    value: Schema.String,
  },
  ChangedPicture: { bot: Schema.String },
  ClickedResumeExited: { address: Schema.String },
  ClickedShellHere: { address: Schema.String },
  LoadedRemote: { address: Schema.String, url: Schema.NullOr(Schema.String) },
  OpenedTip: { id: Schema.String },
  ClosedTip: { id: Schema.String },
  /** The Inbox carousel: opened, closed, moved by a button, a key or a swipe. */
  OpenedInbox: {},
  /** The Inbox's carousel opened at one ask (a compact card's question). */
  OpenedInboxAt: { ask: Schema.String },
  ClosedInbox: {},
  /** ⌘U: Now, closing the Inbox if it is open. */
  PressedNowKey: {},
  /** The Inbox's carousel, or Now's, moved a card (wrapping) or to one. */
  MovedInbox: { by: Schema.Number },
  WentInbox: { to: Schema.Number },
  ToggledExpand: { key: Schema.String },
  ToggledRailSection: { section: Schema.String },
  /** In a multi-question card: the person's own words become that question's answer. */
  CommittedAnswerText: { id: Schema.String, q: Schema.Number },
  /** Takes back an answer to one question of several, to answer it again. */
  ClearedPick: { id: Schema.String, q: Schema.Number },

  // Agents.
  AnsweredQuestion: { id: Schema.String, choice: Schema.Number },
  PickedOption: { id: Schema.String, q: Schema.Number, option: Schema.String },
  SubmittedAnswers: { id: Schema.String },
  SentQuestionText: { id: Schema.String },
  AllowedPermission: { id: Schema.String },
  DeniedPermission: { id: Schema.String },
  PressedDialogKey: { id: Schema.String, key: Schema.Literals(["enter", "esc"]) },
  TrustedFolder: { id: Schema.String },
  DeclinedTrust: { id: Schema.String },
  /** An answer the server refused: the card comes back. */
  FailedAnswer: { terminal: Schema.String, reason: Schema.String },
  ClickedPark: { id: Schema.String },
  ClickedClose: { id: Schema.String },
  ClickedParkAllDone: {},
  ClickedParkAllQuiet: {},
  /** A held action's Undo ran out: send it. */
  ElapsedHold: { id: Schema.Number },
  ClosedTerminal: { title: Schema.String, kept: Schema.NullOr(Schema.String) },
  ParkedTerminal: {},
  FailedHeld: { id: Schema.Number, reason: Schema.String },
  ClickedResume: { id: Schema.Number },
  Resumed: { address: Schema.NullOr(Schema.String), title: Schema.String },
  ClickedForget: { id: Schema.Number },
  /** "+ New agent": on that project when one is named. */
  ClickedNewAgent: { path: Schema.String },
  /** "New agent", ⌘O (Git), ⌘⇧O (Scratch), ⌘I (Terminal) or n on Now; `last` keeps the kind this browser last used. */
  OpenedCreator: {
    kind: Schema.Literals(["git", "scratch", "terminal", "last"]),
    path: Schema.String,
  },
  ChoseCreatorKind: { kind: Kind },
  /** What the dialog changed, Create or not: saved as throne's defaults at once. */
  ChangedCreatorPicks: { change: AgentDefaultsChange },
  ClosedCreator: {},
  CreatedAgent: {
    kind: Kind,
    title: Schema.String,
    prompt: Schema.String,
    project: Schema.String,
    cwd: Schema.String,
    branch: Schema.NullOr(Schema.String),
    base: Schema.String,
    worktree: Schema.Boolean,
    machine: Schema.String,
    profile: Schema.String,
    command: Schema.String,
    prefix: Schema.String,
    pickedProfile: Schema.String,
    harness: Schema.Literals(["claude", "omp", "claude-sdk"]),
    model: Schema.String,
    effort: Schema.String,
    preset: Schema.String,
    planMode: Schema.Boolean,
    archiveWhenFinished: Schema.Boolean,
    autoTitle: Schema.NullOr(Schema.Boolean),
    named: Schema.Boolean,
    extraArgs: Schema.String,
    attachments: Schema.Array(Schema.String),
    openAfter: Schema.Boolean,
    /** Fast-forward the local branch it starts from to its upstream first. */
    updateBase: Schema.Boolean,
  },
  Started: {
    address: Schema.NullOr(Schema.String),
    title: Schema.String,
    open: Schema.Boolean,
    /** The terminal it was split from, for a split's shell. */
    parent: Schema.optionalKey(Schema.String),
  },
  FailedStart: { reason: Schema.String },

  // An agent as a chat of its session.
  ToggledAgentView: { id: Schema.String, view: Schema.Literals(["chat", "terminal"]) },
  PressedAgentView: {},
  ToggledChatItem: { key: Schema.String },
  OpenedChatImage: { src: Schema.String },
  ClosedChatImage: {},
  SentChat: { id: Schema.String },
  /** A queued message's Edit (back into the box) or Remove, before the agent takes it. */
  ClickedUnqueue: { id: Schema.String, queued: Schema.String, edit: Schema.Boolean },
  /** A queued message taken back for editing: its text goes into the chat's box. */
  UnqueuedChat: { id: Schema.String, text: Schema.String },
  AcceptedChat: { id: Schema.String },
  /** A chat message throne refused to send or queue: its words go back into the box. */
  NotSentChat: { id: Schema.String, text: Schema.String, reason: Schema.String },
  InterruptedAgent: { id: Schema.String },
  /** A file picked, pasted or dropped into a chat's composer, as its upload goes. */
  ChangedChatFile: { id: Schema.String, file: ChatFile },
  /** The slash commands a session takes, plugins' included, as the throne mod read them. */
  LoadedSessionCommands: {
    address: Schema.String,
    commands: Schema.Array(SessionCommand),
  },
  RemovedChatFile: { id: Schema.String, key: Schema.String },
  TickedTranscript: {},
  LoadedTranscript: {
    address: Schema.String,
    records: Schema.Array(Schema.Unknown),
    cursor: Schema.String,
    from: Schema.String,
    /** A first read is the newest page: where the records before it end. */
    older: Schema.optionalKey(Schema.NullOr(Schema.String)),
  },
  LostTranscript: { address: Schema.String, absent: Schema.Boolean },
  /** omp's roles, configured models and levels on a machine, for an omp Chat's switches. */
  LoadedOmpCatalog: { machine: Schema.String, catalog: OmpCatalog },
  /** A chat scrolled away from its newest message (more than a screen), or back to it. */
  ScrolledChat: { address: Schema.String, away: Schema.Boolean },
  /** A chat's last prompt scrolled out of view, or back into it. */
  SawLastPrompt: { address: Schema.String, seen: Schema.Boolean },
  /** The pinned last prompt clicked: the chat scrolls to it. */
  ClickedPinnedPrompt: { address: Schema.String },
  /** Scroll to latest: back to the newest message, following it again. */
  ClickedLatest: { address: Schema.String },
  /** A chat scrolled to its top: read the page before what it shows. */
  ReachedChatTop: { address: Schema.String },
  LoadedOlderTranscript: {
    address: Schema.String,
    before: Schema.String,
    records: Schema.Array(Schema.Unknown),
    older: Schema.NullOr(Schema.String),
    failed: Schema.Boolean,
  },

  // An agent's or a bot's pane: the agent, and one side area of tabs beside or below it.
  /** A new shell under the page's agent, a tab of its side area. */
  ClickedNewTerminal: { page: Schema.String },
  /** ⌘D: a new shell under the agent on screen. */
  PressedNewTerminal: {},
  /** A double or right click on an agent's title: rename it in place. */
  StartedRename: { id: Schema.String },
  ClosedChild: { address: Schema.String },
  /** The Files tab opened and shown, on the folder's tree or on what changed. */
  OpenedPaneView: { page: Schema.String, view: Schema.Literals(["files", "changes"]) },
  /** The Files tab's switch: the folder's tree, or what changed in it. */
  PickedFilesView: { page: Schema.String, view: Schema.Literals(["tree", "changes"]) },
  /** The header's pane button: the side area put away, or shown again (its Files when it has no tabs). */
  ToggledPane: { page: Schema.String },
  /** ⌘\: the pane on screen put away or shown again. */
  PressedTogglePane: {},
  /** A tab picked; null is the agent itself, on a phone. */
  PickedPaneTab: { page: Schema.String, tab: Schema.NullOr(Schema.String) },
  /** A tab's ×: a view's closes, a terminal's ends that terminal (with an Undo). */
  ClosedPaneTab: { page: Schema.String, tab: Schema.String },
  /** A dragged tab over another: it would land before that one, or after it. */
  DraggedPaneTab: { page: Schema.String, onto: Schema.String, after: Schema.Boolean },
  /** A dragged tab off the one it was over. */
  LeftPaneTab: { page: Schema.String, onto: Schema.String },
  /** A dragged tab dropped on another: moved before it, or after it. */
  DroppedPaneTab: {
    page: Schema.String,
    tab: Schema.String,
    onto: Schema.String,
    after: Schema.Boolean,
  },
  /** A tab's drag over, dropped or not. */
  EndedPaneTabDrag: {},
  /** The side area put beside the agent or below it. */
  TurnedPane: { page: Schema.String, orientation: Schema.Literals(["beside", "below"]) },
  /** ⌘⇧D: the pane on screen turned the other way. */
  PressedTurnPane: {},
  /** The side area filling the pane, or the pane back as it was. */
  ToggledPaneExpand: { page: Schema.String },
  RestoredPane: { page: Schema.String },
  StartedDrag: { id: Schema.String, horizontal: Schema.Boolean },
  MeasuredSplit: {
    id: Schema.String,
    horizontal: Schema.Boolean,
    left: Schema.Number,
    top: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
  },
  DraggedSplit: { x: Schema.Number, y: Schema.Number },
  EndedDrag: {},
  NudgedSplit: { id: Schema.String, by: Schema.Number },
  /** The divider double-clicked: the agent's share back to where it starts. */
  ResetPaneSize: { page: Schema.String },
  /** A child's row in the rail pressed: its tab shown, nothing expanded over it, and the keys in it. */
  OpenedChild: { id: Schema.String, address: Schema.String },
  FocusedPane: { address: Schema.String },
  PressedExpand: {},
  UpdatedDraft: { key: Schema.String, value: Schema.String },
  /** A file pasted or dropped into a draft: starting to go, landed, or refused. */
  PastedAnswerFile: { key: Schema.String, event: AnswerFileEvent },
  /** A changed file's row in Changes: its diff unfolds beneath it, or folds again. */
  ToggledDiff: { id: Schema.String, path: Schema.String },
  /** Changes' Expand all (every path) or Collapse all (none). */
  SetDiffsOpen: { id: Schema.String, paths: Schema.Array(Schema.String) },
  ToggledQuiet: {},
  ToggledDoneAll: {},
  /** Done's Undo on a dismissed ask, while the dismissal can be taken back. */
  ClickedReopenAsk: { id: Schema.String },

  // Bots and chat.
  AnsweredAsk: { ask: Schema.String, option: Schema.String },
  SentAskReply: { ask: Schema.String },
  SettledAsk: { ask: Ask },
  FailedAsk: { ask: Schema.String, reason: Schema.String },
  /** A choice on a dialog of several questions: held for its Submit, pressed again to take it back. */
  PickedAskOption: { ask: Schema.String, option: Schema.String },
  /** Submit on a dialog of several questions, `lead` its card's: every answer at once. */
  SubmittedAskGroup: { lead: Schema.String },
  SettledAsks: { asks: Schema.Array(Ask) },
  FailedAsks: { asks: Schema.Array(Schema.String), reason: Schema.String },
  /** Drop on an ask's card, or x on the focused one: dismissed without an answer. */
  DroppedAsk: { ask: Schema.String },
  /** Chat's word on a drop: the dropped ask, with until when it can be brought back. */
  SettledDrop: { ask: Ask },
  /** ⌘Z: brings back the ask just dropped, while chat still lets it. */
  PressedUndoDrop: {},
  /** x on the focused card of Now or the Inbox. */
  PressedDrop: {},
  ClickedStartBot: { name: Schema.String },
  ClickedStopBot: { name: Schema.String },
  ClickedRestartBot: { name: Schema.String },
  /** Dismiss on a down card (or x on it): that outage leaves the Inbox; the next one shows. */
  DismissedBotAlert: { name: Schema.String },
  ChangedBot: {},
  /** Delete… on a bot's row menu, or Delete bot… in its Settings: the one dialog asks. */
  AskedDeleteBot: { name: Schema.String },
  /** A bot page's Fork: its session forked into a new agent nested under it. */
  PressedForkBot: { name: Schema.String },
  ConfirmedDeleteBot: { name: Schema.String },
  CancelledDeleteBot: {},
  DeletedBot: { name: Schema.String, reason: Schema.NullOr(Schema.String) },
  /** A press on a pinned row (a mouse's anywhere on it, a touch's on its grip): a drag may start. */
  PressedPinRow: { key: Schema.String, y: Schema.Number },
  /** A pinned row's box, measured as a drag began. */
  MeasuredPinRow: { key: Schema.String, top: Schema.Number, height: Schema.Number },
  MovedPinDrag: { y: Schema.Number },
  ReleasedPinDrag: {},
  CancelledPinDrag: {},
  /** Alt+↑/↓ on a pinned row: one place up or down. */
  MovedPin: { key: Schema.String, by: Schema.Number },

  // Appearance and themes.
  PickedMode: { mode: Schema.Literals(["system", "light", "dark"]) },
  CycledMode: {},
  PickedSchemeTheme: { scheme: Schema.Literals(["light", "dark"]), id: Schema.String },
  ChangedSystemDark: { dark: Schema.Boolean },
  ToggledWholeBackdrop: {},
  ToggledGlass: {},
  ToggledBackdropMotion: {},
  ToggledCodexUsage: {},
  PickedClaudeTheme: { choice: Schema.Literals(["follow", "launch"]) },
  /** How a chat's reply box sends: ⌘/Ctrl+Enter or Enter. */
  /** The shortcut whose new keys are awaited; null to stop. */
  ClickedRecordShortcut: { id: Schema.NullOr(Schema.String) },
  /** A shortcut's keys: "" for none, null for throne's own. */
  ChangedShortcut: { id: Schema.String, keys: Schema.NullOr(Schema.String) },
  PickedSendKey: { send: Schema.Literals(["mod-enter", "enter"]) },
  ChangedSurface: { id: Schema.String, surface: Schema.Number },
  /** Settings › Appearance › Chat text or Terminal text: one field of the chat's or the terminal's text. */
  ChangedText: {
    part: Schema.Literals(["chat", "terminal"]),
    key: Schema.String,
    value: Schema.Union([Schema.Number, Schema.String]),
  },
  ResetText: { part: Schema.Literals(["chat", "terminal"]) },
  PickedTexture: { id: Schema.String, texture: Schema.Literals(["off", "subtle", "full"]) },
  PickedBackdrop: { id: Schema.String, backdrop: Schema.String },
  ChangedDim: { id: Schema.String, dim: Schema.Number },
  SelectedThemeCard: { id: Schema.String },
  DuplicatedTheme: { id: Schema.String },
  /** The theme editor: open on a theme of the person's own, or on a new one. */
  OpenedThemeEditor: { id: Schema.String },
  CreatedTheme: {},
  PickedEditorTab: {
    tab: Schema.Literals(["general", "interface", "shape", "terminal", "claude", "type"]),
  },
  PickedThemeEditorMode: {
    mode: Schema.Literals(["hand", "agent"]),
  },
  /** One of the theme's shape settings; an empty value puts throne's own back. */
  EditedThemeShape: { id: Schema.String, key: Schema.String, value: Schema.String },
  /** One colour: an interface role, an ANSI colour, or a Claude Code key's override. */
  EditedThemeColour: {
    id: Schema.String,
    part: Schema.Literals(["ui", "ansi", "claude"]),
    key: Schema.String,
    value: Schema.String,
  },
  /** An optional colour back to its default: a diff ink, a Claude Code override. */
  ResetThemeColour: {
    id: Schema.String,
    part: Schema.Literals(["ui", "claude"]),
    key: Schema.String,
  },
  ChangedThemeScheme: { id: Schema.String, scheme: Schema.Literals(["light", "dark"]) },
  GeneratedPalette: { id: Schema.String, accent: Schema.String },
  FixedThemeContrast: { id: Schema.String, key: Schema.String },
  CopiedAnsiFromUi: { id: Schema.String },
  PickedClaudeColours: { id: Schema.String, colors: Schema.Literals(["theme", "ansi"]) },
  EditedThemeFont: {
    id: Schema.String,
    key: Schema.Literals(["sans", "mono", "label", "display"]),
    value: Schema.String,
  },
  EditedThemeTerminal: { id: Schema.String, key: Schema.String, value: Schema.String },
  PickedThemeTexture: { id: Schema.String, texture: Schema.Literals(["off", "subtle", "full"]) },
  PickedThemeWallpapers: {
    id: Schema.String,
    from: Schema.Literals(["none", "execution-associates", "ocai"]),
  },
  /** Back to how the theme was when the editor opened. */
  RevertedTheme: { id: Schema.String },
  /** The preview's screen, device or comparison. */
  ChangedThemePreview: {
    screen: Schema.optionalKey(Schema.Literals(["home", "chat", "settings", "terminal", "claude"])),
    device: Schema.optionalKey(Schema.Literals(["desktop", "phone"])),
    compare: Schema.optionalKey(Schema.Boolean),
    side: Schema.optionalKey(Schema.Literals(["preview", "agent"])),
  },
  /** A click in the preview, to find the colour under it. */
  PickedInPreview: { id: Schema.String, x: Schema.Number, y: Schema.Number },
  /** The colour a click found: open its field. */
  PickedThemeRole: { part: Schema.Literals(["ui", "ansi", "claude"]), key: Schema.String },
  /** The agent beside the editor: start one for the theme, or it started (its address, or why not). */
  StartedThemeAgent: { id: Schema.String },
  ThemeAgentStarted: {
    id: Schema.String,
    address: Schema.NullOr(Schema.String),
    reason: Schema.NullOr(Schema.String),
  },
  /** Names a field to the agent: its path goes into the chat's reply box. */
  MentionedThemeField: { path: Schema.String },
  /** Back to one step of the editor's History. */
  RevertedThemeTo: { index: Schema.Number },
  /** The themes folder changed (an agent, a file, another page): every theme in it now. */
  ThemesChanged: {
    themes: Schema.Array(ThemeDef),
    themeProblems: Schema.Array(
      Schema.Struct({ file: Schema.String, problems: Schema.Array(Schema.String) }),
    ),
  },
  RenamedTheme: { id: Schema.String, name: Schema.String },
  DeletedTheme: { id: Schema.String },
  ClosedThemeEditor: {},
  ImportedTheme: {},
  /** Copy for an agent: the theme JSON Schema, or a theme as JSON that meets it. */
  CopiedTheme: { what: Schema.Literals(["schema", "theme"]), id: Schema.NullOr(Schema.String) },
  PickedThemeFile: { file: Schema.instanceOf(File) },
  LaterThemeFileRead: { text: Schema.String },
  TexturesDrawn: { key: Schema.String, glow: Schema.String, grain: Schema.String },
})
export type AppMessage = typeof AppMessage.Type
