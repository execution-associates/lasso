import { Command, Component, Router, Subscription } from "@effect/ui"
import { defaultKinds } from "./domain/notify.ts"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import type { Terminal } from "./protocol.ts"
import { AgentView } from "./agent/Agent.ts"
import { termInput } from "./agent/Screen.ts"
import { slashCommands } from "./agent/Chat.ts"
import { clampSplit, splitBox, splitDefault, splitDefaultBelow } from "./agent/Splits.ts"
import { BotView } from "./bot/Bot.ts"
import {
  agentById,
  agents,
  childrenOf,
  parentOf,
  asksTrust,
  permissionOf,
  finished,
  idOf,
  isBot,
  parkable,
  projectOf,
  questionOf,
  questionsOf,
  quiet,
  statusLine,
  titleOf,
  waiting,
} from "./domain/fleet.ts"
import type { Message } from "./domain/parley.ts"
import { cannedReply, seed } from "./domain/seed.ts"
import type { AgentDetail, ChatEvent, Line, World } from "./domain/world.ts"
import { AppMessage } from "./messages.ts"
import { activeTheme, allThemes, AppModel, draftOf, prefsOf, themeById, viewOf } from "./model.ts"
import { drawGlow, drawGrain, PLATE, STRENGTH } from "./domain/character.ts"
import { builtInThemes, parseTheme, themeVars, type ThemeDef } from "./domain/themes.ts"
import { cardRefs, currentQuestion } from "./now/Cards.ts"
import { Creator, remembered as rememberedCreator } from "./now/Creator.ts"
import { NowView } from "./now/Now.ts"
import { openThreadOf } from "./bot/Bot.ts"
import { Help } from "./shell/Help.ts"
import {
  agentRoute,
  AppRoute,
  botRoute,
  type BotTab,
  nowRoute,
  placeOf,
  type SettingsSection,
  settingsRoute,
  threadRoute,
} from "./routes.ts"
import { SettingsView } from "./settings/Settings.ts"
import { AgentsList, BotsList } from "./shell/Lists.ts"
import { Menu, type MenuItem } from "./ui/Menu.ts"
import { buttonClass, ButtonLink } from "./ui/Button.ts"
import { Palette, type PaletteItem } from "./shell/Palette.ts"
import { Rail, RailStrip, TabBar } from "./shell/Rail.ts"
import { UsageFooter } from "./shell/Usage.ts"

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
      const [glow, grain] = await Promise.all([drawGlow(a, b, c, light, k), drawGrain(light, k)])
      return AppMessage.TexturesDrawn({ key, glow, grain })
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

/** What the texture images are drawn for: a change in any of it draws them again. */
const textureKey = (model: AppModel): string => {
  const theme = activeTheme(model)
  return JSON.stringify([
    theme.id,
    theme.ansi.blue,
    theme.ansi.magenta,
    theme.ansi.yellow,
    theme.ui.panelBg,
    prefsOf(model, theme).texture,
  ])
}

/** The command that draws the texture for the model, when what is on screen is not already it. */
const retexture = (model: AppModel) => {
  const key = textureKey(model)
  if (key === model.fx.key) return null
  const theme = activeTheme(model)
  const k = STRENGTH[prefsOf(model, theme).texture]
  return RenderTexture.make({
    key,
    a: theme.ansi.blue,
    b: theme.ansi.magenta,
    c: theme.ansi.yellow,
    light: theme.scheme === "light",
    k,
  })
}

/** Puts text on the clipboard where the browser allows it; a sandboxed frame may not. */
export const CopyText = Command.make(
  "app/CopyText",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(async () => {
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        // Not allowed here: the link is on screen to copy by hand.
      }
      return Component.noop
    }),
)

/** Sends `message` back after `ms`: the mock's stand-in for a server answering later. */
export const Later = Command.make(
  "app/Later",
  { args: { ms: Schema.Number, message: AppMessage } },
  ({ ms, message }) => Effect.sleep(ms).pipe(Effect.as(message)),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)
const replace = (route: AppRoute) => Router.replace(AppRoute, route).pipe(Command.asNoop)

/** A notice's Open or Undo: an accent text control, 28px. */
const noticeActionClass =
  "text-button notice-undo inline-flex h-control cursor-pointer items-center px-1 text-13 text-accent underline underline-offset-4 hover:text-strong"

/** How long a notice stays at the foot of the screen. */
const noticeFor = "5 seconds"

// ---------------------------------------------------------------------------
// The world, changed. Each helper returns a new world.

const withTerminal = (
  world: World,
  address: string,
  f: (terminal: Terminal) => Terminal,
): World => ({
  ...world,
  terminals: world.terminals.map((terminal) =>
    terminal.address === address ? f(terminal) : terminal,
  ),
})

const withDetail = (
  world: World,
  address: string,
  f: (detail: AgentDetail) => AgentDetail,
): World => {
  const detail = world.details[address]
  return detail ? { ...world, details: { ...world.details, [address]: f(detail) } } : world
}

/** What a plain or child terminal holds beyond its record: nothing of an agent's. */
const emptyDetail: AgentDetail = {
  model: "",
  profile: "",
  screen: [],
  files: [],
  dirty: false,
  steps: [],
  finish: "",
}

/** A child terminal of `parent`: `hc run --bg` inside it, by the agent or by the person. */
const childTerminal = (
  parent: Terminal,
  address: string,
  name: string,
  command: string,
  by: "agent" | "you",
): Terminal => ({
  address,
  name,
  title: command === "" ? "shell" : command,
  cwd: parent.cwd,
  program: command === "" ? "bash" : (command.split(/\s+/)[0] ?? "bash"),
  live: true,
  status: null,
  statusMs: Date.parse(new Date().toISOString()),
  turn: 0,
  labels: {
    "lasso.kind": "terminal",
    "lasso.project": parent.labels["lasso.project"] ?? "~",
    "lasso.parent": parent.address,
    "lasso.by": by,
    "lasso.command": command,
  },
  cols: 120,
  rows: 40,
  createdMs: Date.now(),
})

/** The model with one agent's split arrangement changed. */
const arrange = (
  model: AppModel,
  id: string,
  change: Partial<{ size: number; tab: number; pane: number; expanded: string | null }>,
): AppModel => ({
  ...model,
  splits: {
    ...model.splits,
    [id]: {
      size: shownDefault(model),
      tab: 0,
      pane: 0,
      expanded: null,
      ...model.splits[id],
      ...change,
    },
  },
})

/** The split size an agent shows before it is moved: the same rule the view draws by (Splits.ts). */
const shownDefault = (model: AppModel): number => {
  const place = placeOf(model.route)
  const beside =
    place.kind === "agent" &&
    place.tab === "terminal" &&
    (model.railOpen ? model.atLeast1440 : model.atLeast1248)
  return beside ? splitDefault : splitDefaultBelow
}

/**
 * New lines on a terminal's screen. A session the chat view reads from its
 * transcript gets the same turn there: the mock's stand-in for the JSONL
 * growing as the TUI writes it.
 */
const withLines = (world: World, address: string, lines: ReadonlyArray<Line>): World =>
  withDetail(world, address, (detail) => ({
    ...detail,
    screen: [...detail.screen, ...lines],
    ...(detail.chat ? { chat: [...detail.chat, ...lines.flatMap(chatEventOf)] } : {}),
  }))

const chatEventOf = (line: Line): Array<ChatEvent> => {
  switch (line.kind) {
    case "prompt":
      return [{ kind: "user", text: line.text }]
    case "say":
      return [{ kind: "text", text: line.text }]
    case "tool": {
      const match = /^(\w+)\((.*)\)$/.exec(line.text)
      return [
        {
          kind: "tool",
          name: match?.[1] ?? "Tool",
          target: match?.[2] ?? line.text,
          input: match?.[2] ?? line.text,
        },
      ]
    }
    case "ok":
    case "err":
      return [{ kind: "note", text: line.text }]
    default:
      return []
  }
}

const working =
  (now: number) =>
  (terminal: Terminal): Terminal => ({
    ...terminal,
    status: { state: "working", kind: null, msg: null },
    statusMs: now,
  })

const withoutTerminal = (world: World, address: string): World => ({
  ...world,
  terminals: world.terminals.filter((terminal) => terminal.address !== address),
})

/** A parked record of an agent, its terminal gone. */
const parked = (world: World, terminal: Terminal, id: number, now: number): World => ({
  ...withoutTerminal(world, terminal.address),
  parked: [
    {
      id,
      title: titleOf(terminal),
      cwd: terminal.cwd ?? "",
      machine: null,
      labels: terminal.labels,
      summary: statusLine(terminal, undefined),
      parkedMs: now,
    },
    ...world.parked,
  ],
})

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24)

/** A title from a prompt: its first sentence, short. */
const titleFrom = (prompt: string) => {
  const first = prompt.split(/(?<=[.!?])\s/)[0] ?? prompt
  const clean = first.replace(/[.!?]$/, "")
  return clean.length > 56 ? `${clean.slice(0, 53).trimEnd()}…` : clean
}

/** What a bot says after the person answered one of its asks. */
const afterAsk = (bot: string, option: string, question: string): string => {
  if (option === "approve")
    return "Paid **$42.18** from the EXA card. The receipt is filed in Odoo under *EXA · Cloudflare*."
  if (option === "decline")
    return "Okay, I won't pay it. I'll remind you on December 2, a day before it's due."
  if (option === "allow")
    return "Thanks. Five runs this week, 31 km in all. The plan is in `meals/week-49.md`."
  if (option === "deny")
    return "Understood. I'll plan from last week's load instead and mark it as an estimate."
  return cannedReply(bot, `${question} ${option}`)
}

// ---------------------------------------------------------------------------

/** Every agent, bot and section the palette can reach, and its actions. */
const paletteItems = (model: AppModel): ReadonlyArray<PaletteItem> => {
  const world = model.world
  const items: Array<PaletteItem> = []
  for (const one of waiting(world)) {
    if (one.kind === "agent") {
      const question = questionOf(one.terminal)
      items.push({
        id: `agent:${idOf(one.terminal)}`,
        label: question ? `Answer ${titleOf(one.terminal)}` : `Review ${titleOf(one.terminal)}`,
        hint: question?.text ?? statusLine(one.terminal, undefined),
        group: "Needs you",
      })
    } else {
      items.push({
        id: `ask:${one.ask.id}`,
        label: `Answer ${one.ask.bot}`,
        hint: one.ask.question,
        group: "Needs you",
      })
    }
  }
  for (const terminal of agents(world)) {
    items.push({
      id: `agent:${idOf(terminal)}`,
      label: titleOf(terminal),
      hint: projectOf(terminal),
      group: "Agents",
    })
  }
  for (const bot of world.bots) {
    items.push({
      id: `bot:${bot.name}`,
      label: bot.name,
      hint: world.roles[bot.name] ?? "",
      group: "Bots",
    })
  }
  const sections: ReadonlyArray<[SettingsSection, string]> = [
    ["models", "Models: profiles and providers"],
    ["machines", "Machines"],
    ["appearance", "Appearance: themes and texture"],
    ["access", "Access: the front door"],
    ["notifications", "Notifications"],
    ["projects", "Projects"],
  ]
  for (const [section, label] of sections) {
    items.push({ id: `settings:${section}`, label, hint: "Settings", group: "Settings" })
  }
  items.push({ id: "now", label: "Go to Now", hint: "Home", group: "Actions" })
  for (const project of world.projects) {
    items.push({
      id: `new:${project.path}`,
      label: `New agent in ${project.name}`,
      hint: project.path,
      group: "Actions",
    })
    items.push({
      id: `term:${project.path}`,
      label: `New terminal in ${project.name}`,
      hint: project.path,
      group: "Actions",
    })
  }
  items.push({
    id: "park-quiet",
    label: "Park all quiet",
    hint: `${quiet(world, model.seen).filter(parkable).length} agents`,
    group: "Actions",
  })
  items.push({
    id: "park-done",
    label: "Park all done",
    hint: `${finished(world, model.seen).filter(parkable).length} agents`,
    group: "Actions",
  })
  return items
}

const menuItemsOf = (
  model: AppModel,
  target: string,
): { label: string; items: ReadonlyArray<MenuItem> } => {
  const [raw = "", id = ""] = target.split(/:(.*)/s)
  // "agentf"/"botf": the ⋯ of a header too narrow for its toggles, which it then carries.
  const folded = raw === "agentf" || raw === "botf"
  const kind = folded ? raw.slice(0, -1) : raw
  if (kind === "appearance") {
    const mode = model.appearance.mode
    return {
      label: "Appearance",
      items: [
        {
          id: "system",
          label: "System",
          danger: false,
          icon: "system",
          checked: mode === "system",
        },
        { id: "light", label: "Light", danger: false, icon: "sun", checked: mode === "light" },
        { id: "dark", label: "Dark", danger: false, icon: "moon", checked: mode === "dark" },
        {
          id: "settings",
          label: "Appearance settings…",
          danger: false,
          icon: "settings",
          apart: true,
        },
      ],
    }
  }
  if (kind === "agent") {
    const terminal = agentById(model.world, id)
    if (!terminal) return { label: id, items: [] }
    const here = placeOf(model.route)
    const onPage = here.kind === "agent" && here.id === id
    return {
      label: titleOf(terminal),
      items: [
        // The same menu on a row's ⋯, its right click and the header's ⋯: open it, its views, then what ends it.
        ...(onPage ? [] : [{ id: "open", label: "Open", danger: false }]),
        ...(terminal.program === "claude"
          ? [
              viewOf(model, terminal) === "chat" || !onPage
                ? { id: "view:terminal", label: "Terminal", danger: false }
                : { id: "view:chat", label: "Chat", danger: false },
            ]
          : []),
        ...((model.world.details[terminal.address]?.files.length ?? 0) > 0
          ? [
              {
                id: "changes",
                label:
                  onPage && here.kind === "agent" && here.tab === "changes"
                    ? "Hide changes"
                    : "Changes",
                danger: false,
              },
            ]
          : []),
        ...(folded && parentOf(terminal) === undefined
          ? [{ id: "split", label: "Split", danger: false }]
          : []),
        ...(parkable(terminal) ? [{ id: "park", label: "Park", danger: false, apart: true }] : []),
        { id: "close", label: "Close", danger: true, apart: !parkable(terminal) },
      ],
    }
  }
  const bot = model.world.bots.find((one) => one.name === id)
  if (!bot) return { label: id, items: [] }
  const running = bot.terminal !== null && !bot.held
  const here = placeOf(model.route)
  const onPage = here.kind === "bot" && here.name === id
  return {
    label: bot.name,
    // The same everywhere: its places (the chat, its Setup, jobs, terminal), then start, stop, restart.
    items: [
      { id: "nav:threads", label: onPage ? "Chat" : "Open", danger: false },
      { id: "nav:setup", label: "Settings", danger: false },
      { id: "nav:jobs", label: "Jobs", danger: false },
      { id: "nav:terminal", label: "Terminal", danger: false },
      running
        ? { id: "stop", label: "Stop", danger: false, apart: true }
        : { id: "start", label: "Start", danger: false, apart: true },
      ...(running ? [{ id: "restart", label: "Restart", danger: false }] : []),
    ],
  }
}

export const AppProps = Schema.Struct({ route: AppRoute, now: Schema.Number })

/**
 * The prototype's root: it holds the whole mock world and the person's
 * place in it, and picks the screen the route names. Child components keep
 * only what is theirs alone: the launcher's fields, the palette's query,
 * a menu's focus, the job form.
 */
export const App = Html.component({
  name: "App",
  props: AppProps,
  model: AppModel,
  message: AppMessage,
  // The world is the mock's and the route is the URL's: neither comes from history.
  restore: false,
}).make({
  init: ($) => {
    const initial: AppModel = {
      world: seed($.props.now),
      route: $.props.route,
      now: $.props.now,
      narrow: false,
      railOpen: true,
      palette: false,
      menu: null,
      menus: 0,
      confirm: null,
      seen: {},
      drafts: {},
      files: {},
      typing: {},
      replying: {},
      picks: {},
      answering: null,
      revealed: {},
      envForm: null,
      moving: null,
      pending: null,
      invited: {},
      mcpEditing: {},
      quietOpen: true,
      parkedOpen: false,
      notice: null,
      creator: { open: false, kind: "git", preset: "", n: 0, opened: $.props.now },
      made: 100,
      appearance: {
        mode: "system",
        light: "ocai",
        dark: "execution-associates",
        systemDark: true,
        prefs: {},
      },
      customThemes: [],
      fx: { key: "", glow: "", grain: "" },
      themeCard: "execution-associates",
      editingTheme: null,
      importProblems: [],
      splits: {},
      agentView: {},
      chatOpen: {},
      focusedPane: null,
      drag: null,
      atLeast1440: false,
      atLeast1248: false,
      focusCard: 0,
      expanded: {},
      threadsOpen: false,
      folded: {},
      noteHidden: false,
      help: false,
    }
    const start = $.set(initial)
    const tag = $.props.route._tag
    // The texture is drawn for the theme the page opens on; the device's scheme may change it a moment later.
    const draw = retexture(initial)
    const drawn = draw ? start.run(draw) : start
    return tag === "Home" || tag === "NotFound" ? drawn.run(replace(nowRoute)) : drawn
  },
  update: ($, message) => {
    // A menu's choice acts on the model with the menu already gone.
    const model = message._tag === "ChoseMenu" ? { ...$.model, menu: null } : $.model
    const world = model.world
    const now = model.now

    /** The model with a notice at the foot; with `undo`, the world it can go back to. */
    const notice = (
      next: AppModel,
      text: string,
      undo: World | null = null,
      open: string | null = null,
    ): AppModel => ({
      ...next,
      notice: { text, n: next.made + 1, undo, open },
      made: next.made + 1,
    })

    const leaveIfOn = (id: string) => {
      const place = placeOf(model.route)
      return place.kind === "agent" && place.id === id
    }

    const park = (ids: ReadonlyArray<string>) => {
      let next = world
      let made = model.made
      const names: Array<string> = []
      for (const id of ids) {
        const terminal = agentById(next, id)
        if (!terminal || !parkable(terminal)) continue
        made += 1
        next = parked(next, terminal, made, now)
        names.push(titleOf(terminal))
      }
      if (names.length === 0) return model
      const text =
        names.length === 1
          ? `Parked ${names[0]}. Resume it from Parked.`
          : `Parked ${names.length} agents. Resume them from Parked.`
      const updated = notice({ ...model, world: next, made }, text, world)
      return ids.some(leaveIfOn) ? $.set(updated).run(go(nowRoute)) : updated
    }

    /** Closes an agent; `children` says what happens to its child terminals: closed with it, or kept on their own. */
    const close = (id: string, confirmed: boolean, children: "close" | "keep" = "close") => {
      const terminal = agentById(world, id)
      if (!terminal) return $.set({ ...model, confirm: null })
      const detail = world.details[terminal.address]
      const kids = childrenOf(world, terminal.address)
      if ((detail?.dirty || kids.length > 0) && !confirmed)
        return $.set({ ...model, confirm: id, menu: null })
      const rest: World =
        children === "close"
          ? { ...world, terminals: world.terminals.filter((t) => parentOf(t) !== terminal.address) }
          : {
              ...world,
              terminals: world.terminals.map((t) =>
                parentOf(t) === terminal.address
                  ? {
                      ...t,
                      labels: Object.fromEntries(
                        Object.entries(t.labels).filter(([key]) => key !== "lasso.parent"),
                      ),
                    }
                  : t,
              ),
            }
      const kept = terminal.labels["lasso.checkout"]
      const text =
        terminal.program !== "claude"
          ? `Closed the shell ${titleOf(terminal)}.`
          : detail?.dirty
            ? `Closed ${titleOf(terminal)}. Its worktree has uncommitted changes, so it stays at ${kept ?? terminal.cwd}.`
            : kept
              ? `Closed ${titleOf(terminal)} and removed its clean, merged worktree.`
              : `Closed ${titleOf(terminal)}.`
      // The close is held for the five seconds its Undo shows.
      const also =
        kids.length === 0
          ? ""
          : children === "close"
            ? ` and its ${kids.length === 1 ? "terminal" : `${kids.length} terminals`}`
            : ""
      const updated = notice(
        { ...model, world: withoutTerminal(rest, terminal.address), confirm: null },
        text.replace(/\.$/, `${also}.`),
        world,
      )
      return leaveIfOn(id) ? $.set(updated).run(go(nowRoute)) : $.set(updated)
    }

    const finishLater = (address: string, ms: number) =>
      Later.make({ ms, message: AppMessage.LaterFinishedTurn({ address }) })

    /** Changes a blocked agent's dialog into work, with a line on its screen saying what was chosen. */
    /** `resume`, on a model the caller has already changed. Says what was sent, with Undo. */
    const resumeFrom = (
      base: AppModel,
      id: string,
      lines: ReadonlyArray<Line>,
      ms: number,
      said?: string,
    ) => {
      const terminal = agentById(world, id)
      if (!terminal) return $.set(base)
      const next = withLines(
        withTerminal(world, terminal.address, working(now)),
        terminal.address,
        lines,
      )
      return $.set(
        notice({ ...base, world: next }, said ?? `Answered ${titleOf(terminal)}.`, world),
      ).run(finishLater(terminal.address, ms))
    }

    const resume = (id: string, lines: ReadonlyArray<Line>, ms: number, said?: string) =>
      resumeFrom(model, id, lines, ms, said)

    const startBot = (name: string) => {
      const next = {
        ...world,
        bots: world.bots.map((bot) =>
          bot.name === name
            ? {
                ...bot,
                held: false,
                terminal: null,
                status: { state: "starting", kind: null, msg: null },
              }
            : bot,
        ),
      }
      return $.set({ ...model, world: next }).run(
        Later.make({ ms: 2400, message: AppMessage.LaterBotUp({ name }) }),
      )
    }

    /** A shell child in the agent's folder, started by the person, focused at once. */
    const split = (id: string) => {
      const parent = agentById(world, id)
      if (!parent || parentOf(parent) !== undefined) return $.set({ ...model, menu: null })
      const made = model.made + 1
      const address = `t${made}`
      const child = childTerminal(parent, address, `${id}-sh${made}`, "", "you")
      const kids = childrenOf(world, parent.address).length
      const next: World = {
        ...world,
        terminals: [...world.terminals, child],
        details: { ...world.details, [address]: { ...emptyDetail } },
      }
      return $.set(
        arrange({ ...model, world: next, made, menu: null }, id, { tab: kids, pane: kids + 1 }),
      ).run(HtmlCommand.focus(termInput(address), () => Component.noop))
    }

    /** A plain terminal, from the new dialog's Terminal kind: started and opened. */
    const createTerminal = (made_: {
      title: string
      project: string
      cwd: string
      machine: string
      command: string
    }) => {
      const made = model.made + 1
      const address = made_.machine === "titan" ? `t${made}` : `${made_.machine}/t${made}`
      const name = `term-${made}`
      const program = made_.command === "" ? "bash" : (made_.command.split(/\s+/)[0] ?? "bash")
      const terminal: Terminal = {
        address,
        name,
        title: made_.title,
        cwd: made_.cwd,
        program,
        live: true,
        status: null,
        statusMs: now,
        turn: 0,
        labels: {
          "lasso.kind": "terminal",
          "lasso.project": made_.project,
          "lasso.command": made_.command,
        },
        cols: 120,
        rows: 40,
        createdMs: now,
      }
      const next: World = {
        ...world,
        terminals: [...world.terminals, terminal],
        details: {
          ...world.details,
          [address]: {
            ...emptyDetail,
            screen: made_.command === "" ? [] : [{ kind: "dim", text: `$ ${made_.command}` }],
          },
        },
      }
      return $.set(
        notice(
          { ...model, world: next, made, creator: { ...model.creator, open: false } },
          `Opened ${made_.title}`,
        ),
      ).run(go(agentRoute(name)))
    }

    /** Opens the creator, or, open already, switches its kind as ⌘O and ⌘⇧O do today. */
    const openCreator = (
      base: AppModel,
      kind: "git" | "scratch" | "terminal" | "last",
      path: string,
    ) => {
      if (base.creator.open && path === "") {
        return kind === "last"
          ? $.set(base)
          : $.set({ ...base, creator: { ...base.creator, kind } })
      }
      const chosen = kind === "last" ? (rememberedCreator().kind ?? "git") : kind
      return $.set({
        ...base,
        palette: false,
        help: false,
        menu: null,
        creator: {
          open: true,
          kind: path !== "" && kind !== "terminal" ? "git" : chosen,
          preset: path,
          n: base.creator.n + 1,
          opened: now,
        },
      })
    }

    const stopBot = (name: string) => {
      const bot = world.bots.find((one) => one.name === name)
      if (!bot) return $.set(model)
      const next: World = {
        ...world,
        bots: world.bots.map((one) =>
          one.name === bot.name ? { ...one, held: true, terminal: null, status: null } : one,
        ),
        terminals: world.terminals.map((t) =>
          t.address === bot.terminal ? { ...t, live: false } : t,
        ),
      }
      return $.set(
        notice(
          { ...model, world: next },
          `Stopped ${bot.name}. Lasso leaves it alone until you start it.`,
          world,
        ),
      )
    }

    const reply = (thread: string, text: string, ms = 1500) =>
      Later.make({ ms, message: AppMessage.LaterBotReplied({ thread, text }) })

    const person = (thread: string, text: string): Message => ({
      id: `m${model.made + 1}`,
      thread_id: thread,
      cursor: String(model.made + 1),
      role: "person",
      text,
      done: true,
      created_at: new Date(now).toISOString(),
    })

    const answerAsk = (askId: string, option: string, words: string) => {
      const ask = world.asks.find((one) => one.id === askId)
      if (!ask) return model
      const label = ask.options.find((one) => one.id === option)?.label ?? words
      const next: World = {
        ...world,
        asks: world.asks.map((one) =>
          one.id === askId ? { ...one, state: "answered" as const } : one,
        ),
        messages: [...world.messages, person(ask.thread_id, label)],
      }
      const updated = notice(
        {
          ...model,
          world: next,
          made: model.made + 1,
          typing: { ...model.typing, [ask.thread_id]: true },
          replying: { ...model.replying, [askId]: false },
          drafts: { ...model.drafts, [`ask:${askId}`]: "" },
        },
        `Answered ${ask.bot}: ${label}`,
        world,
      )
      return $.set(updated).run(reply(ask.thread_id, afterAsk(ask.bot, option, label), 1800))
    }

    switch (message._tag) {
      case "ChangedRoute": {
        const route = message.route
        if (route._tag === "Home" || route._tag === "NotFound") {
          return $.set({ ...model, route }).run(replace(nowRoute))
        }
        const place = placeOf(route)
        let seen = model.seen
        let unread = world.unread
        if (place.kind === "agent") {
          const terminal = agentById(world, place.id)
          if (terminal) seen = { ...seen, [terminal.address]: terminal.turn }
        }
        if (place.kind === "bot" && place.tab === "threads") {
          const open = openThreadOf(model, place.name, place.thread)
          if (open) unread = { ...unread, [open.id]: 0 }
        }
        return $.set({
          ...model,
          route,
          seen,
          world: { ...world, unread },
          menu: null,
          palette: false,
          threadsOpen: false,
          help: false,
        })
      }
      case "ClickedGo":
        return $.run(go(message.route))
      case "Ticked":
        return $.set({ ...model, now: message.now })
      case "ChangedNarrow":
        return $.set({ ...model, narrow: message.narrow })
      case "ToggledRail":
        return $.set({ ...model, railOpen: !model.railOpen })
      case "OpenedPalette":
        return $.set({ ...model, palette: true, menu: null })
      case "DismissedPalette":
        return $.set({ ...model, palette: false })
      case "ChosePalette": {
        const closed = { ...model, palette: false }
        const [kind, rest = ""] = message.id.split(/:(.*)/s)
        switch (kind) {
          case "agent":
            return $.set(closed).run(go(agentRoute(rest)))
          case "bot":
            return $.set(closed).run(go(botRoute(rest)))
          case "settings":
            return $.set(closed).run(go(settingsRoute(rest as SettingsSection)))
          case "ask": {
            const ask = world.asks.find((one) => one.id === rest)
            return ask ? $.set(closed).run(go(threadRoute(ask.bot, ask.thread_id))) : $.set(closed)
          }
          case "new":
            return openCreator(closed, "git", rest)
          case "term":
            return openCreator(closed, "terminal", rest)
          case "park-quiet":
            return park(quiet(world, model.seen).map(idOf))
          case "park-done":
            return park(finished(world, model.seen).map(idOf))
          default:
            return $.set(closed).run(go(nowRoute))
        }
      }
      case "PressedNext": {
        const all = waiting(world)
        if (all.length === 0) return $.run(go(nowRoute))
        const place = placeOf(model.route)
        const at = all.findIndex((one) =>
          one.kind === "agent"
            ? place.kind === "agent" && place.id === idOf(one.terminal)
            : place.kind === "bot" && place.thread === one.ask.thread_id,
        )
        const next = all[(at + 1) % all.length]!
        return $.run(
          go(
            next.kind === "agent"
              ? agentRoute(idOf(next.terminal))
              : threadRoute(next.ask.bot, next.ask.thread_id),
          ),
        )
      }
      case "OpenedMenu":
        return $.set({
          ...model,
          menu: { target: message.target, x: message.x, y: message.y, n: model.menus + 1 },
          menus: model.menus + 1,
        })
      case "DismissedMenu":
        return model.menu?.n === message.n ? $.set({ ...model, menu: null }) : model
      case "ChoseMenu": {
        const [raw = "", id = ""] = message.target.split(/:(.*)/s)
        const kind = raw === "agentf" || raw === "botf" ? raw.slice(0, -1) : raw
        const closed = { ...model, menu: null }
        if (kind === "appearance") {
          return message.id === "settings"
            ? $.set(closed).run(go(settingsRoute("appearance")))
            : message.id === "system" || message.id === "light" || message.id === "dark"
              ? $.set(closed).run(
                  Later.make({ ms: 0, message: AppMessage.PickedMode({ mode: message.id }) }),
                )
              : $.set(closed)
        }
        if (kind === "agent") {
          switch (message.id) {
            case "open":
              return $.set(closed).run(go(agentRoute(id)))
            case "park":
              return park([id])
            case "split":
              return split(id)
            case "view:chat":
            case "view:terminal": {
              const terminal = agentById(world, id)
              const key = terminal ? (terminal.name ?? terminal.address) : id
              return $.set({
                ...closed,
                agentView: {
                  ...model.agentView,
                  [key]: message.id === "view:chat" ? "chat" : "terminal",
                },
              }).run(go(agentRoute(id)))
            }
            case "changes": {
              const here = placeOf(model.route)
              return $.set(closed).run(
                go(
                  agentRoute(
                    id,
                    here.kind === "agent" && here.tab === "changes" ? "terminal" : "changes",
                  ),
                ),
              )
            }
            default:
              return close(id, false)
          }
        }
        if (message.id.startsWith("nav:")) {
          return $.set(closed).run(go(botRoute(id, message.id.slice(4) as BotTab)))
        }
        switch (message.id) {
          case "open":
            return $.set(closed).run(go(botRoute(id)))
          case "start":
          case "restart":
            return startBot(id)
          default:
            return stopBot(id)
        }
      }
      case "ConfirmedClose":
        return close(message.id, true)
      case "ConfirmedCloseOnly":
        return close(message.id, true, "keep")
      case "ChangedWide":
        return $.set(
          message.at === "1440"
            ? { ...model, atLeast1440: message.on }
            : { ...model, atLeast1248: message.on },
        )
      case "ToggledAgentView":
        return $.set({ ...model, agentView: { ...model.agentView, [message.id]: message.view } })
      case "PressedAgentView": {
        const place = placeOf(model.route)
        const terminal = place.kind === "agent" ? agentById(world, place.id) : undefined
        if (!terminal || terminal.program !== "claude") return model
        const id = idOf(terminal)
        return $.set({
          ...model,
          agentView: {
            ...model.agentView,
            [id]: viewOf(model, terminal) === "chat" ? "terminal" : "chat",
          },
        })
      }
      case "ToggledChatItem":
        return $.set({
          ...model,
          chatOpen: { ...model.chatOpen, [message.key]: !model.chatOpen[message.key] },
        })
      case "AttachedPath": {
        const path = draftOf(model, `attach:${message.id}`).trim()
        if (path === "") return model
        const key = `chat:${message.id}`
        const draft = draftOf(model, key)
        // As Orca does: the file goes in as its path, which the agent reads.
        return $.set({
          ...model,
          drafts: {
            ...model.drafts,
            [key]: draft === "" ? path : `${draft.trimEnd()} ${path}`,
            [`attach:${message.id}`]: "",
          },
          chatOpen: { ...model.chatOpen, [`${message.id}:attach`]: false },
        })
      }
      case "SentChat": {
        const terminal = agentById(world, message.id)
        const key = `chat:${message.id}`
        const text = draftOf(model, key).trim()
        if (!terminal || text === "") return model
        const drafts = { ...model.drafts, [key]: "" }
        const command = slashCommands.find(
          (one) => text === one.name || text.startsWith(`${one.name} `),
        )
        if (command) {
          const said =
            command.name === "/compact"
              ? "Compacted the conversation: 41k tokens down to 6k."
              : command.name === "/clear"
                ? "Cleared the conversation."
                : command.name === "/model"
                  ? `Model: ${world.details[terminal.address]?.model ?? "claude-opus-5-5"}`
                  : "Reviewing the branch's changes."
          const next = withDetail(
            withLines(world, terminal.address, [{ kind: "dim", text }]),
            terminal.address,
            (detail) =>
              detail.chat
                ? { ...detail, chat: [...detail.chat, { kind: "note" as const, text: said }] }
                : detail,
          )
          return $.set({ ...model, world: next, drafts })
        }
        // Typed into the session's terminal: a bracketed paste, then Enter.
        const next = withLines(
          withTerminal(world, terminal.address, working(now)),
          terminal.address,
          [{ kind: "prompt", text }],
        )
        return $.set({ ...model, world: next, drafts }).run(finishLater(terminal.address, 10000))
      }
      case "InterruptedAgent": {
        const terminal = agentById(world, message.id)
        if (!terminal || terminal.status?.state !== "working") return model
        const next = withDetail(
          withLines(
            withTerminal(world, terminal.address, (t) => ({
              ...t,
              status: { state: "idle", kind: null, msg: null },
              statusMs: now,
            })),
            terminal.address,
            [{ kind: "err", text: "Interrupted by user" }],
          ),
          terminal.address,
          (detail) =>
            detail.chat
              ? {
                  ...detail,
                  chat: [
                    ...detail.chat.filter(
                      (e, i, all) => !(i === all.length - 1 && e.kind === "note"),
                    ),
                    { kind: "interrupted" as const },
                  ],
                }
              : detail,
        )
        return $.set({ ...model, world: next })
      }
      case "ClickedSplit":
        return split(message.id)
      case "PressedSplit": {
        const place = placeOf(model.route)
        return place.kind === "agent" ? split(place.id) : model
      }
      case "ClosedChild": {
        const child = world.terminals.find((t) => t.address === message.address)
        if (!child) return model
        const parent = world.terminals.find((t) => t.address === parentOf(child))
        // Closing the expanded child brings the split back.
        const restored =
          parent && model.splits[idOf(parent)]?.expanded === child.address
            ? arrange(model, idOf(parent), { expanded: null })
            : model
        return $.set(
          notice(
            { ...restored, world: withoutTerminal(world, child.address) },
            `Closed ${titleOf(child)}.`,
            world,
          ),
        )
      }
      case "ToggledPaneExpand": {
        const now = model.splits[message.id]?.expanded ?? null
        return $.set(
          arrange(model, message.id, {
            expanded: now === message.address ? null : message.address,
          }),
        )
      }
      case "RestoredSplit":
        return $.set(arrange(model, message.id, { expanded: null }))
      case "FocusedPane":
        return model.focusedPane === message.address
          ? model
          : $.set({ ...model, focusedPane: message.address })
      case "PressedExpand": {
        const place = placeOf(model.route)
        if (place.kind !== "agent" || model.narrow) return model
        const parent = agentById(world, place.id)
        if (!parent) return model
        const kids = childrenOf(world, parent.address)
        if (kids.length === 0) return model
        const expanded = model.splits[place.id]?.expanded ?? null
        if (expanded !== null) return $.set(arrange(model, place.id, { expanded: null }))
        const focused = model.focusedPane
        const target = kids.some((kid) => kid.address === focused) ? focused! : parent.address
        return $.set(arrange(model, place.id, { expanded: target }))
      }
      case "LaterAgentSpawned": {
        const parent = world.terminals.find((t) => t.address === message.address)
        const command = world.details[message.address]?.spawn
        if (!parent || !command) return model
        const made = model.made + 1
        const address = `t${made}`
        const child = childTerminal(parent, address, `${idOf(parent)}-${made}`, command, "agent")
        // As hc does: the agent's own command, one line in its terminal; the split opens without taking focus.
        const next = withLines(
          withDetail(
            {
              ...world,
              terminals: [...world.terminals, child],
              details: {
                ...world.details,
                [address]: {
                  ...emptyDetail,
                  screen: [
                    { kind: "dim", text: `$ ${command}` },
                    { kind: "dim", text: "bun test v1.4.2" },
                  ],
                },
              },
            },
            message.address,
            (detail) => {
              const { spawn: _, ...rest } = detail
              return rest
            },
          ),
          message.address,
          [
            { kind: "tool", text: `Bash(hc run --bg -- ${command})` },
            { kind: "out", text: `Started ${address} beside this terminal` },
          ],
        )
        return $.set({ ...model, world: next, made })
      }
      case "StartedDrag":
        return $.run(
          HtmlCommand.measure(splitBox(message.id), (rect) =>
            rect._tag === "Some"
              ? AppMessage.MeasuredSplit({
                  id: message.id,
                  horizontal: message.horizontal,
                  left: rect.value.left,
                  top: rect.value.top,
                  width: rect.value.width,
                  height: rect.value.height,
                })
              : AppMessage.EndedDrag(),
          ),
        )
      case "MeasuredSplit":
        return $.set({
          ...model,
          drag: {
            id: message.id,
            horizontal: message.horizontal,
            left: message.left,
            top: message.top,
            width: message.width,
            height: message.height,
          },
        })
      case "DraggedSplit": {
        const drag = model.drag
        if (!drag) return model
        const share = drag.horizontal
          ? (message.x - drag.left) / drag.width
          : (message.y - drag.top) / drag.height
        return $.set(arrange(model, drag.id, { size: clampSplit(share) }))
      }
      case "EndedDrag":
        return model.drag === null ? model : $.set({ ...model, drag: null })
      case "NudgedSplit": {
        const now = model.splits[message.id]?.size ?? shownDefault(model)
        return $.set(arrange(model, message.id, { size: clampSplit(now + message.by) }))
      }
      case "PickedSplitTab":
        return $.set(arrange(model, message.id, { tab: message.tab }))
      case "PickedPane":
        return $.set(arrange(model, message.id, { pane: message.pane }))
      case "CancelledConfirm":
        return $.set({ ...model, confirm: null })
      case "TickedNotice":
        return model.notice?.n === message.n ? $.set({ ...model, notice: null }) : model
      case "ClickedUndo":
        return model.notice?.undo
          ? $.set({ ...model, world: model.notice.undo, notice: null, typing: {} })
          : model

      // Agents.
      case "MovedCardFocus": {
        const count = waiting(world).length
        if (count === 0) return model
        const at = Math.max(
          0,
          Math.min(count - 1, Math.min(model.focusCard, count - 1) + message.by),
        )
        const ref = cardRefs[at]
        return ref
          ? $.set({ ...model, focusCard: at }).run(HtmlCommand.focus(ref, () => Component.noop))
          : model
      }
      case "PickedFocused":
      case "PressedYes":
      case "PressedNo": {
        const all = waiting(world)
        const one = all[Math.min(model.focusCard, all.length - 1)]
        if (!one) return model
        const yes = message._tag === "PressedYes"
        if (one.kind === "ask") {
          const ask = one.ask
          const index =
            message._tag === "PickedFocused"
              ? message.n - 1
              : ask.options.length === 2
                ? yes
                  ? 0
                  : 1
                : -1
          const option = ask.options[index]
          return option ? answerAsk(ask.id, option.id, option.label) : model
        }
        const t = one.terminal
        const id = idOf(t)
        if (message._tag === "PickedFocused") {
          const questions = questionsOf(world, t)
          if (questions.length === 0) return model
          if (questions.length === 1 && !questions[0]!.multi) {
            return message.n <= questions[0]!.options.length
              ? $.set(model).run(
                  Later.make({
                    ms: 0,
                    message: AppMessage.AnsweredQuestion({ id, choice: message.n }),
                  }),
                )
              : model
          }
          const q = currentQuestion(model, id, questions.length)
          const option = questions[q]?.options[message.n - 1]
          return option
            ? $.set(model).run(
                Later.make({ ms: 0, message: AppMessage.PickedOption({ id, q, option }) }),
              )
            : model
        }
        if (asksTrust(t))
          return $.set(model).run(
            Later.make({
              ms: 0,
              message: yes ? AppMessage.TrustedFolder({ id }) : AppMessage.DeclinedTrust({ id }),
            }),
          )
        if (permissionOf(t))
          return $.set(model).run(
            Later.make({
              ms: 0,
              message: yes
                ? AppMessage.AllowedPermission({ id })
                : AppMessage.DeniedPermission({ id }),
            }),
          )
        return model
      }
      case "PressedOpenFocused": {
        const one = waiting(world)[model.focusCard]
        if (!one) return model
        return $.run(
          go(
            one.kind === "agent"
              ? agentRoute(idOf(one.terminal))
              : threadRoute(one.ask.bot, one.ask.thread_id),
          ),
        )
      }
      // A ref lives in its component, so the launcher is drawn afresh with its cursor in the prompt.
      case "OpenedHelp":
        return $.set({ ...model, help: true, palette: false, menu: null })
      case "ClosedHelp":
        return $.set({ ...model, help: false })
      case "ToggledExpand":
        return $.set({
          ...model,
          expanded: { ...model.expanded, [message.key]: !model.expanded[message.key] },
        })
      case "ToggledThreads":
        return $.set({ ...model, threadsOpen: !model.threadsOpen })
      case "ToggledRailSection":
        return $.set({
          ...model,
          folded: { ...model.folded, [message.section]: !model.folded[message.section] },
        })
      case "HidNote":
        return $.set({ ...model, noteHidden: true })
      case "FocusedTerminal":
        return $.run(
          HtmlCommand.focus(termInput(message.address), () => Component.noop, {
            preventScroll: true,
          }),
        )
      case "CommittedAnswerText": {
        const key = `answer:${message.id}:${message.q}`
        const text = draftOf(model, key).trim()
        const terminal = agentById(world, message.id)
        const question = terminal ? questionsOf(world, terminal)[message.q] : undefined
        if (text === "" || !question) return model
        const held = model.picks[`${message.id}:${message.q}`] ?? []
        return $.set({
          ...model,
          drafts: { ...model.drafts, [key]: "" },
          picks: {
            ...model.picks,
            [`${message.id}:${message.q}`]: question.multi ? [...held, text] : [text],
          },
        })
      }
      case "ClearedPick":
        return $.set({ ...model, picks: { ...model.picks, [`${message.id}:${message.q}`]: [] } })
      case "PickedOption": {
        const terminal = agentById(world, message.id)
        const question = terminal ? questionsOf(world, terminal)[message.q] : undefined
        if (!question) return model
        const key = `${message.id}:${message.q}`
        const held = model.picks[key] ?? []
        const picked = question.multi
          ? held.includes(message.option)
            ? held.filter((one) => one !== message.option)
            : question.options.filter((one) => one === message.option || held.includes(one))
          : held.includes(message.option)
            ? []
            : [message.option]
        return $.set({ ...model, picks: { ...model.picks, [key]: picked } })
      }
      case "SubmittedAnswers": {
        const terminal = agentById(world, message.id)
        if (!terminal) return model
        const questions = questionsOf(world, terminal)
        const answers = questions.map((question, q) => {
          const words = draftOf(model, `answer:${message.id}:${q}`).trim()
          const picked = model.picks[`${message.id}:${q}`] ?? []
          return {
            header: question.header,
            text: [...picked, ...(words === "" ? [] : [words])].join(", "),
          }
        })
        if (answers.some((one) => one.text === "")) return model
        const clear = <A>(record: Readonly<Record<string, A>>, prefix: string) =>
          Object.fromEntries(Object.entries(record).filter(([key]) => !key.startsWith(prefix)))
        const cleared = {
          ...model,
          picks: clear(model.picks, `${message.id}:`),
          drafts: clear(model.drafts, `answer:${message.id}:`),
          answering: null,
        }
        return resumeFrom(
          cleared,
          message.id,
          [
            {
              kind: "prompt",
              text: answers.map((one) => `${one.header}: ${one.text}`).join(" · "),
            },
            { kind: "say", text: "Thanks. Going with those answers." },
          ],
          9000,
        )
      }
      case "SentQuestionText": {
        const key = `answer:${message.id}:0`
        const text = draftOf(model, key).trim()
        if (text === "") return model
        return resumeFrom(
          { ...model, drafts: { ...model.drafts, [key]: "" }, answering: null },
          message.id,
          [
            { kind: "prompt", text },
            { kind: "say", text: "Understood. I'll do it that way." },
          ],
          9000,
        )
      }
      case "ChoseTypeSomething":
        return $.set({ ...model, answering: { id: message.id, q: message.q } }).run(
          HtmlCommand.focus(
            termInput(agentById(world, message.id)?.address ?? ""),
            () => Component.noop,
          ),
        )
      case "AnsweredQuestion": {
        const terminal = agentById(world, message.id)
        const option = terminal ? questionOf(terminal)?.options[message.choice - 1] : undefined
        return resume(
          message.id,
          [
            { kind: "prompt", text: option ?? String(message.choice) },
            { kind: "say", text: "Going with that. Updating the handlers and their tests." },
          ],
          9000,
        )
      }
      case "AllowedPermission": {
        const allowed = resume(
          message.id,
          [{ kind: "ok", text: "Allowed once" }],
          8000,
          "Allowed once.",
        )
        const terminal = agentById(world, message.id)
        // An agent with a watcher to start starts it as a child once it may go on.
        return terminal && world.details[terminal.address]?.spawn
          ? allowed.run(
              Later.make({
                ms: 2500,
                message: AppMessage.LaterAgentSpawned({ address: terminal.address }),
              }),
            )
          : allowed
      }
      case "DeniedPermission":
        return resume(
          message.id,
          [{ kind: "err", text: "Denied. I'll run the tests without clearing the cache." }],
          8000,
          "Denied.",
        )
      case "TrustedFolder":
        return resume(
          message.id,
          [
            { kind: "ok", text: "Trusted this folder" },
            { kind: "say", text: "Reading the tunnel config and the cloudflared unit." },
          ],
          10000,
          "Trusted the folder.",
        )
      case "DeclinedTrust": {
        const terminal = agentById(world, message.id)
        if (!terminal) return model
        const updated = notice(
          { ...model, world: withoutTerminal(world, terminal.address) },
          `Closed ${titleOf(terminal)} without trusting its folder.`,
          world,
        )
        return leaveIfOn(message.id) ? $.set(updated).run(go(nowRoute)) : updated
      }
      case "ClickedPark":
        return park([message.id])
      case "ClickedClose":
        return close(message.id, false)
      case "ClickedParkAllDone":
        return park(finished(world, model.seen).map(idOf))
      case "ClickedParkAllQuiet":
        return park(quiet(world, model.seen).map(idOf))
      case "ClickedResume": {
        const record = world.parked.find((one) => one.id === message.id)
        if (!record) return model
        const made = model.made + 1
        const address = `t${made}`
        const project = record.labels["lasso.project"] ?? "~"
        const name = `${slug(project)}-${made}`
        const terminal: Terminal = {
          address,
          name,
          title: record.title,
          cwd: record.cwd,
          program: "claude",
          live: true,
          status: { state: "idle", kind: null, msg: null },
          statusMs: now,
          turn: 1,
          labels: record.labels,
          cols: 120,
          rows: 40,
          createdMs: now,
        }
        const next: World = {
          ...world,
          parked: world.parked.filter((one) => one.id !== record.id),
          terminals: [...world.terminals, terminal],
          details: {
            ...world.details,
            [address]: {
              model: "claude-opus-5-5",
              profile: world.models.active ?? "default",
              screen: [
                { kind: "dim", text: `claude --continue  (in ${record.cwd})` },
                { kind: "dim", text: "Resumed the conversation from its folder." },
                { kind: "say", text: record.summary ?? "Back where we left off." },
              ],
              files: [],
              dirty: false,
              steps: [],
              finish: "Finished.",
            },
          },
        }
        return $.set(
          notice(
            { ...model, world: next, made, seen: { ...model.seen, [address]: 1 } },
            `Resumed ${record.title}.`,
          ),
        ).run(go(agentRoute(name)))
      }
      case "ClickedNewAgent":
        return openCreator(model, "last", message.path)
      case "OpenedCreator":
        return openCreator(model, message.kind, message.path)
      case "ChoseCreatorKind":
        return $.set({ ...model, creator: { ...model.creator, kind: message.kind } })
      case "ClosedCreator":
        return $.set({ ...model, creator: { ...model.creator, open: false } })
      case "CreatedAgent": {
        if (message.kind === "terminal") return createTerminal(message)
        const made = model.made + 1
        const address = message.machine === "titan" ? `t${made}` : `${message.machine}/t${made}`
        const name = `${slug(message.project)}-${made}`
        const title = message.title
        const branch = message.branch
        const terminal: Terminal = {
          address,
          name,
          title,
          cwd: message.cwd,
          program: "claude",
          live: true,
          status: { state: "working", kind: null, msg: null },
          statusMs: now,
          turn: 0,
          labels: {
            "lasso.kind": "agent",
            "lasso.project": message.project,
            ...(branch ? { "lasso.branch": branch, "lasso.checkout": message.cwd } : {}),
          },
          cols: 120,
          rows: 40,
          createdMs: now,
        }
        const next: World = {
          ...world,
          terminals: [...world.terminals, terminal],
          details: {
            ...world.details,
            [address]: {
              model: "claude-opus-5-5",
              profile: message.profile,
              screen:
                message.prompt === ""
                  ? [{ kind: "dim", text: "Waiting for a prompt." }]
                  : [
                      { kind: "prompt", text: message.prompt },
                      {
                        kind: "say",
                        text: "I'll start by reading how this part of the code is laid out.",
                      },
                    ],
              files: [],
              dirty: false,
              steps: [
                "Reading the codebase",
                "Searching for the relevant code",
                "Editing files",
                "Running the tests",
              ],
              finish: `${title}: done, and the tests pass.`,
            },
          },
        }
        // Stays on the current view; the notice has Open, and no Undo.
        const started = notice(
          { ...model, world: next, made, creator: { ...model.creator, open: false } },
          `Started ${title}`,
          null,
          name,
        )
        return message.prompt === ""
          ? $.set(started)
          : $.set(started).run(finishLater(address, 14000))
      }
      case "LaterFinishedTurn": {
        const terminal = world.terminals.find((one) => one.address === message.address)
        const detail = world.details[message.address]
        if (!terminal || terminal.status?.state !== "working") return model
        const finish = detail?.finish ?? "Finished."
        const next = withLines(
          withTerminal(world, message.address, (t) => ({
            ...t,
            status: { state: "done", kind: null, msg: finish },
            statusMs: now,
            turn: t.turn + 1,
          })),
          message.address,
          [{ kind: "say", text: finish }],
        )
        return $.set({ ...model, world: next })
      }
      case "UpdatedDraft":
        return $.set({ ...model, drafts: { ...model.drafts, [message.key]: message.value } })
      case "SentToAgent": {
        const terminal =
          agentById(world, message.id) ??
          world.terminals.find((one) => isBot(one) && idOf(one) === message.id)
        const key = `agent:${message.id}`
        const text = draftOf(model, key).trim()
        if (!terminal || text === "") return model
        const drafts = { ...model.drafts, [key]: "" }
        // After "Type something.", the bar's text is that question's answer.
        if (model.answering?.id === message.id) {
          const { q } = model.answering
          const questions = questionsOf(world, terminal)
          if (questions.length === 1 && !questions[0]!.multi) {
            return resumeFrom(
              { ...model, drafts, answering: null },
              message.id,
              [
                { kind: "prompt", text },
                { kind: "say", text: "Understood. I'll do it that way." },
              ],
              9000,
            )
          }
          const question = questions[q]
          const held = model.picks[`${message.id}:${q}`] ?? []
          return $.set({
            ...model,
            answering: null,
            drafts,
            picks: {
              ...model.picks,
              [`${message.id}:${q}`]: question?.multi ? [...held, text] : [text],
            },
          })
        }
        if (terminal.program !== "claude") {
          const next = withLines(world, terminal.address, [
            { kind: "dim", text: `stephan@titan:~$ ${text}` },
            { kind: "out", text: "(sample output)" },
          ])
          return $.set({ ...model, world: next, drafts })
        }
        const next = withLines(
          withTerminal(world, terminal.address, working(now)),
          terminal.address,
          [{ kind: "prompt", text }],
        )
        return $.set({ ...model, world: next, drafts }).run(finishLater(terminal.address, 10000))
      }
      case "PickedFile":
        return $.set({ ...model, files: { ...model.files, [message.id]: message.path } })
      case "ToggledQuiet":
        return $.set({ ...model, quietOpen: !model.quietOpen })
      case "ToggledParked":
        return $.set({ ...model, parkedOpen: !model.parkedOpen })

      // Bots and parley.
      case "AnsweredAsk":
        return answerAsk(message.ask, message.option, message.option)
      case "ClickedReplyAsk":
        return $.set({ ...model, replying: { ...model.replying, [message.ask]: true } })
      case "SentAskReply": {
        const text = draftOf(model, `ask:${message.ask}`).trim()
        return text === "" ? model : answerAsk(message.ask, text, text)
      }
      case "SentThread": {
        const key = `thread:${message.thread}`
        const text = draftOf(model, key).trim()
        const thread = world.threads.find((one) => one.id === message.thread)
        if (!thread || text === "") return model
        const first = !world.messages.some((one) => one.thread_id === thread.id)
        const next: World = {
          ...world,
          messages: [...world.messages, person(thread.id, text)],
          threads:
            first && thread.title === "New thread"
              ? world.threads.map((one) =>
                  one.id === thread.id ? { ...one, title: titleFrom(text).slice(0, 40) } : one,
                )
              : world.threads,
        }
        return $.set({
          ...model,
          world: next,
          made: model.made + 1,
          drafts: { ...model.drafts, [key]: "" },
          typing: { ...model.typing, [thread.id]: true },
        }).run(reply(thread.id, cannedReply(thread.bot, text)))
      }
      case "LaterBotReplied": {
        // An answer that was undone gets no reply.
        if (model.typing[message.thread] !== true) return model
        const made = model.made + 1
        const answer: Message = {
          id: `m${made}`,
          thread_id: message.thread,
          cursor: String(made),
          role: "bot",
          text: message.text,
          done: true,
          created_at: new Date(now).toISOString(),
        }
        return $.set({
          ...model,
          made,
          world: { ...world, messages: [...world.messages, answer] },
          typing: { ...model.typing, [message.thread]: false },
        })
      }
      case "ClickedNewThread": {
        const made = model.made + 1
        const id = `new-${made}`
        const next: World = {
          ...world,
          threads: [
            {
              id,
              bot: message.bot,
              kind: "thread",
              title: "New thread",
              archived: false,
              created_at: new Date(now).toISOString(),
            },
            ...world.threads,
          ],
        }
        return $.set({ ...model, world: next, made }).run(go(threadRoute(message.bot, id)))
      }
      case "ClickedStartBot":
      case "ClickedRestartBot":
        return startBot(message.name)
      case "ClickedStopBot":
        return stopBot(message.name)
      case "LaterBotUp": {
        const bot = world.bots.find((one) => one.name === message.name)
        if (!bot) return model
        // Its terminal on the machine it runs on now: a bot moved into a sandbox starts there afresh.
        const onMachine = (t: Terminal) =>
          bot.machine === null ? !t.address.includes("/") : t.address.startsWith(`${bot.machine}/`)
        const existing = world.terminals.find(
          (t) => isBot(t) && t.labels["lasso.bot"] === bot.name && onMachine(t),
        )
        const address =
          existing?.address ?? (bot.machine === null ? `t${model.made + 1}` : `${bot.machine}/t1`)
        const terminals = existing
          ? world.terminals.map((t) =>
              t.address === address ? { ...t, live: true, statusMs: now } : t,
            )
          : [
              ...world.terminals,
              {
                address,
                name: bot.name,
                title: bot.name,
                cwd: bot.folder,
                program: "claude",
                live: true,
                status: { state: "idle", kind: null, msg: null },
                statusMs: now,
                turn: 0,
                labels: { "lasso.kind": "bot", "lasso.bot": bot.name },
                cols: 120,
                rows: 40,
                createdMs: now,
              } satisfies Terminal,
            ]
        const details = world.details[address]
          ? world.details
          : {
              ...world.details,
              [address]: {
                model: bot.model ?? "claude-opus-5-5",
                profile: bot.profile ?? "default",
                screen: [
                  {
                    kind: "dim" as const,
                    text: "Connected to parley. Waiting for the next event.",
                  },
                ],
                files: [],
                dirty: false,
                steps: [],
                finish: "",
              },
            }
        const next: World = {
          ...world,
          terminals,
          details,
          bots: world.bots.map((one) =>
            one.name === bot.name
              ? {
                  ...one,
                  held: false,
                  terminal: address,
                  status: { state: "idle", kind: null, msg: null },
                }
              : one,
          ),
        }
        return $.set(
          notice({ ...model, world: next, made: model.made + 1 }, `${bot.name} is running.`),
        )
      }
      case "ToggledJob":
        return $.set({
          ...model,
          world: {
            ...world,
            jobs: world.jobs.map((job) =>
              job.id === message.id ? { ...job, enabled: !job.enabled } : job,
            ),
          },
        })
      case "ClickedRunJob":
        return $.set({
          ...model,
          world: {
            ...world,
            jobs: world.jobs.map((job) =>
              job.id === message.id ? { ...job, last_status: "running" } : job,
            ),
          },
        }).run(Later.make({ ms: 2600, message: AppMessage.LaterJobRan({ id: message.id }) }))
      case "LaterJobRan":
        return $.set({
          ...model,
          world: {
            ...world,
            jobs: world.jobs.map((job) =>
              job.id === message.id
                ? { ...job, last_status: "ok · run by hand", last_run: new Date(now).toISOString() }
                : job,
            ),
          },
        })
      case "AddedJob": {
        const made = model.made + 1
        const job = {
          id: `job-${made}`,
          bot: message.bot,
          name: message.name,
          message: message.message,
          cron: message.cron,
          time_zone: "America/Los_Angeles",
          enabled: true,
          ...(message.command === "" ? {} : { command: message.command }),
        }
        return $.set(
          notice(
            { ...model, made, world: { ...world, jobs: [...world.jobs, job] } },
            `Added ${message.name} to ${message.bot}.`,
          ),
        )
      }
      case "PickedMode":
      case "CycledMode":
      case "PickedSchemeTheme":
      case "ChangedSystemDark":
      case "PickedTexture":
      case "PickedBackdrop":
      case "ChangedDim":
      case "EditedRole":
      case "DeletedTheme": {
        const a = model.appearance
        const prefsFor = (id: string) => prefsOf(model, themeById(model, id))
        const next: AppModel = (() => {
          switch (message._tag) {
            case "PickedMode":
              return { ...model, appearance: { ...a, mode: message.mode } }
            case "CycledMode": {
              const order = ["system", "light", "dark"] as const
              return {
                ...model,
                appearance: { ...a, mode: order[(order.indexOf(a.mode) + 1) % 3]! },
              }
            }
            case "PickedSchemeTheme":
              return {
                ...model,
                appearance:
                  message.scheme === "light"
                    ? { ...a, light: message.id }
                    : { ...a, dark: message.id },
              }
            case "ChangedSystemDark":
              return { ...model, appearance: { ...a, systemDark: message.dark } }
            case "PickedTexture":
              return {
                ...model,
                appearance: {
                  ...a,
                  prefs: {
                    ...a.prefs,
                    [message.id]: { ...prefsFor(message.id), texture: message.texture },
                  },
                },
              }
            case "PickedBackdrop":
              return {
                ...model,
                appearance: {
                  ...a,
                  prefs: {
                    ...a.prefs,
                    [message.id]: { ...prefsFor(message.id), backdrop: message.backdrop },
                  },
                },
              }
            case "ChangedDim":
              return {
                ...model,
                appearance: {
                  ...a,
                  prefs: {
                    ...a.prefs,
                    [message.id]: {
                      ...prefsFor(message.id),
                      dim: Math.min(0.95, Math.max(0, message.dim)),
                    },
                  },
                },
              }
            case "EditedRole":
              return {
                ...model,
                customThemes: model.customThemes.map((theme) =>
                  theme.id === message.id && /^#[0-9a-f]{6}$/i.test(message.value)
                    ? { ...theme, ui: { ...theme.ui, [message.role]: message.value } }
                    : theme,
                ),
              }
            case "DeletedTheme": {
              // A built-in cannot go; a scheme that used the deleted one falls back to its default.
              if (builtInThemes.some((theme) => theme.id === message.id)) return model
              return {
                ...model,
                customThemes: model.customThemes.filter((theme) => theme.id !== message.id),
                appearance: {
                  ...a,
                  light: a.light === message.id ? "ocai" : a.light,
                  dark: a.dark === message.id ? "execution-associates" : a.dark,
                },
                themeCard:
                  model.themeCard === message.id ? "execution-associates" : model.themeCard,
                editingTheme: model.editingTheme === message.id ? null : model.editingTheme,
              }
            }
          }
        })()
        const draw = retexture(next)
        const said =
          message._tag === "CycledMode"
            ? notice(
                next,
                `Appearance: ${next.appearance.mode === "system" ? "System" : next.appearance.mode === "light" ? "Light" : "Dark"}`,
              )
            : next
        return draw ? $.set(said).run(draw) : $.set(said)
      }
      case "TexturesDrawn": {
        // Older images are let go; a draw that was overtaken is dropped.
        if (message.key !== textureKey(model) && model.fx.key !== "") {
          for (const url of [message.glow, message.grain]) if (url) URL.revokeObjectURL(url)
          return model
        }
        for (const url of [model.fx.glow, model.fx.grain]) if (url) URL.revokeObjectURL(url)
        const next = {
          ...model,
          fx: { key: message.key, glow: message.glow, grain: message.grain },
        }
        const draw = retexture(next)
        return draw ? $.set(next).run(draw) : $.set(next)
      }
      case "SelectedThemeCard":
        return $.set({ ...model, themeCard: message.id })
      case "DuplicatedTheme": {
        const source = themeById(model, message.id)
        const taken = allThemes(model).map((theme) => theme.id)
        let n = 1
        while (taken.includes(`${source.id}-copy${n === 1 ? "" : `-${n}`}`)) n += 1
        const id = `${source.id}-copy${n === 1 ? "" : `-${n}`}`
        const copy: ThemeDef = {
          ...source,
          id,
          name: `${source.name} copy${n === 1 ? "" : ` ${n}`}`,
          builtIn: false,
        }
        return $.set({
          ...model,
          customThemes: [...model.customThemes, copy],
          themeCard: id,
          editingTheme: id,
        })
      }
      case "RenamedTheme":
        return $.set({
          ...model,
          customThemes: model.customThemes.map((theme) =>
            theme.id === message.id ? { ...theme, name: message.name } : theme,
          ),
        })
      case "ClosedThemeEditor":
        return $.set({ ...model, editingTheme: null })
      case "ImportedTheme":
      case "LaterThemeFileRead": {
        const text = message._tag === "ImportedTheme" ? draftOf(model, "import") : message.text
        const parsed = parseTheme(
          text,
          allThemes(model).map((theme) => theme.id),
        )
        if (!parsed.ok)
          return $.set({
            ...model,
            importProblems: parsed.problems,
            drafts: { ...model.drafts, import: text },
          })
        return $.set(
          notice(
            {
              ...model,
              customThemes: [...model.customThemes, parsed.theme],
              importProblems: [],
              drafts: { ...model.drafts, import: "" },
              themeCard: parsed.theme.id,
            },
            `Imported ${parsed.theme.name}.`,
          ),
        )
      }
      case "PickedThemeFile":
        return $.run(ReadThemeFile.make({ file: message.file }))
      case "ClickedSignIn":
        // Lasso runs the OAuth flow and its callback; the mock signs in a moment later.
        return $.set(
          notice(model, `Signing ${message.bot} in to ${message.server} through lasso…`),
        ).run(
          Later.make({
            ms: 1600,
            message: AppMessage.LaterSignedIn({ bot: message.bot, server: message.server }),
          }),
        )
      case "LaterSignedIn": {
        const made = model.made + 1
        const thread =
          world.threads.find((one) => one.bot === message.bot && one.title.includes("Strava")) ??
          world.threads.find((one) => one.bot === message.bot)
        const next: World = {
          ...world,
          mcp: {
            ...world.mcp,
            [message.bot]: (world.mcp[message.bot] ?? []).map((server) =>
              server.name === message.server ? { ...server, auth: "signed-in" as const } : server,
            ),
          },
          messages: thread
            ? [
                ...world.messages,
                {
                  id: `m${made}`,
                  thread_id: thread.id,
                  cursor: String(made),
                  role: "bot" as const,
                  text: `Signed in to ${message.server}. The token is in my fnox store; I'll use it from the next turn.`,
                  done: true,
                  created_at: new Date(now).toISOString(),
                },
              ]
            : world.messages,
        }
        return $.set(
          notice(
            { ...model, world: next, made },
            `${message.bot} is signed in to ${message.server}.`,
          ),
        )
      }
      case "InvitedPerson": {
        const key = `invite:${message.bot}`
        const email = draftOf(model, key).trim().toLowerCase()
        if (
          !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
          (world.people[message.bot] ?? []).some((p) => p.email === email)
        )
          return model
        const next: World = {
          ...world,
          people: {
            ...world.people,
            [message.bot]: [...(world.people[message.bot] ?? []), { email, invited: now }],
          },
        }
        return $.set({
          ...model,
          world: next,
          drafts: { ...model.drafts, [key]: "" },
          invited: { ...model.invited, [message.bot]: email },
        })
      }
      case "AskedRemove":
        return $.set({
          ...model,
          pending: { kind: message.kind, bot: message.bot, value: message.value },
        })
      case "CancelledRemove":
        return $.set({ ...model, pending: null })
      case "ConfirmedRemove": {
        const pending = model.pending
        if (!pending) return model
        if (pending.kind === "admin") {
          if (world.access.admins.length <= 1) return $.set({ ...model, pending: null })
          const next = {
            ...world,
            access: {
              ...world.access,
              admins: world.access.admins.filter((one) => one !== pending.value),
            },
          }
          return $.set(
            notice(
              { ...model, world: next, pending: null },
              `${pending.value} is no longer an admin.`,
              world,
            ),
          )
        }
        const next: World = {
          ...world,
          people: {
            ...world.people,
            [pending.bot]: (world.people[pending.bot] ?? []).filter(
              (p) => p.email !== pending.value,
            ),
          },
        }
        return $.set(
          notice(
            { ...model, world: next, pending: null },
            `Removed ${pending.value}. Lasso updates the bot's Access app.`,
            world,
          ),
        )
      }
      case "CopiedLink":
        return $.set(notice(model, "Link copied.")).run(CopyText.make({ text: message.url }))
      case "ToggledMcpJson":
        return $.set({
          ...model,
          mcpEditing: { ...model.mcpEditing, [message.bot]: !model.mcpEditing[message.bot] },
        })
      case "SavedMcpJson":
        return $.set(
          notice(
            { ...model, mcpEditing: { ...model.mcpEditing, [message.bot]: false } },
            `Saved ${message.bot}'s .mcp.json. It restarts to load it.`,
          ),
        )
      case "AskedBotToChange": {
        const thread = world.threads.filter((one) => one.bot === message.bot).at(0)
        if (!thread) return $.run(go(botRoute(message.bot)))
        return $.set({
          ...model,
          drafts: { ...model.drafts, [`thread:${thread.id}`]: "Please change your MCP servers: " },
        }).run(go(threadRoute(message.bot, thread.id)))
      }
      case "ReconnectedCloudflare":
        return $.set(notice(model, "Reconnected to Cloudflare. The token can manage Access apps."))
      case "AddedAdmin": {
        const email = draftOf(model, "admin").trim().toLowerCase()
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || world.access.admins.includes(email))
          return model
        return $.set({
          ...model,
          drafts: { ...model.drafts, admin: "" },
          world: { ...world, access: { ...world.access, admins: [...world.access.admins, email] } },
        })
      }
      case "PickedSessionHours":
        return $.set({
          ...model,
          world: { ...world, access: { ...world.access, sessionHours: message.hours } },
        })
      case "FixedAccessApp":
        return $.set(
          notice(
            { ...model, world: { ...world, drifted: { ...world.drifted, [message.bot]: false } } },
            `Put ${message.bot}'s Access app back in step.`,
          ),
        )
      case "RemovedDevice":
        return $.set(
          notice(
            {
              ...model,
              world: {
                ...world,
                push: {
                  ...world.push,
                  devices: world.push.devices.filter((d) => d.id !== message.id),
                },
              },
            },
            "Removed the device. It gets no more notifications.",
            world,
          ),
        )
      case "SentTestPush": {
        const device = world.push.devices.find((one) => one.id === message.id)
        return device ? $.set(notice(model, `Sent a test notification to ${device.name}.`)) : model
      }
      case "ToggledPushKind":
        return $.set({
          ...model,
          world: {
            ...world,
            push: {
              ...world.push,
              devices: world.push.devices.map((one) =>
                one.id === message.device
                  ? {
                      ...one,
                      kinds: { ...one.kinds, [message.kind]: one.kinds[message.kind] !== true },
                    }
                  : one,
              ),
            },
          },
        })
      case "TurnedOnPush": {
        if (world.push.devices.some((one) => one.here)) return model
        const device = {
          id: `d${model.made + 10}`,
          name: "This browser · Chrome on Mac",
          added: now,
          here: true,
          kinds: defaultKinds(),
        }
        return $.set(
          notice(
            {
              ...model,
              world: {
                ...world,
                push: { ...world.push, devices: [...world.push.devices, device] },
              },
            },
            "Notifications are on for this browser.",
          ),
        )
      }
      case "ToggledOwnMcp":
      case "ToggledShellSandbox":
      case "ToggledAutostart": {
        const field =
          message._tag === "ToggledOwnMcp"
            ? "ownMcpOnly"
            : message._tag === "ToggledShellSandbox"
              ? "shellSandbox"
              : "autostart"
        return $.set({
          ...model,
          world: {
            ...world,
            bots: world.bots.map((bot) =>
              bot.name === message.name ? { ...bot, [field]: !bot[field] } : bot,
            ),
          },
        })
      }
      // Shown for ten seconds, then masked again as the clock ticks past.
      case "ToggledReveal": {
        const until = model.revealed[message.key] ?? 0
        return $.set({
          ...model,
          revealed: { ...model.revealed, [message.key]: until > now ? 0 : now + 10_000 },
        })
      }
      case "OpenedEnvForm": {
        const bot = world.bots.find((one) => one.name === message.bot)
        if (!bot) return model
        const value = message.key === "" ? "" : (bot.env[message.key] ?? "")
        const secret =
          message.key === "" ? true : world.fnox[bot.name]?.secret[message.key] === true
        return $.set({
          ...model,
          envForm: {
            bot: bot.name,
            original: message.key,
            name: message.key,
            value,
            secret,
            show: false,
            problem: null,
          },
        })
      }
      case "UpdatedEnvForm":
        return model.envForm === null
          ? model
          : $.set({
              ...model,
              envForm: {
                ...model.envForm,
                problem: null,
                ...(message.field === "name"
                  ? { name: message.value.toUpperCase() }
                  : { value: message.value }),
              },
            })
      case "ToggledEnvSecret":
        return model.envForm === null
          ? model
          : $.set({ ...model, envForm: { ...model.envForm, secret: !model.envForm.secret } })
      case "ToggledEnvShow":
        return model.envForm === null
          ? model
          : $.set({ ...model, envForm: { ...model.envForm, show: !model.envForm.show } })
      case "CancelledEnvForm":
        return $.set({ ...model, envForm: null })
      case "SavedEnvForm": {
        const form = model.envForm
        const bot = form && world.bots.find((one) => one.name === form.bot)
        if (!form || !bot) return model
        const name = form.name.trim()
        const problem = !/^[A-Z_][A-Z0-9_]*$/.test(name)
          ? "A name is letters A to Z, digits and _, and does not start with a digit."
          : name !== form.original && name in bot.env
            ? `${bot.name} already has ${name}. Edit that one instead.`
            : null
        if (problem !== null) return $.set({ ...model, envForm: { ...form, problem } })
        const env = Object.fromEntries(
          Object.entries(bot.env).filter(([key]) => key !== form.original),
        )
        const store = world.fnox[bot.name] ?? { provider: "age", secret: {} }
        const secrets = Object.fromEntries(
          Object.entries(store.secret).filter(([key]) => key !== form.original),
        )
        const next: World = {
          ...world,
          bots: world.bots.map((one) =>
            one.name === bot.name ? { ...one, env: { ...env, [name]: form.value } } : one,
          ),
          fnox: {
            ...world.fnox,
            [bot.name]: { ...store, secret: form.secret ? { ...secrets, [name]: true } : secrets },
          },
        }
        return $.set(
          notice(
            { ...model, world: next, envForm: null },
            `${form.original === "" ? "Added" : "Saved"} ${name} in ${bot.name}'s fnox store.`,
          ),
        )
      }
      case "RemovedEnv": {
        const bot = world.bots.find((one) => one.name === message.bot)
        if (!bot) return model
        const next: World = {
          ...world,
          bots: world.bots.map((one) =>
            one.name === bot.name
              ? {
                  ...one,
                  env: Object.fromEntries(
                    Object.entries(one.env).filter(([key]) => key !== message.key),
                  ),
                }
              : one,
          ),
        }
        return $.set(
          notice({ ...model, world: next }, `Removed ${message.key} from ${bot.name}.`, world),
        )
      }
      case "AskedMove":
        return $.set({ ...model, moving: message.bot })
      case "CancelledMove":
        return $.set({ ...model, moving: null })
      case "ConfirmedMove": {
        const bot = world.bots.find((one) => one.name === message.bot)
        if (!bot) return model
        const sandbox = `lasso-bot-${bot.name}`
        const next: World = {
          ...world,
          bots: world.bots.map((one) =>
            one.name === bot.name
              ? {
                  ...one,
                  sandbox: true,
                  machine: sandbox,
                  held: false,
                  terminal: null,
                  status: { state: "starting", kind: null, msg: null },
                }
              : one,
          ),
          terminals: world.terminals.map((t) =>
            t.address === bot.terminal ? { ...t, live: false } : t,
          ),
          machines: world.machines.some((m) => m.name === sandbox)
            ? world.machines
            : [
                ...world.machines,
                {
                  name: sandbox,
                  state: "connecting",
                  target: `isb exec ${sandbox}`,
                  via: true,
                  temporary: false,
                },
              ],
        }
        return $.set(
          notice(
            { ...model, world: next, moving: null },
            `Moving ${bot.name} into ${sandbox}. It restarts there with its folder.`,
          ),
        )
          .run(Later.make({ ms: 2800, message: AppMessage.LaterMachineUp({ name: sandbox }) }))
          .run(Later.make({ ms: 3200, message: AppMessage.LaterBotUp({ name: bot.name }) }))
      }
      case "PickedBotProfile":
        return $.set({
          ...model,
          world: {
            ...world,
            bots: world.bots.map((bot) =>
              bot.name === message.name
                ? { ...bot, profile: message.profile === "" ? null : message.profile }
                : bot,
            ),
          },
        })

      // Settings.
      case "MovedModel":
      case "RemovedModel":
      case "AddedModel": {
        const profile = world.models.profiles[message.profile]
        if (!profile) return model
        const list = [...profile[message.chain]]
        if (message._tag === "MovedModel") {
          const to = message.index + message.by
          if (to < 0 || to >= list.length) return model
          ;[list[message.index], list[to]] = [list[to]!, list[message.index]!]
        } else if (message._tag === "RemovedModel") {
          if (list.length === 1) return model
          list.splice(message.index, 1)
        } else if (!list.includes(message.model)) {
          list.push(message.model)
        }
        return $.set({
          ...model,
          world: {
            ...world,
            models: {
              ...world.models,
              profiles: {
                ...world.models.profiles,
                [message.profile]: { ...profile, [message.chain]: list },
              },
            },
          },
        })
      }
      case "PickedNamingModel":
        return $.set({
          ...model,
          world: { ...world, naming: { ...world.naming, model: message.model, test: null } },
        })
      case "PickedNamingFallback":
        return $.set({
          ...model,
          world: { ...world, naming: { ...world.naming, fallback: message.fallback, test: null } },
        })
      case "ToggledNaming":
        return $.set({
          ...model,
          world: {
            ...world,
            naming: { ...world.naming, [message.what]: !world.naming[message.what] },
          },
        })
      case "ClickedTestNaming": {
        // The mock: a small model answers in well under a second, Haiku in about one, the CLI chain in a few.
        const naming = world.naming
        const by =
          naming.model !== "" ? naming.model : naming.fallback === "clis" ? "claude -p" : ""
        const ms =
          by === ""
            ? 0
            : by.startsWith("refuseless/")
              ? 420
              : by.startsWith("anthropic/")
                ? 860
                : 4100
        const title = by === "" ? "" : "Per-tab host for the file viewer"
        return $.set({
          ...model,
          world: { ...world, naming: { ...naming, test: { running: by !== "", title, ms, by } } },
        }).run(
          Later.make({
            ms: Math.min(ms, 1200),
            message: AppMessage.LaterNamingTested({ title, ms, by }),
          }),
        )
      }
      case "LaterNamingTested":
        return $.set({
          ...model,
          world: {
            ...world,
            naming: {
              ...world.naming,
              test: { running: false, title: message.title, ms: message.ms, by: message.by },
            },
          },
        })
      case "MadeDefault":
        return $.set(
          notice(
            { ...model, world: { ...world, models: { ...world.models, active: message.profile } } },
            `${message.profile} is the default profile. Sessions pick it up at their next turn.`,
          ),
        )
      case "ClickedAddSandbox": {
        const name = draftOf(model, "sandbox").trim()
        if (!/^[a-z][a-z0-9-]{1,30}$/.test(name) || world.machines.some((one) => one.name === name))
          return model
        return $.set({
          ...model,
          drafts: { ...model.drafts, sandbox: "" },
          world: {
            ...world,
            machines: [
              ...world.machines,
              {
                name,
                state: "connecting",
                target: `isb exec ${name}`,
                via: true,
                temporary: false,
              },
            ],
          },
        }).run(Later.make({ ms: 2800, message: AppMessage.LaterMachineUp({ name }) }))
      }
      case "LaterMachineUp":
        return $.set(
          notice(
            {
              ...model,
              world: {
                ...world,
                machines: world.machines.map((one) =>
                  one.name === message.name ? { ...one, state: "connected" } : one,
                ),
              },
            },
            `The sandbox ${message.name} is up.`,
          ),
        )
      case "ClickedRemoveMachine":
        return $.set(
          notice(
            {
              ...model,
              world: {
                ...world,
                machines: world.machines.filter((one) => one.name !== message.name),
              },
            },
            `Removed ${message.name}.`,
            world,
          ),
        )
      case "ClickedAddProject": {
        const path = draftOf(model, "project").trim().replace(/\/+$/, "")
        if (!path.startsWith("/") || world.projects.some((one) => one.path === path)) return model
        const name = path.split("/").at(-1) ?? path
        return $.set({
          ...model,
          drafts: { ...model.drafts, project: "" },
          world: { ...world, projects: [...world.projects, { name, path }] },
        })
      }
      case "ClickedRemoveProject":
        return $.set(
          notice(
            {
              ...model,
              world: {
                ...world,
                projects: world.projects.filter((one) => one.path !== message.path),
              },
            },
            "Removed the project from the launcher.",
            world,
          ),
        )
    }
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    Subscription.make("clock", "1 second", (every) =>
      Stream.tick(every).pipe(Stream.map(() => AppMessage.Ticked({ now: Date.now() }))),
    ),
    HtmlSubscription.onMediaQuery("(max-width: 859.98px)", (narrow) =>
      AppMessage.ChangedNarrow({ narrow }),
    ),
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      AppMessage.ChangedSystemDark({ dark }),
    ),
    HtmlSubscription.onMediaQuery("(min-width: 1440px)", (on) =>
      AppMessage.ChangedWide({ at: "1440", on }),
    ),
    HtmlSubscription.onMediaQuery("(min-width: 1248px)", (on) =>
      AppMessage.ChangedWide({ at: "1248", on }),
    ),
    HtmlSubscription.shortcuts([
      {
        key: "k",
        mod: true,
        whileTyping: true,
        whileModal: true,
        message: model.palette ? AppMessage.DismissedPalette() : AppMessage.OpenedPalette(),
      },
      { key: "b", mod: true, whileTyping: true, message: AppMessage.ToggledRail() },
      { key: "?", message: model.help ? AppMessage.ClosedHelp() : AppMessage.OpenedHelp() },
      // As today's lasso: ⌘O a Git agent, ⌘⇧O a Scratch one, the browser's open-file kept out.
      {
        key: "o",
        mod: true,
        shift: false,
        whileTyping: true,
        whileModal: true,
        message: AppMessage.OpenedCreator({ kind: "git", path: "" }),
      },
      {
        key: "o",
        mod: true,
        shift: true,
        whileTyping: true,
        whileModal: true,
        message: AppMessage.OpenedCreator({ kind: "scratch", path: "" }),
      },
      {
        key: "O",
        mod: true,
        shift: true,
        whileTyping: true,
        whileModal: true,
        message: AppMessage.OpenedCreator({ kind: "scratch", path: "" }),
      },
      // ⌘I is today's "New terminal…"; ⌘D splits the agent on screen.
      {
        key: "i",
        mod: true,
        whileTyping: true,
        whileModal: true,
        message: AppMessage.OpenedCreator({ kind: "terminal", path: "" }),
      },
      { key: "d", mod: true, whileTyping: true, message: AppMessage.PressedSplit() },
      {
        key: "j",
        mod: true,
        shift: true,
        whileTyping: true,
        message: AppMessage.PressedAgentView(),
      },
      {
        key: "J",
        mod: true,
        shift: true,
        whileTyping: true,
        message: AppMessage.PressedAgentView(),
      },
      { key: "l", mod: true, shift: true, whileTyping: true, message: AppMessage.CycledMode() },
      { key: "L", mod: true, shift: true, whileTyping: true, message: AppMessage.CycledMode() },
      {
        key: "Enter",
        mod: true,
        shift: true,
        whileTyping: true,
        message: AppMessage.PressedExpand(),
      },
      // Now's keys, while Now is on screen and nothing covers it.
      ...(placeOf(model.route).kind === "now"
        ? [
            { key: "j", message: AppMessage.MovedCardFocus({ by: 1 }) },
            { key: "k", message: AppMessage.MovedCardFocus({ by: -1 }) },
            { key: "y", message: AppMessage.PressedYes() },
            { key: "d", message: AppMessage.PressedNo() },
            { key: "n", message: AppMessage.OpenedCreator({ kind: "last", path: "" }) },
            ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
              key: String(n),
              message: AppMessage.PickedFocused({ n }),
            })),
          ]
        : []),
    ]),
    // In the capture phase, so the key works while a field has focus.
    // Matched by position: Alt changes what a key types on a Mac.
    HtmlSubscription.onDocument(
      "keydown",
      ({ alt, code, ctrl, meta, repeat }) =>
        alt && !ctrl && !meta && !repeat && code === "KeyJ" ? AppMessage.PressedNext() : undefined,
      { capture: true, preventDefault: true },
    ),
    model.notice !== null &&
      Subscription.make("notice", model.notice.n, (n) =>
        Stream.tick(noticeFor).pipe(
          Stream.drop(1),
          Stream.take(1),
          Stream.map(() => AppMessage.TickedNotice({ n })),
        ),
      ),
  ],
  view: (h, model) => {
    const place = placeOf(model.route)
    const world = model.world
    const menu = model.menu
    const menuFor = menu === null ? null : menuItemsOf(model, menu.target)
    const confirming = model.confirm === null ? undefined : agentById(world, model.confirm)
    const confirmKids = confirming === undefined ? [] : childrenOf(world, confirming.address)
    const gone = (what: string) =>
      h.div
        .class("view ground flex min-h-full flex-col p-6 max-md:p-3")
        .children(
          h.div
            .class(
              "gone flex max-w-field flex-col items-start gap-3 border border-line bg-plate p-6",
            )
            .children(
              h.h1.class("view-title text-22 font-medium text-strong").children(`${what} is gone`),
              h.p
                .class("muted text-13 text-muted")
                .children("It was closed or parked, or the link is old."),
              ButtonLink(h, AppRoute.print(nowRoute), { label: "Back to Now", hook: "button" }),
            ),
        )
    const screen = (() => {
      switch (place.kind) {
        case "now":
          return NowView(h, model)
        case "agents":
          return AgentsList(h, model, place)
        case "bots":
          return BotsList(h, model, place)
        case "agent": {
          const terminal = agentById(world, place.id)
          return terminal ? AgentView(h, model, terminal, place.tab) : gone("This agent")
        }
        case "bot": {
          const bot = world.bots.find((one) => one.name === place.name)
          return bot ? BotView(h, model, bot, place.tab, place.thread) : gone("This bot")
        }
        case "settings":
          return SettingsView(h, model, place.section)
      }
    })()
    const inside = place.kind === "agent" || place.kind === "bot"
    const theme = activeTheme(model)
    const prefs = prefsOf(model, theme)
    const wallpaper =
      prefs.backdrop === "none"
        ? undefined
        : theme.wallpapers.find((one) => one.id === prefs.backdrop)
    const scrim = `color-mix(in srgb, ${theme.ui.panelBg} ${Math.round(prefs.dim * 100)}%, transparent)`
    return h.div
      .class(
        "app",
        !model.railOpen && "app-rail-closed",
        inside && "app-inside",
        "flex h-dvh overflow-hidden max-md:flex-col",
      )
      .attr("data-theme", theme.id)
      .attr("data-scheme", theme.scheme)
      .attr("data-fx", prefs.texture === "off" || model.fx.grain === "" ? undefined : prefs.texture)
      .attr("data-backdrop", wallpaper ? "on" : undefined)
      .style({
        ...themeVars(theme),
        colorScheme: theme.scheme,
        "--fx-grain": model.fx.grain ? `url("${model.fx.grain}")` : "none",
        "--fx-glow": model.fx.glow ? `url("${model.fx.glow}")` : "none",
        "--fx-k": String(STRENGTH[prefs.texture] * (theme.scheme === "light" ? 0.6 : 1)),
        "--plate-a": `${Math.round(PLATE * 100)}%`,
        backgroundImage: wallpaper
          ? `linear-gradient(${scrim}, ${scrim}), url("${wallpaper.image}")`
          : undefined,
      })
      .children(
        model.railOpen ? Rail(h, model, place) : RailStrip(h, model),
        h.main
          .class("main flex min-h-0 min-w-0 flex-1 flex-col")
          .attr("id", "main")
          .children(
            h.div.class("main-stage relative min-h-0 flex-1").children(
              h.div.class("main-body @container/main h-full overflow-auto").children(screen),
              // Notices sit 12px above the footer (or the tab bar); inside an agent on a phone, above its composer.
              h.div
                .class(
                  "notice-region pointer-events-none absolute bottom-3 left-4 right-4 z-20 flex max-md:left-3 max-md:right-3",
                  inside && "max-md:bottom-8 max-md:mb-8 max-md:-translate-y-3",
                )
                .attr("role", "status")
                .attr("aria-live", "polite")
                .children(
                  model.notice !== null &&
                    h.div
                      .class(
                        "notice pointer-events-auto flex min-w-0 max-w-dialog items-center gap-4 border border-faint bg-surface-deep py-1 pl-3 pr-2 text-13 text-strong shadow-float",
                      )
                      .children(
                        h.span.class("notice-text min-w-0 py-1").children(model.notice.text),
                        h.span.class("flex flex-none items-center gap-2").children(
                          model.notice.open !== null &&
                            h.a
                              .class(noticeActionClass)
                              .attr("href", AppRoute.print(agentRoute(model.notice.open)))
                              .children("Open"),
                          model.notice.undo !== null &&
                            h.button
                              .class(noticeActionClass)
                              .attr("type", "button")
                              .on("click", AppMessage.ClickedUndo())
                              .children("Undo"),
                        ),
                      ),
                ),
            ),
            UsageFooter(h, model),
          ),
        TabBar(h, model, place),
        menu !== null &&
          menuFor !== null &&
          menuFor.items.length > 0 &&
          Menu(h, {
            key: `menu-${menu.n}`,
            props: { x: menu.x, y: menu.y, label: menuFor.label, items: menuFor.items },
            onEmit: {
              Chose: ({ id }) => AppMessage.ChoseMenu({ target: menu.target, id }),
              Dismissed: () => AppMessage.DismissedMenu({ n: menu.n }),
            },
          }),
        model.help && Help(h),
        model.creator.n > 0 &&
          Creator(h, {
            key: `creator-${model.creator.n}`,
            props: {
              open: model.creator.open,
              kind: model.creator.kind,
              preset: model.creator.preset,
              projects: world.projects,
              machines: [
                { name: "titan", label: "titan (this machine)", ready: true },
                ...world.machines
                  .filter((machine) => machine.via)
                  .map((machine) => ({
                    name: machine.name,
                    label: `${machine.name} (sandbox)`,
                    ready: machine.state === "connected",
                  })),
              ],
              profiles: Object.keys(world.models.profiles),
              defaultProfile: world.models.active ?? "default",
              opened: model.creator.opened,
            },
            onEmit: {
              ChoseKind: ({ kind }) => AppMessage.ChoseCreatorKind({ kind }),
              Closed: () => AppMessage.ClosedCreator(),
              Created: ({ kind, title, prompt, project, cwd, branch, machine, profile, command }) =>
                AppMessage.CreatedAgent({
                  kind,
                  title,
                  prompt,
                  project,
                  cwd,
                  branch,
                  machine,
                  profile,
                  command,
                }),
            },
          }),
        model.palette &&
          Palette(h, {
            key: "palette",
            props: { items: paletteItems(model) },
            onEmit: {
              Chose: ({ id }) => AppMessage.ChosePalette({ id }),
              Dismissed: () => AppMessage.DismissedPalette(),
            },
          }),
        confirming !== undefined &&
          h.dialog
            .class(
              "confirm dialog m-auto w-field border border-faint bg-surface-deep p-6 text-ink shadow-float backdrop:bg-surface-deep/70",
            )
            .attr("aria-labelledby", "confirm-title")
            .modal(true)
            .on("cancel", AppMessage.CancelledConfirm())
            .children(
              h.h2
                .id("confirm-title")
                .class("confirm-title text-18 font-medium text-strong wrap-anywhere")
                .children(`Close ${titleOf(confirming)}?`),
              world.details[confirming.address]?.dirty === true &&
                h.p
                  .class("confirm-text mt-2 text-13 wrap-anywhere")
                  .children(
                    `Its worktree has uncommitted changes in ${world.details[confirming.address]?.files.length ?? 0} files. Closing ends the agent; the worktree stays at `,
                    h.span
                      .class("mono font-mono text-12")
                      .children(confirming.labels["lasso.checkout"] ?? confirming.cwd ?? ""),
                    " so nothing is lost.",
                  ),
              confirmKids.length > 0 &&
                h.p
                  .class("confirm-text mt-2 text-13 wrap-anywhere")
                  .children(
                    `It has ${confirmKids.length === 1 ? "a terminal" : `${confirmKids.length} terminals`} running beside it: `,
                    h.span
                      .class("mono font-mono text-12")
                      .children(confirmKids.map(titleOf).join(", ")),
                    ". Close them too?",
                  ),
              h.div.class("confirm-actions mt-4 flex flex-wrap gap-2").children(
                h.button
                  .class("button button-primary", buttonClass("primary"))
                  .attr("type", "button")
                  .on("click", AppMessage.ConfirmedClose({ id: idOf(confirming) }))
                  .children(confirmKids.length > 0 ? "Close all" : "Close, keep the worktree"),
                confirmKids.length > 0 &&
                  h.button
                    .class("button", buttonClass("secondary"))
                    .attr("type", "button")
                    .on("click", AppMessage.ConfirmedCloseOnly({ id: idOf(confirming) }))
                    .children("Close the agent only"),
                h.button
                  .class("button", buttonClass("secondary"))
                  .attr("type", "button")
                  .attr("autofocus", "")
                  .on("click", AppMessage.CancelledConfirm())
                  .children("Cancel"),
              ),
            ),
      )
  },
})
