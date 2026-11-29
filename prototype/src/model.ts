import { Schema } from "effect"
import { MenuAt } from "./ui/Menu.ts"
import { AppRoute } from "./routes.ts"
import { World } from "./domain/world.ts"
import { builtInThemes, Texture, ThemeDef } from "./domain/themes.ts"

/** A line at the foot of the screen about what just happened, with an undo when there is one. */
export const Notice = Schema.Struct({
  text: Schema.String,
  n: Schema.Number,
  /** The world before the action, while it can be undone. */
  undo: Schema.NullOr(World),
  /** An agent the notice can open: "Started <title>" and Open. */
  open: Schema.NullOr(Schema.String),
})
export type Notice = typeof Notice.Type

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
  palette: Schema.Boolean,
  menu: Schema.NullOr(MenuAt),
  menus: Schema.Number,
  /** The agent whose Close waits for a second word, because its worktree has changes. */
  confirm: Schema.NullOr(Schema.String),
  /** The turn of each agent the person has looked at. */
  seen: Schema.Record(Schema.String, Schema.Number),
  /** Unsent text, by field: `agent:<id>`, `thread:<id>`, `ask:<id>`, `sandbox`, `project`. */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** The file each agent's Changes tab shows. */
  files: Schema.Record(Schema.String, Schema.String),
  /** Threads whose bot is writing a reply. */
  typing: Schema.Record(Schema.String, Schema.Boolean),
  /** Picks in a dialog of several questions, by `<agent>:<question>`. */
  picks: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  /** The question the agent's input bar is answering, after "Type something.". */
  answering: Schema.NullOr(Schema.Struct({ id: Schema.String, q: Schema.Number })),
  /** Asks whose "Reply…" field is open. */
  replying: Schema.Record(Schema.String, Schema.Boolean),
  /** Env values shown in full, by `<bot>.<key>`, until the time given: ten seconds after Reveal. */
  revealed: Schema.Record(Schema.String, Schema.Number),
  /** The env variable being added or edited: `original` is its name before the edit, empty for a new one. */
  envForm: Schema.NullOr(
    Schema.Struct({
      bot: Schema.String,
      original: Schema.String,
      name: Schema.String,
      value: Schema.String,
      secret: Schema.Boolean,
      show: Schema.Boolean,
      problem: Schema.NullOr(Schema.String),
    }),
  ),
  /** A removal waiting for a second word: a bot's person, or an admin. */
  pending: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["person", "admin"]),
      bot: Schema.String,
      value: Schema.String,
    }),
  ),
  /** The person just invited to each bot, whose link shows until the next invite. */
  invited: Schema.Record(Schema.String, Schema.String),
  /** Bots whose .mcp.json is open for the admin to edit. */
  mcpEditing: Schema.Record(Schema.String, Schema.Boolean),
  /** The host bot whose move into a sandbox waits for a second word. */
  moving: Schema.NullOr(Schema.String),
  quietOpen: Schema.Boolean,
  parkedOpen: Schema.Boolean,
  notice: Schema.NullOr(Notice),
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
  }),
  /** The Now card the keyboard is on (j/k move it). */
  focusCard: Schema.Number,
  /** Collapsed commands on cards that the person expanded, by card. */
  expanded: Schema.Record(Schema.String, Schema.Boolean),
  /** The threads drawer, where the main area is too narrow for the sidebar. */
  threadsOpen: Schema.Boolean,
  /** Rail sections folded away: bots, agents, parked. */
  folded: Schema.Record(Schema.String, Schema.Boolean),
  /** Whether the footer's prototype note was dismissed. */
  noteHidden: Schema.Boolean,
  /** The keyboard shortcuts overlay. */
  help: Schema.Boolean,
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
    }),
  ),
  /** The pane of an agent's page that last held focus, by terminal address: what ⌘⇧Enter expands. */
  focusedPane: Schema.NullOr(Schema.String),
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
   * Appearance: System, Light or Dark; the theme for each scheme; what the
   * device's own scheme is now; and per theme, its texture, backdrop and dim.
   * The real app keeps all but `systemDark` in ui_state on the server.
   */
  appearance: Schema.Struct({
    mode: Schema.Literals(["system", "light", "dark"]),
    light: Schema.String,
    dark: Schema.String,
    systemDark: Schema.Boolean,
    prefs: Schema.Record(
      Schema.String,
      Schema.Struct({ texture: Texture, backdrop: Schema.String, dim: Schema.Number }),
    ),
  }),
  /** Themes the person imported or duplicated; here in memory, server-side in the real app. */
  customThemes: Schema.Array(ThemeDef),
  /** The texture images for the active theme, as blob URLs, and what they were drawn for. */
  fx: Schema.Struct({ key: Schema.String, glow: Schema.String, grain: Schema.String }),
  /** The theme whose card Settings › Appearance has open, and the custom one being edited. */
  themeCard: Schema.String,
  editingTheme: Schema.NullOr(Schema.String),
  importProblems: Schema.Array(Schema.String),
  /** Chat or Terminal, per agent: what its page shows. */
  agentView: Schema.Record(Schema.String, Schema.Literals(["chat", "terminal"])),
  /** Open disclosures in a chat (thinking, tool calls, runs, tasks, the todo dock), by `<agent>:<event>`. */
  chatOpen: Schema.Record(Schema.String, Schema.Boolean),
  /** Counts everything the mock makes, so each gets a fresh id. */
  made: Schema.Number,
})
export type AppModel = typeof AppModel.Type

export const draftOf = (model: AppModel, key: string): string => model.drafts[key] ?? ""

export const allThemes = (model: AppModel): ReadonlyArray<ThemeDef> => [
  ...builtInThemes,
  ...model.customThemes,
]

export const themeById = (model: AppModel, id: string): ThemeDef =>
  allThemes(model).find((theme) => theme.id === id) ?? builtInThemes[0]!

/** The theme on screen: the mode's, with System following the device. */
export const activeTheme = (model: AppModel): ThemeDef => {
  const a = model.appearance
  const dark = a.mode === "dark" || (a.mode === "system" && a.systemDark)
  return themeById(model, dark ? a.dark : a.light)
}

/** A theme's texture, backdrop and dim: the person's choice, else the theme's defaults. */
export const prefsOf = (model: AppModel, theme: ThemeDef) =>
  model.appearance.prefs[theme.id] ?? {
    texture: theme.texture,
    backdrop: theme.backdrop,
    dim: theme.dim,
  }

/** What an agent's page shows: its choice, else Chat for a Claude Code agent and Terminal for anything else. */
export const viewOf = (
  model: AppModel,
  terminal: {
    readonly name: string | null
    readonly address: string
    readonly program: string | null
    readonly labels: Readonly<Record<string, string>>
  },
): "chat" | "terminal" =>
  model.agentView[terminal.name ?? terminal.address] ??
  (terminal.program === "claude" && terminal.labels["lasso.kind"] !== "terminal"
    ? "chat"
    : "terminal")
