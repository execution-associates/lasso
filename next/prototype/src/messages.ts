import { UiSchema } from "@effect/ui"
import { Schema } from "effect"
import { AppRoute } from "./routes.ts"

export const Chain = Schema.Literals(["session", "subagent", "fast"])
export type Chain = typeof Chain.Type

/**
 * Everything that can happen in the app. Named for what happened, past
 * tense, as the real app's messages are. In the real app most of these send
 * a request and a `Succeeded…`/`Failed…` pair comes back; the mock changes
 * the world at once, and a few answers come back later through `Later…`.
 */
export const AppMessage = UiSchema.TaggedEnum({
  // Where the person is.
  ChangedRoute: { route: AppRoute },
  ClickedGo: { route: AppRoute },
  Ticked: { now: Schema.Number },
  ChangedNarrow: { narrow: Schema.Boolean },
  ChangedWide: { at: Schema.Literals(["1440", "1248"]), on: Schema.Boolean },
  ToggledRail: {},
  OpenedPalette: {},
  DismissedPalette: {},
  ChosePalette: { id: Schema.String },
  PressedNext: {},
  OpenedMenu: { target: Schema.String, x: Schema.Number, y: Schema.Number },
  ChoseMenu: { target: Schema.String, id: Schema.String },
  DismissedMenu: { n: Schema.Number },
  ConfirmedClose: { id: Schema.String },
  CancelledConfirm: {},
  TickedNotice: { n: Schema.Number },
  ClickedUndo: {},

  // Keys on Now, and the shortcuts overlay.
  MovedCardFocus: { by: Schema.Number },
  PickedFocused: { n: Schema.Number },
  PressedYes: {},
  PressedNo: {},
  PressedOpenFocused: {},
  OpenedHelp: {},
  ClosedHelp: {},
  ToggledExpand: { key: Schema.String },
  ToggledThreads: {},
  ToggledRailSection: { section: Schema.String },
  HidNote: {},
  FocusedTerminal: { address: Schema.String },
  /** In a multi-question card: the person's own words become that question's answer. */
  CommittedAnswerText: { id: Schema.String, q: Schema.Number },
  /** Takes back an answer to one question of several, to answer it again. */
  ClearedPick: { id: Schema.String, q: Schema.Number },

  // Agents.
  AnsweredQuestion: { id: Schema.String, choice: Schema.Number },
  /** A pick in a dialog of several questions: one for a single-select question, a toggle for a multi-select one. */
  PickedOption: { id: Schema.String, q: Schema.Number, option: Schema.String },
  /** Every question of a dialog answered at once. */
  SubmittedAnswers: { id: Schema.String },
  /** A one-question dialog answered in the person's own words. */
  SentQuestionText: { id: Schema.String },
  /** "Type something." in the terminal's dialog: the input bar takes the answer. */
  ChoseTypeSomething: { id: Schema.String, q: Schema.Number },
  AllowedPermission: { id: Schema.String },
  DeniedPermission: { id: Schema.String },
  TrustedFolder: { id: Schema.String },
  DeclinedTrust: { id: Schema.String },
  ClickedPark: { id: Schema.String },
  ClickedClose: { id: Schema.String },
  ClickedParkAllDone: {},
  ClickedParkAllQuiet: {},
  ClickedResume: { id: Schema.Number },
  /** "+ New agent": Now's launcher, on that project when one is named. */
  ClickedNewAgent: { path: Schema.String },
  /** "New agent", ⌘O (Git), ⌘⇧O (Scratch) or n on Now; `last` keeps the kind this browser last used. */
  OpenedCreator: {
    kind: Schema.Literals(["git", "scratch", "terminal", "last"]),
    path: Schema.String,
  },
  ChoseCreatorKind: { kind: Schema.Literals(["git", "scratch", "terminal"]) },
  ClosedCreator: {},
  CreatedAgent: {
    kind: Schema.Literals(["git", "scratch", "terminal"]),
    title: Schema.String,
    prompt: Schema.String,
    project: Schema.String,
    cwd: Schema.String,
    branch: Schema.NullOr(Schema.String),
    machine: Schema.String,
    profile: Schema.String,
    command: Schema.String,
  },

  // An agent as a chat of its session.
  ToggledAgentView: { id: Schema.String, view: Schema.Literals(["chat", "terminal"]) },
  PressedAgentView: {},
  ToggledChatItem: { key: Schema.String },
  SentChat: { id: Schema.String },
  InterruptedAgent: { id: Schema.String },
  AttachedPath: { id: Schema.String },

  // Splits: an agent's child terminals beside it.
  /** Split, ⌘D or the menu: a shell child in the agent's folder, focused. */
  ClickedSplit: { id: Schema.String },
  PressedSplit: {},
  ClosedChild: { address: Schema.String },
  /** The agent started a child of its own (`hc run --bg`). */
  LaterAgentSpawned: { address: Schema.String },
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
  PickedSplitTab: { id: Schema.String, tab: Schema.Number },
  /** On a phone one pane shows at a time: 0 is the agent, then its children. */
  PickedPane: { id: Schema.String, pane: Schema.Number },
  ConfirmedCloseOnly: { id: Schema.String },
  /** Expand a pane over the work area, or restore the split: the strip's control, a double click, Esc, ⌘⇧Enter. */
  ToggledPaneExpand: { id: Schema.String, address: Schema.String },
  RestoredSplit: { id: Schema.String },
  FocusedPane: { address: Schema.String },
  PressedExpand: {},
  LaterFinishedTurn: { address: Schema.String },
  UpdatedDraft: { key: Schema.String, value: Schema.String },
  SentToAgent: { id: Schema.String },
  PickedFile: { id: Schema.String, path: Schema.String },
  ToggledQuiet: {},
  ToggledParked: {},

  // Bots and parley.
  AnsweredAsk: { ask: Schema.String, option: Schema.String },
  ClickedReplyAsk: { ask: Schema.String },
  SentAskReply: { ask: Schema.String },
  SentThread: { thread: Schema.String },
  LaterBotReplied: { thread: Schema.String, text: Schema.String },
  ClickedNewThread: { bot: Schema.String },
  ClickedStartBot: { name: Schema.String },
  ClickedStopBot: { name: Schema.String },
  ClickedRestartBot: { name: Schema.String },
  LaterBotUp: { name: Schema.String },
  ToggledJob: { id: Schema.String },
  ClickedRunJob: { id: Schema.String },
  LaterJobRan: { id: Schema.String },
  AddedJob: {
    bot: Schema.String,
    name: Schema.String,
    cron: Schema.String,
    message: Schema.String,
    command: Schema.String,
  },
  // A bot's people and MCP servers.
  ClickedSignIn: { bot: Schema.String, server: Schema.String },
  LaterSignedIn: { bot: Schema.String, server: Schema.String },
  InvitedPerson: { bot: Schema.String },
  AskedRemove: {
    kind: Schema.Literals(["person", "admin"]),
    bot: Schema.String,
    value: Schema.String,
  },
  ConfirmedRemove: {},
  CancelledRemove: {},
  CopiedLink: { url: Schema.String },
  ToggledMcpJson: { bot: Schema.String },
  SavedMcpJson: { bot: Schema.String },
  AskedBotToChange: { bot: Schema.String },

  // Appearance and themes.
  PickedMode: { mode: Schema.Literals(["system", "light", "dark"]) },
  CycledMode: {},
  PickedSchemeTheme: { scheme: Schema.Literals(["light", "dark"]), id: Schema.String },
  ChangedSystemDark: { dark: Schema.Boolean },
  PickedTexture: { id: Schema.String, texture: Schema.Literals(["off", "subtle", "full"]) },
  PickedBackdrop: { id: Schema.String, backdrop: Schema.String },
  ChangedDim: { id: Schema.String, dim: Schema.Number },
  SelectedThemeCard: { id: Schema.String },
  DuplicatedTheme: { id: Schema.String },
  EditedRole: { id: Schema.String, role: Schema.String, value: Schema.String },
  RenamedTheme: { id: Schema.String, name: Schema.String },
  DeletedTheme: { id: Schema.String },
  ClosedThemeEditor: {},
  ImportedTheme: {},
  PickedThemeFile: { file: Schema.instanceOf(File) },
  LaterThemeFileRead: { text: Schema.String },
  TexturesDrawn: { key: Schema.String, glow: Schema.String, grain: Schema.String },

  // Settings: the front door, notifications, usage.
  ReconnectedCloudflare: {},
  AddedAdmin: {},
  PickedSessionHours: { hours: Schema.Number },
  FixedAccessApp: { bot: Schema.String },
  RemovedDevice: { id: Schema.String },
  SentTestPush: { id: Schema.String },
  ToggledPushKind: { device: Schema.String, kind: Schema.String },
  TurnedOnPush: {},
  ToggledOwnMcp: { name: Schema.String },
  ToggledShellSandbox: { name: Schema.String },
  ToggledAutostart: { name: Schema.String },
  ToggledReveal: { key: Schema.String },
  OpenedEnvForm: { bot: Schema.String, key: Schema.String },
  UpdatedEnvForm: { field: Schema.Literals(["name", "value"]), value: Schema.String },
  ToggledEnvSecret: {},
  ToggledEnvShow: {},
  CancelledEnvForm: {},
  SavedEnvForm: {},
  RemovedEnv: { bot: Schema.String, key: Schema.String },
  AskedMove: { bot: Schema.String },
  CancelledMove: {},
  ConfirmedMove: { bot: Schema.String },
  PickedBotProfile: { name: Schema.String, profile: Schema.String },

  // Settings.
  MovedModel: { profile: Schema.String, chain: Chain, index: Schema.Number, by: Schema.Number },
  RemovedModel: { profile: Schema.String, chain: Chain, index: Schema.Number },
  AddedModel: { profile: Schema.String, chain: Chain, model: Schema.String },
  MadeDefault: { profile: Schema.String },
  PickedNamingModel: { model: Schema.String },
  PickedNamingFallback: { fallback: Schema.Literals(["clis", "none"]) },
  ToggledNaming: { what: Schema.Literals(["agents", "terminals"]) },
  ClickedTestNaming: {},
  LaterNamingTested: { title: Schema.String, ms: Schema.Number, by: Schema.String },
  ClickedAddSandbox: {},
  LaterMachineUp: { name: Schema.String },
  ClickedRemoveMachine: { name: Schema.String },
  ClickedAddProject: {},
  ClickedRemoveProject: { path: Schema.String },
})
export type AppMessage = typeof AppMessage.Type
