import { isSessionCommand } from "./agent/Chat.ts"
import {
  comboOf,
  holdShortcuts,
  keysFor,
  mac,
  rowsFor,
  withShortcut,
  type ShortcutId,
} from "./domain/shortcuts.ts"
import { Command, Component, Mount, Router, Subscription } from "@effect/ui"
import { addFiles, AnswerPastes, dropFile, resolveFiles } from "./now/answerFiles.ts"
import { ChatFont, chatSpec, chatVars, TerminalFont, terminalSpec } from "./domain/text.ts"
import { PaintChrome, screenId } from "./shell/chrome.ts"
import { pageMotion } from "./shell/navigation.ts"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import type { View } from "@effect/ui"
import {
  askGroupId,
  groupArrived,
  groupMembers,
  inboxTag,
  isOmpAgent,
  throneThemeFonts,
  type NeedsMe,
  type Parked,
  type PlanSnapshot,
  type RhythmView,
  type TaskView,
  type Terminal,
  themeJsonSchema,
  themeSchemaPath,
} from "@throne/protocol"
import { Effect, Queue, Schedule, Schema, Stream } from "effect"
import { closeGoneNotifications } from "./domain/notify.ts"
import { keepHeld } from "./shell/held.ts"
import { keepSendKey } from "./domain/sendKey.ts"
import { keepAsksViewed } from "./domain/asksViewed.ts"
import { isDesktop, keepDesktopNotices, noticeKey, noticesOf } from "./desktop.ts"
import { doneItems } from "./domain/done.ts"
import { AgentView } from "./agent/Agent.ts"
import { askPage, asksOnScreen, paneShown, paneTabs, PaneWork, splitBox } from "./agent/Pane.ts"
import { Screen } from "./agent/Screen.ts"
import { BotChat, BotPage } from "./bot/Bot.ts"
import {
  AnswerAsk,
  AnswerAsks,
  OpenOptionLink,
  DropAskNow,
  ReopenAskNow,
  AnswerPermission,
  PressDialogKey,
  AnswerQuestion,
  AnswerQuestions,
  AnswerQuestionText,
  BotAction,
  DismissBotAlert,
  CloseTerminal,
  DeleteBot,
  fleetChanges,
  ForgetParked,
  Hold,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  SavePinOrder,
  SavePin,
  LoadChanges,
  LoadMachines,
  LoadModels,
  LoadParked,
  LoadProjects,
  LoadProviders,
  LoadSeen,
  LoadOlderTranscript,
  LoadTranscript,
  ScrollChatToLatest,
  ScrollChatToPrompt,
  FocusLanding,
  LoadUsage,
  SaveAppearanceThenUsage,
  LoadMeeting,
  InterruptTerminal,
  QueueToTerminal,
  SendToTerminal,
  UnqueueFromTerminal,
  MarkSeen,
  NameParked,
  NameTerminal,
  RenameParked,
  RenameTerminal,
  ParkTerminal,
  ReadThemeFile,
  RenderTexture,
  ResumeAgent,
  ResumeParked,
  SaveAppearance,
  DeleteThemeFile,
  FocusThemeField,
  StartThemeAgent,
  ThemeMenuChoice,
  PickThemeColour,
  StartAgent,
  ForkAgent,
  RestartAgent,
  StartTerminal,
  TrustFolder,
  agentOrderKey,
  LoadRemote,
  LoadRemotes,
  LoadSdkStream,
  LoadUiState,
  SaveUiState,
  SaveAgentDefaults,
  SaveAgentView,
  ExchangeDraft,
  SavePane,
  openFileAsks,
  DeliverPageMessage,
  AccessPageState,
  DeliverPageChange,
  PostPageEvent,
  themeChanges,
  CopyText,
} from "./commands.ts"
import { remembered } from "./storage.ts"
import { PLATE, STRENGTH, SURFACE } from "./domain/character.ts"
import {
  agentById,
  botPin,
  pinnedOf,
  endedById,
  attention,
  rowTitleOf,
  shells,
  asksTrust,
  botState,
  childrenOf,
  ownAgents,
  finished,
  idOf,
  parentOf,
  workingFor,
  endLabel,
  parkable,
  forkable,
  archivable,
  permissionOf,
  projectOf,
  questionOf,
  questionsOf,
  quiet,
  statusLine,
  botOf,
  terminalOfBot,
  machineOf,
  titleOf,
  unseen,
  waiting,
  type Waiting,
  whereOf,
  reachOf,
  isTerminal,
  markOf,
  runningAgents,
} from "./domain/fleet.ts"
import {
  addressOf,
  botPage,
  clampShare,
  hostOf,
  horizontalOf,
  movedTab,
  pageIdOf,
  pageTab,
  type Pane,
  type PaneKept,
  pageOf,
  paneShare,
  shownTab,
  isView,
  sideOpen,
  terminalTab,
  withoutTab,
  withTab,
} from "./domain/pane.ts"
import { ago } from "./domain/time.ts"
import {
  type Ask,
  askerOf,
  closedMs,
  openAsks,
  withAsk,
  withClosedAsk,
  withOpenAsks,
} from "./domain/chat.ts"
import { chatEvents } from "./chat/stream.ts"
import {
  ansiFromUi,
  builtInThemes,
  changeSummary,
  editLabel,
  pickableRoles,
  themeAgentPrompt,
  themeAgentTitle,
  themeKey,
  exportTheme,
  fixContrast,
  paletteFrom,
  parseTheme,
  type ThemeDef,
  themeVars,
  wholeDim,
} from "./domain/themes.ts"
import { emptyWorld, type World } from "./domain/world.ts"
import { AppMessage } from "./messages.ts"
import {
  activeTheme,
  allThemes,
  AppModel,
  OpenAsk,
  themeAgentOf,
  defaultAppearance,
  draftOf,
  draftFilesOf,
  type Held,
  prefsOf,
  seenOf,
  shownWorld,
  statusKey,
  hasClaudeSession,
  streamsLive,
  themeById,
  viewOf,
  botViewKey,
  botViewOf,
  chatPrograms,
} from "./model.ts"
import {
  emptyLive,
  foldSdkEvents,
  heldBlocks,
  revealEvery,
  revealStep,
  revealSteps,
  textLength,
} from "./domain/sdk.ts"
import { chatOfRecords, shouldQueueChat, withNewer } from "./domain/transcript.ts"
import { sessionSettingCommand } from "./domain/session.ts"
import { turnsOf } from "./domain/turns.ts"
import { transcriptImageSrc } from "./client.ts"
import { ChatLoading, ChatOrLoading } from "./agent/ChatLoading.ts"
import { currentQuestion, cardRefs } from "./now/Cards.ts"
import { Creator, SaveDraft } from "./now/Creator.ts"
import { inClaude } from "./embed/marker.ts"
import { createDoc, docsChanged } from "./docs/client.ts"
import { DocPage } from "./docs/DocPage.ts"
import { DocsIndex, type LibraryOwner } from "./docs/DocsIndex.ts"
import { JobNew } from "./jobs/JobNew.ts"
import { JobPage } from "./jobs/JobPage.ts"
import { JobsIndex, JobsTabs } from "./jobs/JobsIndex.ts"
import { LogPage } from "./log/LogPage.ts"
import { bodyClass, pageClass } from "./jobs/parts.ts"
import { Webhooks } from "./webhooks/Webhooks.ts"
import { Bar } from "./ui.ts"
import { LoadJobRuns } from "./jobs/live.ts"
import { RunPage } from "./jobs/RunPage.ts"
import { reopenLibraryPage } from "./docs/client.ts"
import { NowView } from "./now/NowView.ts"
import { MeetingDetails } from "./now/Meeting.ts"
import {
  agentRoute,
  AppRoute,
  botRoute,
  botsRoute,
  type BotTab,
  jobNewRoute,
  jobsRoute,
  logRoute,
  nowRoute,
  docRoute,
  parkedRoute,
  placeOf,
  type SettingsSection,
  settingsRoute,
  askRoute,
  chatLinkOf,
  href,
  oldLinkOf,
  docsRoute,
  planRoute,
  reviewRoute,
  areaRoute,
  projectRoute,
  taskRoute,
} from "./routes.ts"
import {
  LoadNeedsMe,
  LoadPlan,
  ChangeRhythm,
  LogHit,
  PatchTask,
  PatchTasks,
  SendToDuet,
  SettleTask,
} from "./plan/commands.ts"
import { withHitOn } from "./plan/rhythms.ts"
import {
  messageAboutRhythm,
  pastDaysOf,
  pastGridOf,
  pastHitWords,
  rhythmMenuChoice,
  rhythmMenuItems,
  rhythmMenuPages,
  type RhythmMenuPage,
} from "./plan/rhythmActions.ts"
import { planRevisions, showingSample, type TaskChange } from "./plan/client.ts"
import {
  carrierOf,
  changedWords,
  changeFor,
  messageAbout,
  restoreOf,
  taskMenuChoice,
  taskMenuItems,
  taskMenuPages,
  type TaskMenuPage,
} from "./plan/taskActions.ts"
import { isOpen, projectName, withChange } from "./plan/lens.ts"
import { dayLabel, dayOf, zoneOf } from "./plan/days.ts"
import { sectionLabel, settingsRows, settingsSections } from "./settings/rows.ts"
import { SettingsView } from "./settings/Settings.ts"
import { Help } from "./shell/Help.ts"
import { ExitedView } from "./agent/Exited.ts"
import { ParkedView, parkedAddress, parkedByAgentId, parkedTerminal } from "./agent/Parked.ts"
import { AgentsList, BotsList } from "./shell/Lists.ts"
import { RowMenu, type MenuGrid, type MenuItem } from "./shell/Menu.ts"
import { Palette, type PaletteItem } from "./shell/Palette.ts"
import {
  doneAskRoute,
  pinLink,
  doneSection,
  Rail,
  RailStrip,
  TabBar,
  timeOf,
} from "./shell/Rail.ts"
import { type PlanAgent, type PlanAt, type PlanBot, PlanView } from "./plan/PlanView.ts"
import { ReviewView } from "./plan/ReviewView.ts"
import { TaskSheet } from "./plan/TaskSheet.ts"
import { Capture } from "./plan/CaptureBox.ts"
import { PicksBar, TaskDialogView } from "./plan/TaskBar.ts"
import { dragThreshold, dropOf, movedBy } from "./domain/pinOrder.ts"
import { UsageFooter, UsageStrip } from "./shell/Usage.ts"
import { Inbox } from "./shell/Inbox.ts"
import { arrivalOf, freshAsks, Toasts, toastFor } from "./shell/toasts.ts"
import { agentOverflow, botOverflow } from "./shell/header.ts"
import { EdgeBack } from "./ui/EdgeBack.ts"
import { Modal } from "./ui/Modal.ts"
import { MovingBackdrop } from "./ui/MovingBackdrop.ts"
import { Loading } from "./ui/Loading.ts"
import { Button, buttonClass, ButtonLink } from "./ui/Button.ts"
import { NameWithAi } from "./ui/Field.ts"

/** A notice's Open or Undo: an accent text control, 28px. */
const noticeActionClass =
  "text-button notice-undo inline-flex h-control cursor-pointer items-center px-1 text-13 text-accent underline underline-offset-4 hover:text-strong"

export const MakeDoc = Command.make("app/MakeDoc", {}, () =>
  Effect.promise(async () => {
    const got = await createDoc("Untitled doc")
    if (!got.ok) return AppMessage.Noticed({ text: `Could not create doc: ${got.reason}` })
    docsChanged()
    return AppMessage.ClickedGo({ route: docRoute(got.value.id) })
  }),
)

/** Puts a Library page's closed tab back in its pane, as throne kept it, then goes to it (`to`, an href). */
export const ReopenLibraryPage = Command.make(
  "app/ReopenLibraryPage",
  { args: { page: Schema.String, id: Schema.String, to: Schema.String } },
  ({ page, id, to }) =>
    Effect.promise(async () => {
      const got = await reopenLibraryPage(page, id)
      if (!got.ok) return AppMessage.Noticed({ text: `Could not open it: ${got.reason}` })
      const route = AppRoute.parse(to)
      return route._tag === "Some"
        ? AppMessage.ClickedGo({ route: route.value })
        : AppMessage.Noticed({ text: "Could not open it." })
    }),
)

/** The Library reads its pages again: an agent opened one. */
export const NoteLibrary = Command.make("app/NoteLibrary", {}, () =>
  Effect.sync(() => {
    docsChanged()
  }),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)
const replace = (route: AppRoute) => Router.replace(AppRoute, route).pipe(Command.asNoop)

/**
 * The done agent an old link on screen meant: its agent was archived, so its
 * page is Done's, where it can be resumed. Only once a connected fleet is
 * read, so a live terminal that answers to the link always wins.
 */
/**
 * A hit on a rhythm drawn at once, in the Plan and in what Now draws, before
 * throne answers: today's, or a past day's with `day`.
 */
const hitLogged = (model: AppModel, id: string, on: boolean, day?: string): AppModel => {
  const plan = model.plan
  const today = plan?.today
  const mark = (rhythm: RhythmView) =>
    rhythm.id === id && today !== undefined ? withHitOn(rhythm, day ?? today, today, on) : rhythm
  return {
    ...model,
    plan:
      plan === null || plan.rhythms === undefined
        ? plan
        : { ...plan, rhythms: plan.rhythms.map(mark) },
    needsMe:
      model.needsMe === null ||
      model.needsMe.rhythmsToday === undefined ||
      (day !== undefined && day !== today)
        ? model.needsMe
        : {
            ...model.needsMe,
            rhythmsToday: on
              ? model.needsMe.rhythmsToday.filter((one) => one.id !== id)
              : model.needsMe.rhythmsToday,
          },
  }
}

const archivedOnScreen = (model: AppModel): Parked | undefined => {
  const place = placeOf(model.route)
  const world = model.world
  // An empty fleet from a server still reaching herdr-core says nothing about what is live.
  if (place.kind !== "agent" || !world.fleetLoaded || !world.connected) return undefined
  if (agentById(world, place.id) || endedById(world, place.id)) return undefined
  if (model.awaiting !== null && model.awaiting.replaceAll("/", "~") === place.id) return undefined
  return parkedByAgentId(world.parked, place.id)
}

/** How long a notice stays at the foot of the screen, and how long a held action's Undo lasts. */
const noticeFor = "5 seconds"
export const holdMs = 5000

/** How often the lists that have no stream of their own are read again while the page is in view. */
export const readsEvery = "15 seconds"

/** What the texture images are drawn for: a change in any of it draws them again. */
const textureKey = (model: AppModel): string => {
  const theme = activeTheme(model)
  return JSON.stringify([
    theme.id,
    theme.scheme,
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
  if (k === 0) return null
  return RenderTexture.make({
    key,
    a: theme.ansi.blue,
    b: theme.ansi.magenta,
    c: theme.ansi.yellow,
    light: theme.scheme === "light",
    k,
  })
}

/** The agent on screen, when the route names one the fleet has. */
/** A terminal the chat can talk to: an agent's, or a bot's own session. */
const chatTerminal = (world: AppModel["world"], id: string): Terminal | undefined =>
  agentById(world, id) ??
  world.terminals.find((one) => one.live && botOf(one) !== null && idOf(one) === id)

/** Only a send that relies on the last transcript read needs to recheck its cursor. */
const chatCommand = (
  world: AppModel["world"],
  terminal: Terminal,
  text: string,
  chat: string | null,
  restore: string,
) => {
  const args = { terminal: terminal.address, text, chat, restore }
  if (!shouldQueueChat(terminal)) return SendToTerminal.make(args)
  const transcript = world.transcripts[terminal.address]
  return transcript && !shouldQueueChat(terminal, transcript.records)
    ? SendToTerminal.make({ ...args, after: transcript.cursor })
    : QueueToTerminal.make(args)
}

/** The bot whose session is on screen: its Chat tab. */
const botSessionOnScreen = (model: AppModel): Terminal | undefined => {
  const place = placeOf(model.route)
  return place.kind === "bot" && place.tab === "chat"
    ? terminalOfBot(model.world.terminals, place.name)
    : undefined
}

/** The bot whose page is on screen, any tab: its terminal. */
const botTerminalOnScreen = (model: AppModel): Terminal | undefined => {
  const place = placeOf(model.route)
  return place.kind === "bot" ? terminalOfBot(model.world.terminals, place.name) : undefined
}

/** A bot's own Claude Code session as a chat, the same view an agent's Chat is. */
const BotSession = (
  h: Html.H<AppMessage>,
  model: AppModel,
  name: string,
  /** Drawn inside its page's pane, where its asks can be left to the Asks tab. */
  inPane = false,
): View.Content<AppMessage, never> => {
  const terminal = terminalOfBot(model.world.terminals, name)
  const bot = model.world.bots.find((one) => one.name === name)
  const starting = bot !== undefined && botState(model.world, bot) === "starting"
  // Starting with no terminal yet: the chat's own shape, waiting, not a blank box.
  // Once it has a terminal the composer works, even before its session is read.
  if (starting && terminal === undefined)
    return ChatLoading(h, {
      title: name,
      status: `Starting ${name}…`,
      placeholder: `Starting ${name}…`,
    })
  // A bot is a Claude Code session whatever its terminal reports running (fnox wraps it).
  return terminal !== undefined
    ? ChatOrLoading(
        h,
        model,
        terminal,
        name,
        botRoute(name, "terminal"),
        starting ? `Starting ${name}…` : undefined,
        inPane,
      )
    : h.p
        .class("empty px-4 py-6 text-13 text-muted")
        .children(`${name} is not running, so it has no session to show. Start it from the bar.`)
}

const agentOnScreen = (model: AppModel): Terminal | undefined => {
  const place = placeOf(model.route)
  return place.kind === "agent" ? agentById(model.world, place.id) : undefined
}

/** The page on screen that has a pane: an agent's id, a bot's `bot:<name>`. */
const panePage = (model: AppModel): string | undefined => {
  const place = placeOf(model.route)
  return place.kind === "agent" ? place.id : place.kind === "bot" ? botPage(place.name) : undefined
}

/** A change to a page's pane: a field set to undefined goes back to its default. */
type PaneChange = { readonly [K in keyof Pane]?: Pane[K] | undefined }

/** A page's pane with a change made to it; no other page's moves. */
const withPane = (model: AppModel, page: string, change: PaneChange): AppModel => {
  const merged: Record<string, unknown> = { ...model.panes[page], ...change }
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
  return { ...model, panes: { ...model.panes, [page]: merged as Pane } }
}

/** What of that change throne keeps for the page (not what is this page's only). */
const savePane = (page: string, change: PaneChange) =>
  SavePane.make({
    page,
    change: {
      ...("orientation" in change ? { orientation: change.orientation ?? null } : {}),
      ...("size" in change ? { size: change.size ?? null } : {}),
      ...(change.tabs === undefined ? {} : { tabs: change.tabs }),
      ...("selected" in change ? { selected: change.selected ?? null } : {}),
      ...("hidden" in change ? { hidden: change.hidden ?? null } : {}),
      ...("filesView" in change ? { filesView: change.filesView ?? null } : {}),
      ...("file" in change
        ? {
            file:
              change.file === null || change.file === undefined
                ? null
                : { path: change.file.path, line: change.file.line },
          }
        : {}),
    },
  })

/**
 * The page's pane with `tab` open and shown: brought back when it was put
 * away, and on a phone the side area shown. `extra` rides along (a file for Files).
 */
const showTab = (
  model: AppModel,
  page: string,
  tab: string,
  extra: PaneChange = {},
): { readonly next: AppModel; readonly kept: PaneChange } => {
  const pane = model.panes[page]
  const tabs = withTab(paneTabs(model, page), tab)
  const kept: PaneChange = {
    tabs,
    selected: tab,
    ...extra,
    // Shown from here on, until the person puts it away: closing a tab never does.
    ...(pane?.hidden === false ? {} : { hidden: false }),
  }
  const next = withPane(model, page, {
    ...kept,
    ...(model.narrow ? { phone: "side" as const } : {}),
  })
  return { next, kept }
}

/**
 * The page's pane without `tab` (never a view's): its neighbour shown, and
 * nothing left expanded once only its Files are left.
 */
const closeTab = (
  model: AppModel,
  page: string,
  tab: string,
): { readonly next: AppModel; readonly kept: PaneChange } => {
  const tabs = paneTabs(model, page)
  if (isView(tab) || !tabs.includes(tab)) return { next: model, kept: {} }
  const pane = model.panes[page]
  const after = withoutTab(tabs, tab, shownTab(tabs, pane))
  const bare = after.tabs.every((one) => one === "files")
  const kept: PaneChange = {
    tabs: after.tabs,
    selected: after.selected,
    // Shown, it stays shown with its Files: only the person puts it away.
    ...(sideOpen(pane, tabs) && !sideOpen(pane, after.tabs) ? { hidden: false } : {}),
  }
  const next = withPane(model, page, {
    ...kept,
    ...(bare ? { expanded: undefined } : {}),
  })
  return { next, kept }
}

/** Whether the keys were last in one of a page's terminals beside its agent. */
const typingBeside = (model: AppModel, page: string): boolean => {
  const host = hostOf(model.world, page)
  const focused = model.focusedPane
  return (
    host !== undefined &&
    focused !== null &&
    childrenOf(model.world, host.address).some((kid) => kid.address === focused)
  )
}

/** A file for a page's Files to show: a sequence number newer than the page's last. */
const fileFor = (model: AppModel, page: string, path: string, line: number | null) => ({
  seq: Math.max(Date.now(), (model.panes[page]?.file?.seq ?? 0) + 1),
  path,
  line,
})

/** Where a waiting thing is answered: its agent, its bot's chat, or the bot that is down. */
const waitingRoute = (one: Waiting): AppRoute =>
  one.kind === "agent"
    ? agentRoute(idOf(one.terminal))
    : one.kind === "bot"
      ? botRoute(one.bot.name)
      : askRoute(one.ask)

/** Every agent, bot and section the palette can reach, and its actions. */
export const paletteItems = (model: AppModel): ReadonlyArray<PaletteItem> => {
  const world = shownWorld(model)
  const items: Array<PaletteItem> = []
  for (const one of waiting(world)) {
    if (one.kind === "agent") {
      items.push({
        id: `agent:${idOf(one.terminal)}`,
        label: rowTitleOf(one.terminal),
        hint: statusLine(one.terminal),
        meta: projectOf(one.terminal),
        mark: "needs-you",
        group: "Needs you",
      })
    } else if (one.kind === "bot") {
      items.push({
        id: `bot:${one.bot.name}`,
        label: one.bot.name,
        hint: one.bot.health?.reason ?? "Down",
        meta: one.bot.machine ?? "this machine",
        mark: "needs-you",
        group: "Needs you",
      })
    } else {
      items.push({
        id: `ask:${one.ask.id}`,
        label: one.ask.question,
        hint: `${askerOf(one.ask)} asks`,
        meta: askerOf(one.ask),
        mark: "needs-you",
        group: "Needs you",
      })
    }
  }
  // Then the agents, then the bots.
  const asking = new Set(
    waiting(world).flatMap((one) => (one.kind === "agent" ? [one.terminal.address] : [])),
  )
  for (const terminal of ownAgents(world).filter((one) => !isTerminal(one))) {
    if (asking.has(terminal.address)) continue
    items.push({
      id: `agent:${idOf(terminal)}`,
      label: rowTitleOf(terminal),
      hint: statusLine(terminal),
      meta: projectOf(terminal),
      mark: attention(terminal),
      group: "Agents",
    })
  }
  for (const bot of world.bots) {
    items.push({
      id: `bot:${bot.name}`,
      label: bot.name,
      hint: whereOf(bot, world.core),
      mark: botState(world, bot),
      group: "Bots",
    })
  }
  for (const terminal of shells(world)) {
    items.push({
      id: `agent:${idOf(terminal)}`,
      label: rowTitleOf(terminal),
      hint: terminal.cwd ?? "",
      meta: projectOf(terminal),
      mark: "terminal",
      group: "Terminals",
    })
  }
  // Done, newest first: the agents marked done and the settled asks.
  for (const item of doneItems(world)) {
    if (item.kind === "agent") {
      items.push({
        id: `parked:${item.parked.id}`,
        label: item.parked.title,
        hint: item.parked.summary ?? "",
        meta: `done ${ago(model.now, item.ms)}`,
        mark: "quiet",
        group: "Done",
      })
    } else {
      items.push({
        id: `done-ask:${item.ask.id}`,
        label: item.ask.question,
        hint: `${askerOf(item.ask)} asked`,
        meta: `done ${ago(model.now, item.ms)}`,
        mark: "ask",
        group: "Done",
      })
    }
  }
  for (const section of settingsSections) {
    items.push({
      id: `settings:${section.id}`,
      label: section.label,
      hint: "Settings",
      group: "Settings",
    })
  }
  for (const row of settingsRows) {
    items.push({
      id: `settings:${row.section}/${row.id}`,
      label: row.id === "advanced" ? `Advanced: ${row.words.join(", ")}` : row.title,
      hint: `${sectionLabel(row.section)} settings`,
      group: "Settings",
    })
  }
  items.push({
    id: "now",
    label: "Go to Now",
    hint: "What needs you, what is working",
    group: "Actions",
  })
  items.push({
    id: "log",
    label: "Go to the Log",
    hint: "What passed through throne: pushes, messages, tool calls",
    group: "Actions",
  })
  items.push({
    id: "log:webhooks",
    label: "Go to Webhooks",
    hint: "What comes in, which bot, agent, Duet channel or Claude project it goes to, and its log",
    group: "Actions",
  })
  items.push(...planItems(model))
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
  const seen = seenOf(model)
  items.push({
    id: "park-quiet",
    label: "Archive all quiet agents",
    hint: `${quiet(world, seen).filter(parkable).length} agents`,
    group: "Actions",
  })
  items.push({
    id: "park-done",
    label: "Archive all finished agents",
    hint: `${finished(world, seen).filter(parkable).length} agents`,
    group: "Actions",
  })
  return items
}

/** Plan in the palette: its lenses, every area and active project, and every open task. */
const planItems = (model: AppModel): ReadonlyArray<PaletteItem> => {
  const plan = model.plan
  if (model.planState === "absent") return []
  const lenses: ReadonlyArray<PaletteItem> = [
    { id: "plan:upcoming", label: "Plan", hint: "Open tasks by date", group: "Plan" },
    { id: "plan:areas", label: "Plan: Areas", hint: "Every area, worst first", group: "Plan" },
    {
      id: "plan:blocked",
      label: "Plan: Blocked",
      hint: "What cannot move, and why",
      group: "Plan",
    },
    {
      id: "plan:tasks",
      label: "Plan: Tasks",
      hint: "Every task in one place",
      group: "Plan",
    },
    { id: "plan:review", label: "Review the week", hint: "Seven short lists", group: "Plan" },
  ]
  if (plan === null) return lenses
  const areaName = (id: string | null) => plan.areas.find((one) => one.id === id)?.name ?? ""
  return [
    ...lenses,
    ...plan.areas
      .filter((area) => !area.archived)
      .map((area): PaletteItem => ({
        id: `area:${area.id}`,
        label: area.name,
        hint: area.health.reason,
        meta: area.lead ?? "to route",
        group: "Plan",
      })),
    ...plan.projects
      .filter((project) => project.state === "active")
      .map((project): PaletteItem => ({
        id: `project:${project.id}`,
        label: projectName(project),
        hint: project.health.reason,
        meta: areaName(project.areaId),
        group: "Plan",
      })),
    ...plan.tasks.filter(isOpen).map((task): PaletteItem => ({
      id: `task:${task.id}`,
      label: task.title,
      hint: task.where,
      meta: task.due === null ? (task.carriedBy ?? "") : dayLabel(task.due, plan.today),
      group: "Tasks",
    })),
  ]
}

/** A group menu's target, as `groupMenuTarget` wrote it: the group's name and its terminals' ids. */
const groupOf = (json: string): { name: string; ids: ReadonlyArray<string> } => {
  try {
    const parsed = JSON.parse(json) as { name?: unknown; ids?: unknown }
    return {
      name: typeof parsed.name === "string" ? parsed.name : "",
      ids: Array.isArray(parsed.ids)
        ? parsed.ids.filter((one): one is string => typeof one === "string")
        : [],
    }
  } catch {
    return { name: "", ids: [] }
  }
}

/** "Open in claude.ai" as a link item, only for a claude.ai address. */
const claudeLink = (url: string | null | undefined) =>
  typeof url === "string" && url.startsWith("https://claude.ai/")
    ? [
        {
          id: "remote",
          label: "Open in claude.ai",
          danger: false,
          href: url,
          icon: "external" as const,
        },
      ]
    : []

const menuItemsOf = (
  model: AppModel,
  target: string,
): { label: string; items: ReadonlyArray<MenuItem>; grid?: MenuGrid } => {
  const [raw = "", id = ""] = target.split(/:(.*)/s)
  // "agentf"/"botf": the ⋯ of a header too narrow for its toggles, which it then carries.
  const folded = raw === "agentf" || raw === "botf"
  const kind = folded ? raw.slice(0, -1) : raw
  const here = placeOf(model.route)
  if (kind === "task") return taskMenuOf(model, id)
  if (kind === "rhythm") return rhythmMenuOf(model, id)
  if (kind === "new")
    return {
      label: "New",
      items: [
        { id: "agent", label: "New agent", danger: false },
        { id: "terminal", label: "New terminal", danger: false },
        { id: "task", label: "New task", danger: false, apart: true },
        { id: "doc", label: "New doc", danger: false },
        { id: "job", label: "New job", danger: false },
      ],
    }
  if (kind === "group") {
    const group = groupOf(id)
    const n = group.ids.length
    return {
      label: group.name,
      items: [
        {
          id: "close-all",
          label: n === 1 ? "Close its terminal" : `Close all ${n} terminals`,
          danger: true,
        },
      ],
    }
  }
  if (kind === "theme") {
    const theme = allThemes(model).find((one) => one.id === id)
    if (!theme) return { label: "Theme", items: [] }
    const used = model.appearance[theme.scheme] === theme.id
    return {
      label: theme.name,
      items: [
        ...(used
          ? []
          : [
              {
                id: "use",
                label: `Use for ${theme.scheme}`,
                danger: false,
                icon: theme.scheme === "light" ? ("sun" as const) : ("moon" as const),
              },
            ]),
        {
          id: "edit",
          label: theme.builtIn ? "Backdrop and texture" : "Edit",
          danger: false,
          icon: "settings" as const,
        },
        { id: "duplicate", label: "Duplicate and edit", danger: false },
        { id: "copy", label: "Copy as JSON", danger: false },
        ...(theme.builtIn ? [] : [{ id: "delete", label: "Delete", danger: true, apart: true }]),
      ],
    }
  }
  if (kind === "agent") {
    const terminal = agentById(model.world, id)
    if (!terminal) return { label: id, items: [] }
    // The header's ⋯ (agentf) holds what its group could not fit; a row's right click
    // (agent) always gets the row's menu, even for the agent on screen.
    const onPage = folded
    return {
      label: titleOf(terminal),
      items: [
        // A row's menu opens it; the header's holds the buttons its group could not fit
        // (never its views: those are the dropdown's), then what ends it.
        ...(onPage ? [] : [{ id: "open", label: "Open", danger: false }]),
        // A row's menu pins it to the sidebar, above Agents; a child goes with its parent.
        ...(onPage || parentOf(terminal) !== undefined
          ? []
          : model.pins.includes(terminal.address)
            ? [{ id: "unpin", label: "Unpin", danger: false }]
            : [{ id: "pin", label: "Pin", danger: false }]),
        ...(onPage
          ? agentOverflow(model, terminal).flatMap((one): ReadonlyArray<MenuItem> =>
              one === "remote"
                ? claudeLink(model.remote[terminal.address])
                : one === "restart"
                  ? [{ id: "restart", label: "Restart", danger: false, icon: "restart" }]
                  : one === "park"
                    ? [
                        {
                          id: "park",
                          label: "Archive",
                          danger: false,
                          apart: true,
                          icon: "park",
                        },
                      ]
                    : one === "close"
                      ? [
                          {
                            id: "close",
                            label: endLabel(terminal),
                            danger: true,
                            apart: !archivable(terminal),
                            icon: "close-agent",
                          },
                        ]
                      : [],
            )
          : []),
        // A row's right click renames, parks and closes; the header has these as
        // its title and icons, and its ⋯ only what folded.
        ...(onPage
          ? []
          : [
              { id: "rename", label: "Rename…", danger: false },
              // A new agent that goes on from its conversation so far, nested under it.
              ...(forkable(terminal) ? [{ id: "fork", label: "Fork", danger: false }] : []),
              ...(archivable(terminal) && forkable(terminal)
                ? [{ id: "restart", label: "Restart", danger: false }]
                : []),
              ...(parkable(terminal)
                ? [{ id: "park", label: "Archive", danger: false, apart: true }]
                : []),
              { id: "close", label: endLabel(terminal), danger: true, apart: !parkable(terminal) },
            ]),
      ],
    }
  }
  if (kind === "park") {
    // The header's Archive button's right click: the one way there to delete instead.
    const terminal = agentById(model.world, id)
    return {
      label: terminal ? titleOf(terminal) : id,
      items: terminal ? [{ id: "close", label: endLabel(terminal), danger: true }] : [],
    }
  }
  if (kind === "pane-tab") {
    // A child's tab, right-clicked: its address after the colon.
    const child = model.world.terminals.find((one) => one.address === id)
    return {
      label: child ? titleOf(child) : id,
      items: child
        ? [
            { id: "rename", label: "Rename…", danger: false },
            { id: "close", label: `Close ${titleOf(child)}`, danger: true, apart: true },
          ]
        : [],
    }
  }
  if (kind === "parked") {
    const parked = model.world.parked.find((one) => String(one.id) === id)
    if (!parked) return { label: id, items: [] }
    return {
      label: parked.title,
      items: [
        ...(here.kind === "parked" && here.id === parked.id
          ? []
          : [{ id: "open", label: "Open", danger: false }]),
        { id: "resume", label: "Resume", danger: false },
        { id: "rename", label: "Rename…", danger: false },
        { id: "forget", label: "Forget", danger: true, apart: true },
      ],
    }
  }
  const bot = model.world.bots.find((one) => one.name === id)
  if (!bot) return { label: id, items: [] }
  const botTerminal = terminalOfBot(model.world.terminals, bot.name)
  const running = !bot.held && (bot.terminal !== null || botTerminal !== undefined)
  // The header's ⋯ (botf) holds what its group could not fit; a row's right click
  // (bot) always gets the row's menu, even for the bot on screen.
  const onPage = folded
  // A row's menu opens it and acts on it; the header's holds only the buttons its group
  // could not fit. Views are the header's dropdown and gear, never here.
  const actions = [
    running
      ? { id: "stop", label: "Stop", danger: false }
      : { id: "start", label: "Start", danger: false },
    ...(running ? [{ id: "restart", label: "Restart", danger: false }] : []),
  ]
  const held = onPage ? botOverflow(model, bot.name) : []
  return {
    label: bot.name,
    items: onPage
      ? held.flatMap((one): ReadonlyArray<MenuItem> => {
          const terminal = terminalOfBot(model.world.terminals, bot.name)
          if (one === "remote")
            return claudeLink(terminal ? model.remote[terminal.address] : undefined)
          if (one === "settings")
            return [{ id: "nav:setup", label: "Settings", danger: false, icon: "gear" }]
          if (one === "fork") return [{ id: "fork", label: "Fork", danger: false, icon: "fork" }]
          const action = actions.find((item) => (item.id === "restart" ? "restart" : "run") === one)
          return action
            ? [
                {
                  ...action,
                  icon: action.id as "start" | "stop" | "restart",
                  apart: action.id !== "restart",
                },
              ]
            : []
        })
      : [
          { id: "nav:chat", label: "Open", danger: false },
          // A new agent that goes on from its conversation so far, nested under it.
          ...(botTerminal !== undefined && forkable(botTerminal)
            ? [{ id: "fork", label: "Fork", danger: false }]
            : []),
          model.pins.includes(botPin(bot.name))
            ? { id: "unpin", label: "Unpin", danger: false }
            : { id: "pin", label: "Pin", danger: false },
          ...actions.map((one, at) => ({ ...one, apart: at === 0 })),
          // Set apart at the foot: it asks first, in the dialog Settings' Delete bot… opens.
          { id: "delete", label: "Delete…", danger: true, apart: true },
        ],
  }
}

/**
 * The ask a notification opened the page at, once both the fleet and the
 * asks have been read (agents' dialogs and asks share one order): its card
 * focused, in Now's carousel or the Inbox's. One answered meanwhile opens nothing.
 */
export const openedAsk = (model: AppModel): AppModel => {
  const open = model.openAsk
  if (open === null) return model
  const world = model.world
  if (world.chat === "absent") return { ...model, openAsk: null }
  if (!world.fleetLoaded || world.chat !== "present") return model
  const at = waiting(shownWorld(model)).findIndex(
    (one) => one.kind === "ask" && one.ask.id === open.id,
  )
  if (at < 0) return { ...model, openAsk: null }
  return {
    ...model,
    openAsk: null,
    focusCard: at,
    inbox: open.in === "inbox" || model.inbox,
  }
}

export const AppProps = Schema.Struct({
  route: AppRoute,
  now: Schema.Number,
  /** The ask a notification opened the page at, read from the URL's `ask` (main.ts). */
  openAsk: Schema.optionalKey(OpenAsk),
})

/** The model the app opens with, before the server has said anything. */
export const initialModel = (route: AppRoute, now: number): AppModel => ({
  world: emptyWorld,
  route,
  now,
  narrow: false,
  railOpen: true,
  beforeSettings: null,
  beforeLibrary: null,
  jobTabs: {},
  atLeast1440: false,
  atLeast1248: false,
  atLeast1024: true,
  visible: true,
  palette: false,
  menu: null,
  menus: 0,
  confirm: null,
  deletingBot: null,
  renaming: null,
  seen: {},
  marking: {},
  marks: 0,
  pins: [],
  pinRev: 0,
  drafts: {},
  draftTransfers: {},
  draftFiles: {},
  agentView: {},
  newAgentView: "chat",
  chatOpen: {},
  chatFiles: {},
  sessionCommands: {},
  chatSending: {},
  agentViewSaving: {},
  chatAway: {},
  promptOutOfView: {},
  chatImage: null,
  diffsOpen: {},
  picks: {},
  answered: {},
  answeredAsks: {},
  lastDrop: null,
  quietOpen: true,
  doneAll: false,
  notice: null,
  toasts: [],
  held: {},
  awaiting: null,
  creator: {
    open: false,
    kind: "git",
    preset: "",
    n: 0,
    opened: now,
    problem: null,
    busy: false,
    last: false,
    picks: null,
    stay: false,
    made: 0,
  },
  lastKind: null,
  focusCard: 0,
  openAsk: null,
  expanded: {},
  folded: {},
  help: false,
  helpQuery: "",
  recordingShortcut: null,
  agentOrder: "priority",
  uiStateRead: false,
  remote: {},
  sdkLive: {},
  pictureRev: {},
  tip: null,
  inbox: false,
  meetingOpen: false,
  panes: {},
  focusedPane: null,
  pinDrag: null,
  drag: null,
  tabDrop: null,
  appearance: defaultAppearance,
  appearanceStored: "unknown",
  systemDark: true,
  customThemes: [],
  themesDir: "~/.config/throne/themes",
  themeProblems: [],
  fx: { key: "", glow: "", grain: "" },
  themeCard: "execution-associates",
  editingTheme: null,
  themeEditorTab: "interface",
  themeEditorMode: "hand",
  themeOriginal: null,
  themeHistory: [],
  themeEchoes: [],
  themePreview: { screen: "home", device: "desktop", compare: false, side: "preview" },
  themeAgents: {},
  importProblems: [],
  plan: null,
  planState: "unknown",
  needsMe: null,
  jobRuns: null,
  sheet: null,
  capture: { open: false, text: "", n: 0 },
  made: 0,
  taskPicks: { ids: [], anchor: null },
  completing: [],
  taskDialog: null,
  rhythmEdit: null,
})

/**
 * The cockpit's root: it holds what the server has said (the world) and the
 * person's place in it, and picks the screen the route names. Child
 * components keep only what is theirs alone: the launcher's fields, the
 * palette's query, a menu's focus, a bot's chat, a settings section.
 */
/** The agents as Plan's rows and panels show them: where each works, its mark and its time. */
const planAgents = (model: AppModel): ReadonlyArray<PlanAgent> =>
  runningAgents(model.world).map((terminal) => ({
    address: terminal.address,
    id: idOf(terminal),
    title: titleOf(terminal),
    repo: projectOf(terminal).split(" · ")[0] ?? "",
    mark: markOf(terminal, model.seen),
    time: timeOf(model, terminal),
  }))

/** The bots as Plan's lead panels show them: their state and their open asks. */
const planBots = (model: AppModel): ReadonlyArray<PlanBot> => {
  const asks = openAsks(model.world.asks)
  return model.world.bots.map((bot) => ({
    name: bot.name,
    state: botState(model.world, bot),
    asks: asks.filter((ask) => ask.bot === bot.name).length,
  }))
}

/** The pages whose tasks can be picked, where the bar of picked ones shows. */
const picksShown = (place: ReturnType<typeof placeOf>) =>
  place.kind === "now" || place.kind === "plan" || place.kind === "area" || place.kind === "project"

/** Now's Only you after a change: a task that closed leaves it, one that changed is redrawn. */
const needsMeAfter = (
  needsMe: NeedsMe | null,
  plan: PlanSnapshot,
  ids: ReadonlyArray<string>,
): NeedsMe | null =>
  needsMe === null
    ? null
    : {
        ...needsMe,
        onlyYou: needsMe.onlyYou.flatMap((task) => {
          if (!ids.includes(task.id)) return [task]
          const changed = plan.tasks.find((one) => one.id === task.id)
          return changed === undefined || isOpen(changed) ? [changed ?? task] : []
        }),
      }

/** The picks without these tasks (they closed and leave the page). */
const unpicked = (model: AppModel, ids: ReadonlyArray<string>) => {
  const left = model.taskPicks.ids.filter((one) => !ids.includes(one))
  return left.length === model.taskPicks.ids.length
    ? model.taskPicks
    : { ids: left, anchor: left.length === 0 ? null : model.taskPicks.anchor }
}

const taskPageOf = (page: string): TaskMenuPage =>
  taskMenuPages.find((one) => one === page) ?? "root"

/**
 * A task menu's target: `task:<page>|<1 for picked ones>|<ids>`. The menu
 * reads its tasks from the Plan when it draws, so it is never stale.
 */
const taskMenuTarget = (page: TaskMenuPage, ids: ReadonlyArray<string>, picked: boolean) =>
  `task:${page}|${picked ? "1" : "0"}|${ids.join(",")}`

const readTaskTarget = (id: string) => {
  const [page = "root", picked = "0", ids = ""] = id.split("|")
  return { page: taskPageOf(page), picked: picked === "1", ids: ids.split(",").filter(Boolean) }
}

const openTaskMenu = (
  model: AppModel,
  page: TaskMenuPage,
  ids: ReadonlyArray<string>,
  picked: boolean,
  at: { readonly x: number; readonly y: number },
): AppModel => ({
  ...model,
  menu: { target: taskMenuTarget(page, ids, picked), x: at.x, y: at.y, n: model.menus + 1 },
  menus: model.menus + 1,
})

/** Who a task's (or a rhythm's) "Message …" reaches: the live agent on it, else its running bot. */
const taskCarrier = (model: AppModel, task: Pick<TaskView, "agent" | "carriedBy">) =>
  carrierOf(
    task,
    model.world.terminals
      .filter((one) => one.live)
      .map((one) => ({ address: one.address, id: idOf(one), title: titleOf(one) })),
    model.world.bots.map((bot) => {
      const terminal = terminalOfBot(model.world.terminals, bot.name)
      return {
        name: bot.name,
        terminal: !bot.held && terminal?.live === true ? terminal.address : null,
      }
    }),
  )

/** A task's own address, whole, for a link or a message. */
const taskLink = (id: string) => `${globalThis.location?.origin ?? ""}${href(taskRoute(id))}`

/** A task's menu, or the picked ones': the page it shows, for the tasks the Plan still has. */
const taskMenuOf = (model: AppModel, id: string) => {
  const target = readTaskTarget(id)
  const plan = model.plan
  const tasks = (plan?.tasks ?? []).filter((one) => target.ids.includes(one.id))
  const one = tasks.length === 1 && !target.picked ? tasks[0] : undefined
  return {
    label: one?.title ?? `${tasks.length} tasks`,
    items:
      plan === null
        ? []
        : taskMenuItems({
            tasks,
            selection: target.picked,
            page: target.page,
            carrier: one === undefined ? null : taskCarrier(model, one),
            today: plan.today,
            areas: plan.areas
              .filter((area) => !area.archived)
              .map((area) => ({ id: area.id, name: area.name })),
            bots: model.world.bots.map((bot) => bot.name),
          }),
  }
}

/** A rhythm menu's target: `rhythm:<page>|<id>`. It reads the rhythm from the Plan as it draws. */
const rhythmMenuTarget = (page: RhythmMenuPage, id: string) => `rhythm:${page}|${id}`

const readRhythmTarget = (target: string) => {
  const [page = "root", id = ""] = target.split("|")
  return { page: rhythmMenuPages.find((one) => one === page) ?? "root", id }
}

const openRhythmMenu = (
  model: AppModel,
  page: RhythmMenuPage,
  id: string,
  at: { readonly x: number; readonly y: number },
): AppModel => ({
  ...model,
  menu: { target: rhythmMenuTarget(page, id), x: at.x, y: at.y, n: model.menus + 1 },
  menus: model.menus + 1,
})

/** The day a rhythm began, in Plan's time zone: no hit is marked before it. */
const rhythmBegan = (plan: PlanSnapshot, rhythm: RhythmView) =>
  dayOf(rhythm.createdAt, zoneOf(plan))

/** Where a rhythm is drawn to edit: its area's page, or Plan's areas for one with no area. */
const rhythmRoute = (rhythm: RhythmView): AppRoute =>
  rhythm.areaId === null ? planRoute() : areaRoute(rhythm.areaId)

const rhythmLink = (rhythm: RhythmView) =>
  `${globalThis.location?.origin ?? ""}${href(rhythmRoute(rhythm))}`

/** A rhythm's menu: the page it shows, for the rhythm the Plan still has. */
const rhythmMenuOf = (model: AppModel, target: string) => {
  const { page, id } = readRhythmTarget(target)
  const plan = model.plan
  const rhythm = plan?.rhythms?.find((one) => one.id === id)
  if (plan === null || rhythm === undefined) return { label: "Rhythm", items: [] }
  const began = rhythmBegan(plan, rhythm)
  return {
    label: page === "days" ? `${rhythm.name}: a past day` : rhythm.name,
    items: rhythmMenuItems({
      rhythm,
      page,
      carrier: taskCarrier(model, { agent: null, carriedBy: rhythm.carriedBy }),
      today: plan.today,
      began,
    }),
    ...(page === "days" ? { grid: pastGridOf(rhythm, plan.today, began) } : {}),
  }
}

/** Where a task's page sits: its project, else its area, else Plan. */
const planAtOfTask = (model: AppModel, id: string): PlanAt => {
  const task = model.plan?.tasks.find((one) => one.id === id)
  if (task?.projectId) return { kind: "project", id: task.projectId }
  if (task?.areaId) return { kind: "area", id: task.areaId }
  return task ? { kind: "plan", lens: "tasks", on: "none" } : { kind: "plan", lens: "upcoming" }
}

/** The area or project a new task starts on: the one being looked at. */
const captureContext = (model: AppModel) => {
  const place = placeOf(model.route)
  const at: PlanAt | null =
    place.kind === "area" || place.kind === "project"
      ? { kind: place.kind, id: place.id }
      : place.kind === "task"
        ? planAtOfTask(model, place.id)
        : null
  if (at?.kind === "project") {
    const project = model.plan?.projects.find((one) => one.id === at.id)
    return { areaId: project?.areaId ?? null, projectId: at.id }
  }
  return { areaId: at?.kind === "area" ? at.id : null, projectId: null }
}

const planKey = (at: PlanAt) =>
  at.kind === "plan" ? `plan:${at.lens}${at.on ? `:${at.on}` : ""}` : `${at.kind}:${at.id}`

/** The shortcut awaiting its new keys, while its row is on screen. */
const recordingKeys = (model: AppModel): string | null =>
  AppRoute.print(model.route).startsWith("/settings/appearance/shortcuts")
    ? model.recordingShortcut
    : null

/** The next key press, taken before the page or the browser acts on it. */
const recordShortcut = (id: string) =>
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const take = (event: KeyboardEvent) => {
          const bare = !event.ctrlKey && !event.metaKey && !event.altKey
          const keys =
            bare && (event.key === "Backspace" || event.key === "Delete") ? "" : comboOf(event)
          const cancel = bare && event.key === "Escape"
          if (keys === null && !cancel) return
          event.preventDefault()
          event.stopPropagation()
          Queue.offerUnsafe(
            queue,
            keys === null
              ? AppMessage.ClickedRecordShortcut({ id: null })
              : AppMessage.ChangedShortcut({ id, keys }),
          )
        }
        window.addEventListener("keydown", take, true)
        return take
      }),
      (take) => Effect.sync(() => window.removeEventListener("keydown", take, true)),
    ),
  )

const shortcutRows = (model: AppModel) => {
  const on = (
    id: ShortcutId,
    row: { readonly message: AppMessage; readonly whileModal?: boolean },
  ) =>
    rowsFor(keysFor(id, model.appearance.keys ?? {})).map((keys) => ({
      ...keys,
      whileTyping: true,
      ...row,
    }))
  const help = model.help ? AppMessage.ClosedHelp() : AppMessage.OpenedHelp()
  return [
    ...on("new-task", {
      message: model.capture.open
        ? AppMessage.ClosedCapture()
        : AppMessage.OpenedCapture({ text: "" }),
    }),
    ...on("palette", {
      whileModal: true,
      message: model.palette ? AppMessage.DismissedPalette() : AppMessage.OpenedPalette(),
    }),
    ...on("sidebar", { message: AppMessage.ToggledRail() }),
    ...on("help", { whileModal: true, message: help }),
    ...on("git-agent", {
      whileModal: true,
      message: AppMessage.OpenedCreator({ kind: "git", path: "" }),
    }),
    ...on("scratch-agent", {
      whileModal: true,
      message: AppMessage.OpenedCreator({ kind: "scratch", path: "" }),
    }),
    ...on("terminal", {
      whileModal: true,
      message: AppMessage.OpenedCreator({ kind: "terminal", path: "" }),
    }),
    ...on("pane-terminal", { message: AppMessage.PressedNewTerminal() }),
    ...on("turn-tabs", { message: AppMessage.PressedTurnPane() }),
    ...on("mode", { message: AppMessage.CycledMode() }),
    ...on("expand", { message: AppMessage.PressedExpand() }),
    ...on("agent-view", { message: AppMessage.PressedAgentView() }),
    ...on("inbox", {
      whileModal: true,
      message: model.inbox ? AppMessage.ClosedInbox() : AppMessage.OpenedInbox(),
    }),
    ...on("now", { whileModal: true, message: AppMessage.PressedNowKey() }),
    ...on("pane", { message: AppMessage.PressedTogglePane() }),
  ]
}

export const App = Html.component({
  name: "App",
  props: AppProps,
  model: AppModel,
  message: AppMessage,
  // The world is the server's and the route is the URL's: neither comes from history.
  restore: false,
}).make({
  init: ($) => {
    // An old link to an agent's Changes view: the agent, its Changes tab shown.
    const first = placeOf($.props.route)
    const fromChanges = first.kind === "agent" && first.tab === "changes"
    const plain = {
      ...initialModel($.props.route, $.props.now),
      openAsk: $.props.openAsk ?? null,
      // A reload onto a job's tab is that tab opened, too.
      ...(first.kind === "job" ? { jobTabs: { [first.name]: first.tab } } : {}),
    }
    const onChanges = fromChanges
      ? showTab(plain, first.id, "files", { filesView: "changes" })
      : null
    const initial = onChanges?.next ?? plain
    const start = $.set(initial)
      .run(LoadSeen.make({ marks: 0 }))
      .run(LoadAsks.make({ rev: initial.world.askRev }))
      .run(LoadBots.make())
      .run(LoadParked.make())
      .run(LoadProjects.make())
      .run(LoadUiState.make())
      .run(LoadModels.make())
      .run(LoadProviders.make())
      .run(LoadMachines.make())
      .run(LoadUsage.make())
      .run(LoadMeeting.make())
      .run(LoadAppearance.make())
      .run(LoadPlan.make())
      .run(LoadNeedsMe.make())
      .run(LoadJobRuns.make())
    const tag = $.props.route._tag
    if (fromChanges && onChanges) {
      return start.run(savePane(first.id, onChanges.kept)).run(replace(agentRoute(first.id)))
    }
    // A page opened on a done agent reads its kept session at once.
    if (first.kind === "parked") {
      return start.run(LoadTranscript.make({ address: parkedAddress(first.id), after: "" }))
    }
    const chatLink = chatLinkOf($.props.route) ?? oldLinkOf($.props.route)
    if (chatLink) return start.run(replace(chatLink))
    // A notification's ask: Now, without the `ask` a reload would open again.
    if ($.props.openAsk) return start.run(replace(nowRoute))
    return tag === "Home" || tag === "NotFound" ? start.run(replace(nowRoute)) : start
  },
  update: ($, message) => {
    // A menu's choice acts on the model with the menu already gone.
    const model = message._tag === "ChoseMenu" ? { ...$.model, menu: null } : $.model
    const world = model.world
    const now = model.now

    /** The model with a notice at the foot; `undo` names held actions its Undo takes back. */
    const notice = (
      next: AppModel,
      text: string,
      options: {
        undo?: ReadonlyArray<number>
        open?: string | null
        error?: boolean
        reopen?: string
        unlog?: string
        rehit?: { id: string; day: string; on: boolean }
        restoreTasks?: ReadonlyArray<{ id: string; change: TaskChange }>
        restoreTheme?: { theme: ThemeDef; light: string; dark: string }
      } = {},
    ): AppModel => ({
      ...next,
      notice: {
        text,
        n: next.made + 1,
        undo: options.undo ?? [],
        open: options.open ?? null,
        error: options.error ?? false,
        ...(options.reopen === undefined ? {} : { reopen: options.reopen }),
        ...(options.unlog === undefined ? {} : { unlog: options.unlog }),
        ...(options.rehit === undefined ? {} : { rehit: options.rehit }),
        ...(options.restoreTasks === undefined || options.restoreTasks.length === 0
          ? {}
          : { restoreTasks: options.restoreTasks }),
        ...(options.restoreTheme === undefined ? {} : { restoreTheme: options.restoreTheme }),
      },
      made: next.made + 1,
    })
    /**
     * One change to tasks, drawn at once and sent to throne, with each task's
     * way back for the notice's Undo. Tasks it would not change are left out.
     */
    const changeTasks = (base: AppModel, ids: ReadonlyArray<string>, change: TaskChange) => {
      const plan = base.plan
      if (plan === null) return $.set(base)
      const moving = ids.flatMap((id) => {
        const task = plan.tasks.find((one) => one.id === id)
        return task !== undefined && Object.keys(changeFor(task, change)).length > 0 ? [task] : []
      })
      if (moving.length === 0) return $.set(base)
      const next = moving.reduce((at, task) => withChange(at, task.id, change, now), plan)
      return $.set({
        ...base,
        plan: next,
        needsMe: needsMeAfter(
          base.needsMe,
          next,
          moving.map((one) => one.id),
        ),
      }).run(
        PatchTasks.make({
          ids: moving.map((one) => one.id),
          change,
          restore: moving.map((task) => ({ id: task.id, change: restoreOf(task, change) })),
          words: changedWords(moving, change),
        }),
      )
    }

    /** An answer whose pasted file is still on its way: held until it lands. */
    const stillSending = (next: AppModel): AppModel =>
      notice(next, "A pasted file is still uploading. Send again once it lands.")

    const withWorld = (change: Partial<World>): AppModel => ({
      ...model,
      world: { ...world, ...change },
    })
    /** The world's asks once throne learns of `ask`: held while open, kept for Done once settled. */
    const asksWith = (ask: Ask, now: number): Partial<World> => ({
      askRev: world.askRev + 1,
      asks: withAsk(world.asks, ask, now),
      closedAsks: withClosedAsk(world.closedAsks, ask),
    })
    /**
     * The model once `fresh` asks arrived: each brings its asker's Asks tab
     * forward, and is a toast unless its asker's page draws it already. The
     * header's count says the rest are waiting.
     */
    const arrive = (next: AppModel, fresh: ReadonlyArray<Ask>) => {
      let out: AppModel = next
      for (const ask of fresh) {
        const page = askPage(out, ask)
        // This device's only, and given back once none are open: throne keeps the tab
        // the person picked. Not while they type in a terminal beside the agent.
        if (page !== undefined && !typingBeside(out, page)) {
          const pane = out.panes[page]
          if (pane?.selected !== "asks")
            out = withPane(out, page, { selected: "asks", back: pane?.selected ?? null })
        }
        if (arrivalOf(out, ask) === "shown") continue
        out = {
          ...out,
          toasts: [...out.toasts, { ask: ask.id, n: out.made + 1 }],
          made: out.made + 1,
        }
      }
      return $.set(out)
    }

    /**
     * A terminal (its address) or a bot (bot:<name>) pinned to the sidebar, or
     * unpinned: on screen at once, kept by throne for every device.
     */
    const pin = (key: string, pinned: boolean) => {
      const rev = model.pinRev + 1
      const pins = pinned
        ? model.pins.includes(key)
          ? model.pins
          : [...model.pins, key]
        : model.pins.filter((one) => one !== key)
      return $.set({ ...model, menu: null, pins, pinRev: rev }).run(
        SavePin.make({ key, pinned, rev }),
      )
    }

    /** The pins in the person's new order, on screen at once and saved for every device. */
    const reorderPins = (next: AppModel, order: ReadonlyArray<string>) => {
      const rev = next.pinRev + 1
      return $.set({ ...next, pins: order, pinRev: rev }).run(
        SavePinOrder.make({ pins: order, rev }),
      )
    }

    const leaveIfOn = (ids: ReadonlyArray<string>) => {
      const place = placeOf(model.route)
      return place.kind === "agent" && ids.includes(place.id)
    }

    /** Marks a terminal's turn seen, as opening it does. */
    const look = (base: AppModel, address: string) => {
      const mark = unseen(base.world.terminals, seenOf(base), address)
      return mark
        ? $.set({ ...base, marking: { ...base.marking, [mark.terminal]: mark.turn } }).run(
            MarkSeen.make(mark),
          )
        : $.set(base)
    }

    /** Holds actions for their Undo: what they act on is hidden at once, and each is sent when its Undo runs out. */
    const hold = (base: AppModel, actions: ReadonlyArray<Held>, text: string) => {
      let made = base.made
      const held = { ...base.held }
      const ids: Array<number> = []
      for (const action of actions) {
        made += 1
        held[String(made)] = action
        ids.push(made)
      }
      const next = notice({ ...base, held, made, confirm: null, menu: null }, text, { undo: ids })
      const leaving = actions.map((action) => {
        const terminal = base.world.terminals.find((one) => one.address === action.terminal)
        return terminal ? idOf(terminal) : ""
      })
      const run = ids.reduce(
        (step, id) => step.run(Hold.make({ id, ms: holdMs })),
        leaveIfOn(leaving) ? $.set(next).run(go(nowRoute)) : $.set(next),
      )
      return run
    }

    // An agent's Chat or Terminal, shown at once and kept by throne for every reload and device.
    // A phone keeps no pick: it never shows an agent's terminal, so its Chat would
    // overwrite the desktop's Terminal.
    const saveView = (base: AppModel, id: string, view: "chat" | "terminal") => {
      const saved = $.set({
        ...base,
        agentView: { ...base.agentView, [id]: view },
        agentViewSaving: { ...base.agentViewSaving, [id]: true },
      }).run(SaveAgentView.make({ id, view }))
      return view === "chat"
        ? saved.run(FocusLanding.make({ key: id, pane: null, composer: true }))
        : saved
    }
    const keepView = (id: string, view: "chat" | "terminal") => {
      if (model.narrow || model.draftTransfers[id] === "pending") return $.set(model)
      if (model.chatSending[id]) return saveView(model, id, view)
      const terminal = agentById(world, id)
      const original = draftOf(model, `chat:${id}`)
      if (
        !terminal ||
        !terminal.live ||
        // A dialog owns the terminal, so /api/draft won't touch its prompt.
        terminal.status?.state === "blocked" ||
        terminal.address.includes("/") ||
        terminal.labels["throne.sdk"] ||
        !(terminal.program === "claude" || isOmpAgent(terminal)) ||
        viewOf(model, terminal) === view ||
        (view === "terminal" && (!original || model.draftTransfers[id] === "conflict"))
      )
        return saveView(model, id, view)
      const pending = {
        ...model,
        draftTransfers: { ...model.draftTransfers, [id]: "pending" as const },
      }
      // Keep the textarea mounted until its selection and text have been copied.
      const step = view === "chat" ? saveView(pending, id, view) : $.set(pending)
      return step.run(
        ExchangeDraft.make({
          id,
          terminal: terminal.address,
          original,
          action: view === "chat" ? "read" : "write",
        }),
      )
    }
    /** `midTurn`: the header's Archive, which interrupts a working agent's turn first. */
    const park = (ids: ReadonlyArray<string>, midTurn = false) => {
      const terminals = ids
        .map((id) => agentById(world, id))
        .filter(
          (terminal): terminal is Terminal =>
            terminal !== undefined && (midTurn ? archivable(terminal) : parkable(terminal)),
        )
      if (terminals.length === 0) return $.set(model)
      const text =
        terminals.length === 1
          ? `Archived ${titleOf(terminals[0]!)}. Resume it from Done.`
          : `Archived ${terminals.length} agents. Resume them from Done.`
      return hold(
        model,
        terminals.map((terminal) => ({
          kind: "park",
          terminal: terminal.address,
          title: titleOf(terminal),
        })),
        text,
      )
    }

    /** Closes an agent; `children` says what happens to its child terminals: closed with it, or kept on their own. */
    const close = (id: string, confirmed: boolean, children: "close" | "keep" = "close") => {
      const terminal = agentById(world, id)
      if (!terminal) return $.set({ ...model, confirm: null })
      const kids = childrenOf(world, terminal.address)
      // Closing always asks first, whatever the agent has beside it.
      if (!confirmed) return $.set({ ...model, confirm: id, menu: null })
      const closing = children === "close" ? [terminal, ...kids] : [terminal]
      const also =
        kids.length === 0 || children === "keep"
          ? ""
          : ` and its ${kids.length === 1 ? "terminal" : `${kids.length} terminals`}`
      return hold(
        model,
        closing.map((one) => ({ kind: "close", terminal: one.address, title: titleOf(one) })),
        `Closed ${titleOf(terminal)}${also}.`,
      )
    }

    /** An answer sent to a blocked terminal: its card goes at once and comes back if the server refuses. */
    const answer = (
      id: string,
      command: (
        terminal: Terminal,
        expect: string,
      ) =>
        | ReturnType<typeof AnswerQuestion.make>
        | ReturnType<typeof AnswerPermission.make>
        | ReturnType<typeof PressDialogKey.make>
        | ReturnType<typeof TrustFolder.make>,
      said: (title: string) => string,
    ) => {
      const terminal = agentById(world, id)
      if (!terminal || terminal.status?.state !== "blocked") return $.set(model)
      const next = notice(
        { ...model, answered: { ...model.answered, [terminal.address]: statusKey(terminal) } },
        said(titleOf(terminal)),
      )
      return $.set(next).run(command(terminal, terminal.status.msg ?? ""))
    }

    const answerAsk = (askId: string, choice: string | null, other: string | null) => {
      const ask = world.asks.find((one) => one.id === askId)
      if (!ask) return $.set(model)
      const label =
        choice === null
          ? (other ?? "")
          : (ask.options.find((one) => one.id === choice)?.label ?? choice)
      return $.set(
        notice(
          {
            ...model,
            answeredAsks: { ...model.answeredAsks, [askId]: true },
            drafts: { ...model.drafts, [`ask:${askId}`]: "" },
            draftFiles: { ...model.draftFiles, [`ask:${askId}`]: [] },
          },
          `Answered ${askerOf(ask)}: ${label}`,
        ),
      ).run(AnswerAsk.make({ id: askId, choice, other }))
    }

    /**
     * Dismisses an ask without answering: its card goes at once, and the
     * notice's Undo (or ⌘Z) brings it back until chat tells the bot.
     */
    const dropAsk = (askId: string) => {
      const ask = world.asks.find((one) => one.id === askId)
      if (!ask || ask.state !== "open") return $.set(model)
      // A dialog's questions go together: throne dismisses the rest with this one.
      const gone = Object.fromEntries(groupMembers(world.asks, ask).map((one) => [one.id, true]))
      return $.set(
        notice(
          { ...model, answeredAsks: { ...model.answeredAsks, ...gone } },
          `Dismissed ${askerOf(ask)}'s question.`,
          // A relayed approval has nothing to undo: chat tells nobody of it.
          ask.category === "permission" ? {} : { reopen: askId },
        ),
      ).run(DropAskNow.make({ id: askId }))
    }

    /** The ids of every ask of the dialog `ask` is part of, whatever their state; just its own alone. */
    const dialogIds = (ask: Ask): ReadonlySet<string> => {
      const group = askGroupId(ask)
      return new Set(
        group === undefined
          ? [ask.id]
          : [...world.asks, ...world.closedAsks]
              .filter((one) => askGroupId(one) === group)
              .map((one) => one.id),
      )
    }

    /**
     * Submit on a dialog of several questions: every question's answer, its
     * words where the person typed some, else the choice they picked. Nothing
     * goes until each has one, and then all go at once.
     */
    const answerGroup = (leadId: string) => {
      const lead = world.asks.find((one) => one.id === leadId)
      if (!lead) return $.set(model)
      const members = groupMembers(world.asks, lead)
      // Not before every question has arrived: throne would refuse a part of the dialog.
      if (groupArrived([...world.asks, ...world.closedAsks], lead) < (lead.group?.size ?? 1))
        return $.set(model)
      const answers: Array<{ ask: string; choice: string | null; other: string | null }> = []
      for (const one of members) {
        const key = `ask:${one.id}`
        const draft = resolveFiles(draftOf(model, key).trim(), draftFilesOf(model, key))
        if (draft.waiting) return $.set(stillSending(model))
        const pick = model.picks[key]?.[0]
        if (draft.text !== "") answers.push({ ask: one.id, choice: null, other: draft.text })
        else if (pick !== undefined && one.options.some((option) => option.id === pick))
          answers.push({ ask: one.id, choice: pick, other: null })
        else return $.set(model)
      }
      // The answers stay held until throne has them: a refused Submit loses nothing.
      return $.set(
        notice(
          {
            ...model,
            answeredAsks: {
              ...model.answeredAsks,
              ...Object.fromEntries(members.map((one) => [one.id, true])),
            },
          },
          `Answered ${askerOf(lead)}'s ${members.length} questions.`,
        ),
      ).run(AnswerAsks.make({ answers }))
    }

    /** Brings back a dropped ask; chat refuses once the bot has been told. */
    const reopenAsk = (base: AppModel, askId: string) =>
      $.set({ ...base, notice: null, lastDrop: null }).run(ReopenAskNow.make({ id: askId }))

    /** Opens the creator, or, open already, switches its kind as ⌘O and ⌘⇧O do. */
    const openCreator = (
      base: AppModel,
      kind: "git" | "scratch" | "terminal" | "last",
      path: string,
    ) => {
      const chosen = kind === "last" ? (base.lastKind ?? "git") : kind
      if (base.creator.open && path === "") {
        if (base.creator.busy || (kind === "last" && base.creator.kind !== "terminal"))
          return $.set(base)
        return $.set({
          ...base,
          creator: { ...base.creator, kind: chosen, last: kind === "last", problem: null },
        })
      }
      return $.set({
        ...base,
        palette: false,
        help: false,
        inbox: false,
        menu: null,
        creator: {
          open: true,
          kind: path !== "" && kind !== "terminal" ? "git" : chosen,
          preset: path,
          n: base.creator.n + 1,
          opened: now,
          problem: null,
          busy: false,
          last: kind === "last" && path === "",
          picks: null,
          stay: false,
          made: 0,
        },
      })
        .run(LoadProjects.make())
        .run(LoadMachines.make())
    }

    /**
     * A shell under the page's agent, in its folder: the server starts it as
     * the agent's child, and it is shown as a tab once throne names it (Started).
     */
    const newTerminal = (page: string) => {
      const parent = hostOf(world, page)
      if (!parent || (parentOf(parent) !== undefined && !workingFor(parent)))
        return $.set({ ...model, menu: null })
      return $.set({ ...model, menu: null }).run(
        StartTerminal.make({
          cwd: parent.cwd ?? "",
          command: "",
          title: "shell",
          machine: parent.address.includes("/")
            ? parent.address.slice(0, parent.address.lastIndexOf("/"))
            : null,
          parent: parent.address,
        }),
      )
    }

    /** A child terminal closed from its tab (its ×, or its right click), held for its Undo. */
    const closeChild = (address: string) => {
      const child = world.terminals.find((t) => t.address === address)
      if (!child) return $.set({ ...model, menu: null })
      const parent = world.terminals.find((t) => t.address === parentOf(child))
      if (!parent) {
        return hold(
          model,
          [{ kind: "close", terminal: child.address, title: titleOf(child) }],
          `Closed ${titleOf(child)}.`,
        )
      }
      const page = pageOf(parent)
      const { next, kept } = closeTab(model, page, terminalTab(child.address))
      return hold(
        next,
        [{ kind: "close", terminal: child.address, title: titleOf(child) }],
        `Closed ${titleOf(child)}.`,
      ).run(savePane(page, kept))
    }

    /** A view's tab or a terminal's opened on a page, shown, and kept. */
    const openTab = (page: string, tab: string, extra: PaneChange = {}) => {
      const { next, kept } = showTab(model, page, tab, extra)
      return $.set({ ...next, menu: null }).run(savePane(page, kept))
    }

    /**
     * The page's side area put away, its tabs kept and its terminals running,
     * or shown again. A phone switches to the agent or back, and keeps nothing.
     */
    const togglePane = (page: string) => {
      const base = { ...model, menu: null }
      if (model.narrow)
        return $.set(withPane(base, page, { phone: paneShown(model, page) ? "agent" : "side" }))
      const hidden = paneShown(model, page)
      return $.set(withPane(base, page, { hidden, expanded: undefined })).run(
        savePane(page, { hidden }),
      )
    }

    /** The page's side area put beside the agent or below it. */
    const turn = (page: string, orientation: "beside" | "below") =>
      $.set(withPane({ ...model, menu: null, drag: null }, page, { orientation })).run(
        savePane(page, { orientation }),
      )

    // The system scheme and theme folder can both report before LoadAppearance.
    // Don't compile a shader for a temporary theme while preferences are in flight.
    const refreshTheme = (next: AppModel) => {
      if (next.appearanceStored === "unknown" && !next.fx.key) return $.set(next)
      const draw = retexture(next)
      return draw ? $.set(next).run(draw) : $.set(next)
    }

    /** The appearance changed: redraw the texture, and keep it where the server can. */
    const restyle = (next: AppModel) => {
      const draw = retexture(next)
      const drawn = draw ? $.set(next).run(draw) : $.set(next)
      return next.appearanceStored === "present"
        ? drawn.run(SaveAppearance.make({ appearance: next.appearance, themes: next.customThemes }))
        : drawn
    }

    const preferred = (screen: string) =>
      screen === "terminal" ? "ansi" : screen === "claude" ? "claude" : "ui"

    /**
     * One of the person's own themes changed (and anything else with it), kept
     * as restyle keeps it. The theme in the editor gets a History step (a run
     * of one control's changes is one step) and its file an expected echo.
     */
    const editTheme = (
      id: string,
      change: (theme: ThemeDef) => ThemeDef,
      also: Partial<AppModel> = {},
    ) => {
      const before = model.customThemes.find((theme) => theme.id === id)
      const after = before ? change(before) : undefined
      const base: AppModel = {
        ...model,
        ...also,
        customThemes: model.customThemes.map((theme) => (theme.id === id && after ? after : theme)),
      }
      if (!after) return restyle(base)
      const label = editLabel(message)
      const now = Date.now()
      const last = model.themeHistory.at(-1)
      const history =
        model.editingTheme !== id
          ? model.themeHistory
          : last && last.who === "you" && last.label === label && now - last.at < 2000
            ? [...model.themeHistory.slice(0, -1), { ...last, at: now, theme: after }]
            : [...model.themeHistory, { who: "you" as const, label, at: now, theme: after }].slice(
                -60,
              )
      return restyle({
        ...base,
        themeHistory: history,
        themeEchoes: [...model.themeEchoes, themeKey(after)].slice(-40),
      })
    }

    // A start or restart reads starting at once, as the server reports it
    // (bots.ts), so the bot's card leaves the Inbox when it is pressed.
    const bot = (name: string, action: "start" | "stop" | "restart") =>
      $.set(
        action === "stop"
          ? model
          : withWorld({
              bots: world.bots.map((one) =>
                one.name === name && one.health && one.health.state !== "ok"
                  ? { ...one, health: { ...one.health, state: "starting", reason: null } }
                  : one,
              ),
            }),
      ).run(BotAction.make({ name, action }))

    /** Takes a bot's outage out of the Inbox now; throne's next list agrees. */
    const dismissBot = (name: string) =>
      $.set(
        notice(
          withWorld({
            bots: world.bots.map((one) =>
              one.name === name && one.health
                ? { ...one, health: { ...one.health, dismissed: true } }
                : one,
            ),
          }),
          `Dismissed ${name}'s outage. A new one will show again.`,
        ),
      ).run(DismissBotAlert.make({ name }))

    /** Forks a running bot's session into a new agent nested under the bot. */
    const forkBot = (from: AppModel, name: string) => {
      const terminal = terminalOfBot(world.terminals, name)
      return terminal && forkable(terminal)
        ? $.set(from).run(ForkAgent.make({ address: terminal.address, title: name }))
        : $.set(from)
    }

    /** The delete dialog, for a bot that is there; one already deleting keeps its dialog. */
    const askDelete = (name: string) =>
      model.deletingBot?.busy === true || !world.bots.some((one) => one.name === name)
        ? $.set(model)
        : $.set({ ...model, deletingBot: { name, busy: false, error: null } })

    const answerChoice = (id: string, choice: number) => {
      const terminal = agentById(world, id)
      const option = terminal ? questionOf(terminal)?.options[choice - 1] : undefined
      return answer(
        id,
        (t, expect) => AnswerQuestion.make({ terminal: t.address, choice, expect }),
        (title) => `Answered ${title}: ${option ?? choice}`,
      )
    }

    const pickOption = (id: string, q: number, option: string) => {
      const terminal = agentById(world, id)
      const question = terminal ? questionsOf(terminal)[q] : undefined
      if (!question) return $.set(model)
      const key = `${id}:${q}`
      const held = model.picks[key] ?? []
      const picked = question.multi
        ? held.includes(option)
          ? held.filter((one) => one !== option)
          : question.options.filter((one) => one === option || held.includes(one))
        : held.includes(option)
          ? []
          : [option]
      return $.set({ ...model, picks: { ...model.picks, [key]: picked } })
    }

    const permit = (id: string, allow: boolean) =>
      answer(
        id,
        (t, expect) => AnswerPermission.make({ terminal: t.address, allow, expect }),
        (title) => (allow ? `Allowed ${title} once.` : `Denied ${title}.`),
      )

    const trust = (id: string) =>
      answer(
        id,
        (t) => TrustFolder.make({ terminal: t.address }),
        (title) => `Trusted the folder of ${title}.`,
      )

    switch (message._tag) {
      case "ChangedRoute": {
        const route = message.route
        // Leaving the page stops waiting for a shortcut's keys.
        const left = { ...model, recordingShortcut: null }
        if (route._tag === "Home" || route._tag === "NotFound") {
          return $.set({ ...left, route }).run(replace(nowRoute))
        }
        const chatLink = chatLinkOf(route) ?? oldLinkOf(route)
        if (chatLink) return $.set({ ...left, route }).run(replace(chatLink))
        // A bot with no tab opens on the view last picked for it, once throne's kept state is read.
        if (route._tag === "Bot" && model.uiStateRead) {
          return $.set({ ...left, route }).run(
            replace(botRoute(route.params.name, botViewOf(model, route.params.name))),
          )
        }
        const place = placeOf(route)
        const moved: AppModel = {
          ...left,
          route,
          beforeSettings:
            place.kind !== "settings"
              ? null
              : placeOf(model.route).kind === "settings"
                ? model.beforeSettings
                : model.route,
          beforeLibrary: !isLibrary(place)
            ? null
            : isLibrary(placeOf(model.route))
              ? model.beforeLibrary
              : model.route,
          jobTabs:
            place.kind === "job" ? { ...model.jobTabs, [place.name]: place.tab } : model.jobTabs,
          menu: null,
          palette: false,
          help: false,
          inbox: false,
          sheet: null,
          taskPicks:
            AppRoute.print(route) === AppRoute.print(model.route)
              ? model.taskPicks
              : { ids: [], anchor: null },
        }
        // An old link to an agent's Changes view: its Files, on what changed.
        if (place.kind === "agent" && place.tab === "changes") {
          const { next, kept } = showTab(model, place.id, "files", { filesView: "changes" })
          return $.set(next)
            .run(savePane(place.id, kept))
            .run(replace(agentRoute(place.id)))
        }
        if (place.kind === "agent") {
          const terminal = agentById(world, place.id)
          if (terminal) {
            const opened = look(moved, terminal.address).run(
              LoadChanges.make({ address: terminal.address }),
            )
            const transcript = world.transcripts[terminal.address]
            return hasClaudeSession(terminal) && transcript?.state !== "absent"
              ? opened.run(
                  LoadTranscript.make({
                    address: terminal.address,
                    after: transcript?.cursor ?? "",
                  }),
                )
              : opened
          }
        }
        const archived = archivedOnScreen(moved)
        if (archived) return $.set(moved).run(replace(parkedRoute(archived.id)))
        // A done agent has no terminal: its kept session is read by its id.
        if (place.kind === "parked") {
          const address = parkedAddress(place.id)
          const transcript = world.transcripts[address]
          return transcript?.state === "absent"
            ? $.set(moved)
            : $.set(moved).run(LoadTranscript.make({ address, after: transcript?.cursor ?? "" }))
        }
        // A bot's session is read as it is opened, not at the next tick.
        const session = botSessionOnScreen(moved)
        const held = session && world.transcripts[session.address]
        const read = (next: ReturnType<typeof $.set>) =>
          session && held?.state !== "absent"
            ? next.run(LoadTranscript.make({ address: session.address, after: held?.cursor ?? "" }))
            : next
        // A bot's Chat or Terminal, once picked, is kept by throne for every visit, reload and device.
        if (
          route._tag === "BotTab" &&
          (route.params.tab === "chat" || route.params.tab === "terminal") &&
          !model.narrow
        ) {
          const id = botViewKey(route.params.name)
          const view = route.params.tab === "terminal" ? "terminal" : "chat"
          if ((model.agentView[id] ?? "chat") !== view) {
            return read(
              $.set({
                ...moved,
                agentView: { ...moved.agentView, [id]: view },
                agentViewSaving: { ...moved.agentViewSaving, [id]: true },
              }).run(SaveAgentView.make({ id, view })),
            )
          }
        }
        return read($.set(moved))
      }
      case "ClickedGo":
        return $.run(go(message.route))
      case "Ticked":
        return $.set({ ...model, now: message.now })
      case "ChangedNarrow":
        return $.set({ ...model, narrow: message.narrow })
      case "ChangedWide":
        return $.set(
          message.at === "1440"
            ? { ...model, atLeast1440: message.on }
            : message.at === "1248"
              ? { ...model, atLeast1248: message.on }
              : { ...model, atLeast1024: message.on },
        )
      case "ChangedVisibility": {
        if (!message.visible || model.visible) return $.set({ ...model, visible: message.visible })
        const rev = world.askRev + 1
        const seen = $.set({ ...withWorld({ askRev: rev }), visible: true })
          .run(LoadSeen.make({ marks: model.marks, pinRev: model.pinRev }))
          .run(LoadBots.make())
          .run(LoadParked.make())
        // Nothing was read while hidden, so the footer's figures would call themselves old.
        const back = world.usageAvailable === "absent" ? seen : seen.run(LoadUsage.make())
        return world.chat === "absent" ? back : back.run(LoadAsks.make({ rev }))
      }
      case "ToggledRail": {
        // An open menu or tip goes with the sidebar it was on.
        const step = $.set({ ...model, railOpen: !model.railOpen, tip: null })
        return model.narrow
          ? step
          : step.viewTransition([model.railOpen ? "rail-close" : "rail-open"])
      }
      case "OpenedPalette":
        return $.set({ ...model, palette: true, menu: null })
      case "DismissedPalette":
        return $.set({ ...model, palette: false })
      case "ChosePalette": {
        const closed = { ...model, palette: false }
        const [kind, rest = ""] = message.id.split(/:(.*)/s)
        // Landing on an agent or a bot, the keys go to its chat or terminal
        // (not on a phone, where that would raise the keyboard over the page).
        const land = (route: AppRoute) => {
          const landed = $.set(closed).run(go(route))
          const place = placeOf(route)
          const key =
            place.kind === "agent" ? place.id : place.kind === "bot" ? `bot:${place.name}` : null
          return key === null || model.narrow
            ? landed
            : landed.run(FocusLanding.make({ key, pane: null }))
        }
        switch (kind) {
          case "agent":
            return land(agentRoute(rest))
          case "bot":
            return land(botRoute(rest))
          case "parked":
            return $.set(closed).run(go(parkedRoute(Number(rest))))
          case "done-ask": {
            const ask = doneItems(world).find((one) => one.kind === "ask" && one.ask.id === rest)
            return ask?.kind === "ask"
              ? $.set(closed).run(go(doneAskRoute(ask.ask)))
              : $.set(closed)
          }
          case "settings":
            return $.set(closed).run(
              go(settingsRoute(...(rest.split("/") as [SettingsSection, string?]))),
            )
          case "ask": {
            const ask = world.asks.find((one) => one.id === rest)
            return ask ? land(askRoute(ask)) : $.set(closed)
          }
          case "new":
            return openCreator(closed, "git", rest)
          case "term":
            return openCreator(closed, "terminal", rest)
          case "log":
            return $.set(closed).run(go(rest === "webhooks" ? jobsRoute("webhooks") : logRoute))
          case "plan":
            return $.set(closed).run(
              go(
                rest === "review"
                  ? reviewRoute()
                  : planRoute(
                      rest === "areas" ||
                        rest === "upcoming" ||
                        rest === "blocked" ||
                        rest === "tasks"
                        ? rest
                        : undefined,
                    ),
              ),
            )
          case "area":
            return $.set(closed).run(go(areaRoute(rest)))
          case "project":
            return $.set(closed).run(go(projectRoute(rest)))
          case "task":
            return $.set({ ...closed, sheet: rest })
          case "newtask":
            return $.set({ ...closed, capture: { open: true, text: rest, n: model.capture.n + 1 } })
          case "park-quiet":
            return park(quiet(shownWorld(model), seenOf(model)).map(idOf))
          case "park-done":
            return park(finished(shownWorld(model), seenOf(model)).map(idOf))
          default:
            return $.set(closed).run(go(nowRoute))
        }
      }
      case "PressedNext": {
        const all = waiting(shownWorld(model))
        if (all.length === 0) return $.run(go(nowRoute))
        const place = placeOf(model.route)
        // The last one this page answers, so the next is somewhere else: a bot's asks share its page.
        const at = all.findLastIndex((one) =>
          one.kind === "agent"
            ? place.kind === "agent" && place.id === idOf(one.terminal)
            : one.kind === "bot"
              ? place.kind === "bot" && place.name === one.bot.name
              : one.ask.agent === undefined && place.kind === "bot" && place.name === one.ask.bot,
        )
        const next = all[(at + 1) % all.length]!
        return $.run(go(waitingRoute(next)))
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
        if (kind === "task") {
          const target = readTaskTarget(id)
          const choice = taskMenuChoice(message.id)
          const tasks = (model.plan?.tasks ?? []).filter((one) => target.ids.includes(one.id))
          const first = tasks[0]
          if (choice === null || first === undefined) return $.set(model)
          const was = $.model.menu ?? { x: 0, y: 0 }
          switch (choice.kind) {
            case "page":
              return $.set(openTaskMenu(model, choice.page, target.ids, target.picked, was))
            case "change": {
              const closes = choice.change.status === "done" || choice.change.status === "cancelled"
              return changeTasks(
                closes ? { ...model, taskPicks: unpicked(model, target.ids) } : model,
                target.ids,
                choice.change,
              )
            }
            case "message": {
              const carrier = choice.to === "carrier" ? taskCarrier(model, first) : null
              if (choice.to === "carrier" && carrier === null) return $.set(model)
              return $.set({
                ...model,
                taskDialog: {
                  kind: "message",
                  task: first.id,
                  to: carrier === null ? "duet" : "terminal",
                  address: carrier?.address ?? "",
                  label: carrier?.label ?? "Duet",
                  text: messageAbout(first, taskLink(first.id)),
                  sending: false,
                  problem: null,
                },
              })
            }
            case "open":
              return $.set({ ...model, sheet: first.id, palette: false })
            case "copy":
              return $.set(model).run(
                CopyText.make({
                  text: taskLink(first.id),
                  done: "Copied the task's link.",
                  fallback: "The clipboard is not available here.",
                }),
              )
            case "select":
              return $.set({
                ...model,
                taskPicks: {
                  ids: model.taskPicks.ids.includes(first.id)
                    ? model.taskPicks.ids
                    : [...model.taskPicks.ids, first.id],
                  anchor: first.id,
                },
              })
            case "clear":
              return $.set({ ...model, taskPicks: { ids: [], anchor: null } })
            case "pick-due":
              return $.set({
                ...model,
                taskDialog: {
                  kind: "due",
                  ids: target.ids,
                  day: first.due ?? model.plan?.today ?? "",
                },
              })
          }
        }
        if (kind === "rhythm") {
          const target = readRhythmTarget(id)
          const plan = model.plan
          const rhythm = plan?.rhythms?.find((one) => one.id === target.id)
          const choice = rhythmMenuChoice(message.id)
          if (plan === null || rhythm === undefined || choice === null) return $.set(model)
          const was = $.model.menu ?? { x: 0, y: 0 }
          switch (choice.kind) {
            case "page":
              return $.set(openRhythmMenu(model, choice.page, rhythm.id, was))
            case "hit": {
              if (choice.day === null) {
                const on = choice.on ?? !rhythm.doneToday
                return $.set(hitLogged(model, rhythm.id, on)).run(
                  LogHit.make({ id: rhythm.id, undo: !on }),
                )
              }
              const past = pastDaysOf(rhythm, plan.today, rhythmBegan(plan, rhythm)).find(
                (one) => one.day === choice.day,
              )
              if (past === undefined) return $.set(model)
              return $.set(hitLogged(model, rhythm.id, !past.kept, past.day)).run(
                LogHit.make({ id: rhythm.id, undo: past.kept, day: past.day }),
              )
            }
            case "message": {
              const carrier =
                choice.to === "carrier"
                  ? taskCarrier(model, { agent: null, carriedBy: rhythm.carriedBy })
                  : null
              if (choice.to === "carrier" && carrier === null) return $.set(model)
              return $.set({
                ...model,
                taskDialog: {
                  kind: "message",
                  task: "",
                  about: rhythm.name,
                  to: carrier === null ? "duet" : "terminal",
                  address: carrier?.address ?? "",
                  label: carrier?.label ?? "Duet",
                  text: messageAboutRhythm(rhythm, rhythmLink(rhythm)),
                  sending: false,
                  problem: null,
                },
              })
            }
            case "change":
              return $.set(model).run(ChangeRhythm.make({ id: rhythm.id, change: choice.change }))
            case "copy":
              return $.set(model).run(
                CopyText.make({
                  text: rhythmLink(rhythm),
                  done: "Copied the rhythm's link.",
                  fallback: "The clipboard is not available here.",
                }),
              )
            case "edit": {
              const edit = { ...model, rhythmEdit: { id: rhythm.id, n: model.menus } }
              // Where its rows draw the form: its area's page, or Plan, whose head shows every rhythm.
              const place = placeOf(model.route)
              const inPlace =
                (place.kind === "area" && place.id === rhythm.areaId) || place.kind === "plan"
              return inPlace ? $.set(edit) : $.set(edit).run(go(rhythmRoute(rhythm)))
            }
          }
        }
        if (kind === "new") {
          const closed = { ...model, menu: null }
          if (message.id === "doc") return $.set(closed).run(MakeDoc.make())
          if (message.id === "job") return $.set(closed).run(go(jobNewRoute()))
          if (message.id === "task")
            return $.set({
              ...closed,
              capture: { open: true, text: "", n: model.capture.n + 1 },
            })
          return openCreator(closed, message.id === "terminal" ? "terminal" : "last", "")
        }
        if (kind === "group") {
          if (message.id !== "close-all") return $.set(model)
          const group = groupOf(id)
          const closing = group.ids.flatMap((one) => {
            const terminal = agentById(world, one)
            return terminal ? [terminal] : []
          })
          if (closing.length === 0) return $.set({ ...model, menu: null })
          return hold(
            { ...model, menu: null },
            closing.map((one) => ({ kind: "close", terminal: one.address, title: titleOf(one) })),
            closing.length === 1
              ? `Closed ${titleOf(closing[0]!)}.`
              : `Closed ${closing.length} terminals in ${group.name}.`,
          )
        }
        if (kind === "theme")
          return $.set({ ...model, menu: null }).run(
            ThemeMenuChoice.make({ id, choice: message.id }),
          )
        if (kind === "agent") {
          switch (message.id) {
            case "open":
              return $.set(model).run(go(agentRoute(id)))
            case "park":
              return park([id], raw === "agentf")
            case "rename": {
              const terminal = agentById(world, id)
              return terminal
                ? $.set({ ...model, renaming: { id, draft: renameDraft(terminal) } })
                : $.set(model)
            }
            case "fork": {
              const terminal = agentById(world, id)
              return terminal
                ? $.set({ ...model, menu: null }).run(
                    ForkAgent.make({ address: terminal.address, title: titleOf(terminal) }),
                  )
                : $.set(model)
            }
            case "restart": {
              const terminal = agentById(world, id)
              // The one on screen goes on there; a row's stays where the person is.
              const place = placeOf(model.route)
              const open = place.kind === "agent" && terminal === agentById(world, place.id)
              return terminal
                ? $.set({ ...model, menu: null }).run(
                    RestartAgent.make({
                      address: terminal.address,
                      title: titleOf(terminal),
                      open,
                    }),
                  )
                : $.set(model)
            }
            case "pin":
            case "unpin": {
              const terminal = agentById(world, id)
              return terminal ? pin(terminal.address, message.id === "pin") : $.set(model)
            }
            // A link item: its anchor opened the page; the menu only closes.
            case "remote":
              return $.set(model)
            case "view:chat":
            case "view:terminal": {
              const terminal = agentById(world, id)
              const key = terminal ? idOf(terminal) : id
              return keepView(key, message.id === "view:chat" ? "chat" : "terminal").run(
                go(agentRoute(id)),
              )
            }
            default:
              return close(id, false)
          }
        }
        if (kind === "park") return message.id === "close" ? close(id, false) : $.set(model)
        if (kind === "pane-tab") {
          const child = world.terminals.find((one) => one.address === id)
          if (message.id === "close") return closeChild(id)
          if (message.id === "rename" && child)
            return $.set({
              ...model,
              menu: null,
              renaming: { id: `child:${id}`, draft: renameDraft(child) },
            })
          return $.set({ ...model, menu: null })
        }
        if (kind === "parked") {
          const parked = world.parked.find((one) => String(one.id) === id)
          if (!parked) return $.set(model)
          if (message.id === "open") return $.set(model).run(go(parkedRoute(parked.id)))
          if (message.id === "rename") {
            return $.set({
              ...model,
              renaming: { id: parkedAddress(parked.id), draft: parked.title },
            })
          }
          return message.id === "resume"
            ? $.set(model).run(
                ResumeParked.make({ id: parked.id, title: parked.title, message: "" }),
              )
            : $.set(withWorld({ parked: world.parked.filter((one) => one.id !== parked.id) })).run(
                ForgetParked.make({ id: parked.id, title: parked.title }),
              )
        }
        if (message.id.startsWith("nav:")) {
          return $.set(model).run(go(botRoute(id, message.id.slice(4) as BotTab)))
        }
        // A link item: its anchor opened the page; the menu only closes.
        if (message.id === "remote") return $.set(model)
        switch (message.id) {
          case "open":
            return $.set(model).run(go(botRoute(id)))
          case "pin":
          case "unpin":
            return pin(botPin(id), message.id === "pin")
          case "start":
            return bot(id, "start")
          case "restart":
            return bot(id, "restart")
          case "fork":
            return forkBot(model, id)
          case "delete":
            return askDelete(id)
          default:
            return bot(id, "stop")
        }
      }
      case "ConfirmedClose":
        return close(message.id, true)
      case "ConfirmedCloseOnly":
        return close(message.id, true, "keep")
      case "CancelledConfirm":
        return $.set({ ...model, confirm: null })
      case "StartedRename": {
        const terminal = agentById(world, message.id)
        return terminal
          ? $.set({
              ...model,
              renaming: { id: message.id, draft: renameDraft(terminal), inline: true },
            })
          : model
      }
      case "TypedRename":
        return model.renaming
          ? $.set({ ...model, renaming: { ...model.renaming, draft: message.text } })
          : model
      case "RenamedParked":
        return $.run(LoadParked.make())
      case "CancelledRename":
        return $.set({ ...model, renaming: null })
      case "NamedWithAi": {
        const renaming = model.renaming
        if (!renaming) return model
        const closed = $.set({ ...model, renaming: null })
        if (renaming.id.startsWith("parked:"))
          return closed.run(NameParked.make({ id: Number(renaming.id.slice("parked:".length)) }))
        const terminal = renameTarget(world, renaming.id)
        return terminal ? closed.run(NameTerminal.make({ terminal: terminal.address })) : closed
      }
      case "SubmittedRename": {
        const renaming = model.renaming
        if (renaming?.id.startsWith("parked:")) {
          const title = renaming.draft.trim()
          if (title === "") return $.set({ ...model, renaming: null })
          return $.set({ ...model, renaming: null }).run(
            RenameParked.make({ id: Number(renaming.id.slice("parked:".length)), title }),
          )
        }
        const terminal = renaming ? renameTarget(world, renaming.id) : undefined
        if (!renaming || !terminal) return $.set({ ...model, renaming: null })
        return $.set({ ...model, renaming: null }).run(
          RenameTerminal.make({ terminal: terminal.address, title: renaming.draft.trim() }),
        )
      }
      case "TickedNotice":
        return model.notice?.n === message.n ? $.set({ ...model, notice: null }) : model
      case "TickedToast":
      case "ClosedToast":
        return $.set({ ...model, toasts: model.toasts.filter((one) => one.n !== message.n) })
      // A toast's Open: the Inbox's carousel at that ask.
      case "OpenedToast": {
        const toasts = model.toasts.filter((one) => one.n !== message.n)
        const at = waiting(shownWorld(model)).findIndex(
          (one) => one.kind === "ask" && one.ask.id === message.ask,
        )
        return $.set({
          ...model,
          toasts,
          inbox: true,
          focusCard: Math.max(0, at),
          help: false,
          palette: false,
          menu: null,
        })
      }
      case "ClickedUndo": {
        const reopen = model.notice?.reopen
        if (reopen !== undefined) return reopenAsk(model, reopen)
        // Tasks changed from a row, a menu or the bar: each put back as it was.
        const restoreTasks = model.notice?.restoreTasks
        if (restoreTasks !== undefined) {
          const plan = restoreTasks.reduce<PlanSnapshot | null>(
            (at, one) => (at === null ? null : withChange(at, one.id, one.change, now)),
            model.plan,
          )
          return restoreTasks.reduce(
            (next, one) => next.run(PatchTask.make({ id: one.id, change: one.change })),
            $.set({
              ...model,
              plan,
              needsMe:
                plan === null
                  ? model.needsMe
                  : needsMeAfter(
                      model.needsMe,
                      plan,
                      restoreTasks.map((one) => one.id),
                    ),
              notice: null,
            }),
          )
        }
        // A rhythm's hit today, taken back: drawn at once, then told to throne.
        const unlog = model.notice?.unlog
        if (unlog !== undefined)
          return $.set({ ...hitLogged(model, unlog, false), notice: null }).run(
            LogHit.make({ id: unlog, undo: true }),
          )
        // A past day marked from a strip or a menu: marked back the other way.
        const rehit = model.notice?.rehit
        if (rehit !== undefined)
          return $.set({
            ...hitLogged(model, rehit.id, rehit.on, rehit.day),
            notice: null,
          }).run(LogHit.make({ id: rehit.id, undo: !rehit.on, day: rehit.day }))
        // A deleted theme: written back as the appearance saves, with the schemes it was used for.
        const restore = model.notice?.restoreTheme
        if (restore !== undefined) {
          if (model.customThemes.some((one) => one.id === restore.theme.id))
            return $.set({ ...model, notice: null })
          return restyle(
            notice(
              {
                ...model,
                customThemes: [...model.customThemes, restore.theme],
                appearance: { ...model.appearance, light: restore.light, dark: restore.dark },
              },
              `${restore.theme.name} is back.`,
            ),
          )
        }
        const undo = model.notice?.undo ?? []
        if (undo.length === 0) return model
        const held = Object.fromEntries(
          Object.entries(model.held).filter(([id]) => !undo.includes(Number(id))),
        )
        return $.set({ ...model, held, notice: null })
      }
      case "LoadedJobRuns":
        return $.set({ ...model, jobRuns: { live: message.live, failed: message.failed } })
      case "TickedJobRuns":
        return $.set(model).run(LoadJobRuns.make())
      case "LoadedPlan":
        return $.set({ ...model, plan: message.plan, planState: "present" })
      case "FailedPlan":
        // A throne with no Plan says so once; any other failure keeps what was read.
        return message.status === 404
          ? $.set({ ...model, planState: model.plan === null ? "absent" : model.planState })
          : model
      case "LoadedNeedsMe":
        return $.set({ ...model, needsMe: message.needsMe })
      case "ChangedPlanRevision":
        return model.planState === "absent" || model.plan?.revision === message.revision
          ? model
          : $.set(model).run(LoadPlan.make()).run(LoadNeedsMe.make())
      case "OpenedTask":
        return $.set({ ...model, sheet: message.id, palette: false, menu: null })
      case "ClosedTask": {
        const place = placeOf(model.route)
        // A task's own address goes back to the page it sits on.
        if (place.kind === "task") {
          const task = model.plan?.tasks.find((one) => one.id === place.id)
          return $.set({ ...model, sheet: null }).run(
            replace(
              task?.projectId
                ? projectRoute(task.projectId)
                : task?.areaId
                  ? areaRoute(task.areaId)
                  : planRoute(),
            ),
          )
        }
        return $.set({ ...model, sheet: null })
      }
      case "OpenedCapture":
        return $.set({
          ...model,
          capture: { open: true, text: message.text, n: model.capture.n + 1 },
          palette: false,
          menu: null,
        })
      case "ClosedCapture":
        return $.set({ ...model, capture: { ...model.capture, open: false } })
      case "ChangedTask": {
        const plan =
          model.plan === null ? null : withChange(model.plan, message.id, message.change, now)
        const needsMe =
          plan === null ? model.needsMe : needsMeAfter(model.needsMe, plan, [message.id])
        return $.set({ ...model, plan, needsMe }).run(
          PatchTask.make({ id: message.id, change: message.change }),
        )
      }
      case "CompletedTask": {
        // Pressed again within the moment: it stays open, and throne never hears of it.
        if (model.completing.includes(message.id))
          return $.set({
            ...model,
            completing: model.completing.filter((one) => one !== message.id),
          })
        const task = model.plan?.tasks.find((one) => one.id === message.id)
        if (task === undefined) return model
        if (!isOpen(task)) return changeTasks(model, [task.id], { status: "todo" })
        return $.set({ ...model, completing: [...model.completing, task.id] }).run(
          SettleTask.make({ id: task.id }),
        )
      }
      case "SettledTask":
        return model.completing.includes(message.id)
          ? changeTasks(
              {
                ...model,
                completing: model.completing.filter((one) => one !== message.id),
                taskPicks: unpicked(model, [message.id]),
              },
              [message.id],
              { status: "done" },
            )
          : model
      case "ChangedTasks": {
        const closes = message.change.status === "done" || message.change.status === "cancelled"
        return changeTasks(
          closes ? { ...model, taskPicks: unpicked(model, message.ids) } : model,
          message.ids,
          message.change,
        )
      }
      case "WroteTasks": {
        const next = notice(model, message.said, { restoreTasks: message.restore })
        return $.set(next).run(LoadPlan.make()).run(LoadNeedsMe.make())
      }
      case "PickedTasks":
        return $.set({ ...model, taskPicks: { ids: message.ids, anchor: message.anchor } })
      case "StartedEditRhythm":
        return $.set({ ...model, rhythmEdit: null })
      case "OpenedRhythmMenu":
        return $.set(openRhythmMenu(model, "root", message.id, message))
      case "OpenedTaskMenu": {
        const picked = model.taskPicks.ids.includes(message.id)
        return $.set(
          openTaskMenu(model, "root", picked ? model.taskPicks.ids : [message.id], picked, {
            x: message.x,
            y: message.y,
          }),
        )
      }
      case "OpenedPicksMenu":
        return model.taskPicks.ids.length === 0
          ? model
          : $.set(
              openTaskMenu(model, taskPageOf(message.page), model.taskPicks.ids, true, {
                x: message.x,
                y: message.y,
              }),
            )
      case "EditedTaskDialog": {
        const dialog = model.taskDialog
        if (dialog === null) return model
        return $.set({
          ...model,
          taskDialog:
            dialog.kind === "message"
              ? { ...dialog, text: message.text, problem: null }
              : { ...dialog, day: message.text },
        })
      }
      case "ClosedTaskDialog":
        return $.set({ ...model, taskDialog: null })
      case "SubmittedTaskDialog": {
        const dialog = model.taskDialog
        if (dialog === null) return model
        if (dialog.kind === "due")
          return changeTasks({ ...model, taskDialog: null }, dialog.ids, {
            due: dialog.day === "" ? null : dialog.day,
          })
        if (dialog.sending) return model
        const text = dialog.text.trim()
        if (text === "")
          return $.set({ ...model, taskDialog: { ...dialog, problem: "Say something first." } })
        if (dialog.to === "duet")
          return $.set({ ...model, taskDialog: { ...dialog, sending: true, problem: null } }).run(
            SendToDuet.make({ text }),
          )
        // The sample Plan's tasks are made up: never type them into a real session.
        if (showingSample())
          return $.set(
            notice(
              { ...model, taskDialog: null },
              `Sample Plan: nothing was sent to ${dialog.label}.`,
            ),
          )
        const terminal = world.terminals.find((one) => one.live && one.address === dialog.address)
        if (terminal === undefined)
          return $.set({
            ...model,
            taskDialog: { ...dialog, problem: `${dialog.label} is not running now.` },
          })
        return $.set(notice({ ...model, taskDialog: null }, `Sent to ${dialog.label}.`)).run(
          chatCommand(world, terminal, text, null, ""),
        )
      }
      case "SentTaskMessage":
        return $.set(notice({ ...model, taskDialog: null }, message.said))
      case "FailedTaskMessage": {
        const dialog = model.taskDialog
        return dialog?.kind === "message"
          ? $.set({ ...model, taskDialog: { ...dialog, sending: false, problem: message.reason } })
          : $.set(notice(model, message.reason, { error: true }))
      }
      case "LoggedRhythm": {
        const day = message.day === model.plan?.today ? undefined : message.day
        return $.set(hitLogged(model, message.id, !message.undo, day)).run(
          LogHit.make({
            id: message.id,
            undo: message.undo,
            ...(day === undefined ? {} : { day }),
          }),
        )
      }
      case "LoggedHit": {
        if (message.day !== undefined) {
          const rhythm = model.plan?.rhythms?.find((one) => one.id === message.id)
          const said =
            rhythm === undefined
              ? message.undo
                ? "Took that day back."
                : "Logged that day."
              : pastHitWords(rhythm, message.day, !message.undo)
          const next = notice(model, said, {
            rehit: { id: message.id, day: message.day, on: message.undo },
          })
          return $.set(next).run(LoadPlan.make()).run(LoadNeedsMe.make())
        }
        const said =
          message.said !== "" ? message.said : message.undo ? "Took that back." : "Logged."
        const next = notice(model, said, message.undo ? {} : { unlog: message.id })
        return $.set(next).run(LoadPlan.make()).run(LoadNeedsMe.make())
      }
      case "WrotePlan": {
        const next = message.said === "" ? model : notice(model, message.said)
        return $.set(next).run(LoadPlan.make()).run(LoadNeedsMe.make())
      }
      case "FailedPlanWrite":
        return $.set(notice(model, message.reason, { error: true }))
          .run(LoadPlan.make())
          .run(LoadNeedsMe.make())
      case "Noticed":
        return $.set(notice(model, message.text))
      case "Answered":
        return $.set(notice(model, message.text, { error: message.error }))
      case "SettingsChanged":
        switch (message.what) {
          case "models":
            return $.run(LoadModels.make())
          case "providers":
            return $.run(LoadProviders.make())
          case "machines":
            return $.run(LoadMachines.make())
          case "projects":
            return $.run(LoadProjects.make())
          case "calendar":
            return $.run(LoadMeeting.make())
          default:
            return $.run(LoadUsage.make())
        }

      // The server, read.
      case "ChangedFleet": {
        const fleet = message.fleet
        // A child that came while the page was open (one its agent started) is shown at once.
        const arrivals = world.fleetLoaded
          ? fleet.terminals.filter(
              (one) =>
                one.live &&
                parentOf(one) !== undefined &&
                !workingFor(one) &&
                !world.terminals.some((was) => was.live && was.address === one.address),
            )
          : []
        const shownKids = arrivals.reduce((base, kid) => {
          const parent = fleet.terminals.find((one) => one.address === parentOf(kid))
          if (!parent) return base
          const page = pageOf(parent)
          // The side area shows for it here; what throne keeps stays as it was.
          return withPane(base, page, { selected: terminalTab(kid.address), hidden: false })
        }, model)
        const next: AppModel = {
          ...shownKids,
          world: {
            ...world,
            connected: fleet.connected,
            core: fleet.core,
            fleetLoaded: true,
            terminals: fleet.terminals,
          },
          // An answer is done once its terminal has moved on from the dialog it answered.
          answered: Object.fromEntries(
            Object.entries(model.answered).filter(([address, said]) => {
              const terminal = fleet.terminals.find((one) => one.address === address)
              return (
                terminal?.live === true &&
                terminal.status?.state === "blocked" &&
                statusKey(terminal) === said
              )
            }),
          ),
        }
        const awaiting = model.awaiting
        const arrived =
          awaiting === null
            ? undefined
            : fleet.terminals.find((one) => one.live && one.address === awaiting)
        const ended =
          awaiting !== null && fleet.terminals.some((one) => !one.live && one.address === awaiting)
        const settled = openedAsk(arrived || ended ? { ...next, awaiting: null } : next)
        // The agent on screen ended a turn: its folder may have changed.
        const onScreen = agentOnScreen(settled)
        const before = onScreen
          ? world.terminals.find((one) => one.address === onScreen.address)
          : undefined
        const reread =
          onScreen !== undefined && (before === undefined || before.turn !== onScreen.turn)
        // The plain terminal on screen is gone from the fleet: its shell was left
        // (exit, ctrl+d) and it removed itself. The page goes where Close takes it.
        const shown = agentOnScreen(model)
        const exited =
          shown !== undefined &&
          fleet.connected &&
          shown.labels["throne.kind"] === "terminal" &&
          !fleet.terminals.some((one) => one.address === shown.address)
        if (exited) {
          return $.set(notice(settled, `Closed ${titleOf(shown)}.`)).run(go(nowRoute))
        }
        // The agent on screen left its program (ctrl+c, /exit) for the shell it was
        // started from: its Chat has nothing to type to, so the page shows the prompt.
        const left =
          onScreen !== undefined &&
          before !== undefined &&
          onScreen.live &&
          chatPrograms.has(before.program ?? "") &&
          !chatPrograms.has(onScreen.program ?? "") &&
          viewOf(settled, onScreen) === "chat" &&
          !settled.narrow
        const viewed = left
          ? {
              ...settled,
              agentView: { ...settled.agentView, [idOf(onScreen)]: "terminal" as const },
              agentViewSaving: { ...settled.agentViewSaving, [idOf(onScreen)]: true },
            }
          : settled
        const set = left
          ? $.set(viewed).run(SaveAgentView.make({ id: idOf(onScreen), view: "terminal" }))
          : $.set(viewed)
        const step = arrived ? set.run(go(agentRoute(idOf(arrived)))) : set
        const archived = world.fleetLoaded && world.connected ? undefined : archivedOnScreen(viewed)
        const moved = archived ? step.run(replace(parkedRoute(archived.id))) : step
        return reread ? moved.run(LoadChanges.make({ address: onScreen!.address })) : moved
      }
      // The terminals stay as they were last known; only the link is down.
      case "LostFleet":
        return $.set(withWorld({ connected: false }))
      case "TickedReads": {
        const rev = world.askRev + 1
        const reads = $.set(withWorld({ askRev: rev }))
          .run(LoadSeen.make({ marks: model.marks, pinRev: model.pinRev }))
          .run(LoadBots.make())
          .run(LoadParked.make())
        const asks = world.chat === "absent" ? reads : reads.run(LoadAsks.make({ rev }))
        const usage = world.usageAvailable === "absent" ? asks : asks.run(LoadUsage.make())
        // Asked even with none set up, so one set up on another device shows here too; the
        // server reads the calendar at most once a minute, and answers none at once.
        return usage.run(LoadMeeting.make())
      }
      // An answer asked for before a mark landed may not hold it; the next one will.
      case "LoadedSeen": {
        // Pins read before this page's last pin change would undo it; the next read has it.
        const pins =
          message.pins !== undefined && message.pinRev === model.pinRev ? message.pins : model.pins
        return message.marks === model.marks
          ? $.set({ ...model, seen: message.seen, pins })
          : pins === model.pins
            ? model
            : $.set({ ...model, pins })
      }
      case "SavedPins":
        return message.rev === model.pinRev ? $.set({ ...model, pins: message.pins }) : model
      // The pin never landed: the next read puts back what throne holds.
      case "FailedPin":
        return message.rev === model.pinRev
          ? $.set(
              notice(
                { ...model, pinRev: model.pinRev + 1 },
                `Could not keep the pin: ${message.reason}`,
                {
                  error: true,
                },
              ),
            )
          : model
      case "MarkedSeen":
        return $.set({
          ...model,
          seen: message.seen,
          marking: without(model.marking, message.terminal, message.turn),
          marks: model.marks + 1,
        })
      // The mark never landed, so whatever it hid is back.
      case "FailedMarkSeen":
        return $.set({ ...model, marking: without(model.marking, message.terminal, message.turn) })
      case "LoadedBots":
        return $.set(
          withWorld({
            bots: message.bots,
            botsLoaded: true,
          }),
        )
      case "LoadedParked": {
        const next = withWorld({ parked: message.parked })
        const archived = archivedOnScreen(next)
        return archived ? $.set(next).run(replace(parkedRoute(archived.id))) : $.set(next)
      }
      case "LoadedProjects":
        return $.set(withWorld({ projects: message.projects, projectsLoaded: true }))
      case "LoadedModels":
        return $.set(withWorld({ models: message.models }))
      case "LoadedProviders":
        return $.set(withWorld({ providers: message.providers, providersLoaded: true }))
      case "LoadedMachines":
        return $.set(withWorld({ machines: message.machines }))
      case "LoadedChanges":
        return $.set(
          withWorld({ changes: { ...world.changes, [message.address]: message.changes } }),
        )
      case "LoadedMeeting":
        return $.set(withWorld({ meeting: message.meeting, calendar: "present" }))
      // A calendar that could not be read keeps the meeting last read; none set up has none.
      case "LostMeeting":
        return message.absent
          ? $.set({ ...withWorld({ calendar: "absent", meeting: null }), meetingOpen: false })
          : model
      case "OpenedMeeting":
        return $.set({ ...model, meetingOpen: true })
      case "ClosedMeeting":
        return $.set({ ...model, meetingOpen: false })
      case "LoadedUsage":
        return $.set(
          withWorld({
            usage: message.usage,
            usageAvailable: "present",
            host: message.host ?? null,
          }),
        )
      case "LostUsage":
        return message.absent
          ? $.set(withWorld({ usageAvailable: "absent", usage: [], host: null }))
          : model
      case "LoadedAsks": {
        if (message.rev !== world.askRev) return model
        const read = openedAsk(
          withWorld({
            chat: "present",
            asks: withOpenAsks(world.asks, message.asks, message.now),
            ...(message.closed === undefined
              ? {}
              : {
                  closedAsks: message.closed
                    .filter((ask) => ask.state !== "open")
                    .toSorted((a, b) => closedMs(b) - closedMs(a)),
                }),
          }),
        )
        // A read after the first (a stream that opened again) may bring asks missed meanwhile.
        return world.chat === "present"
          ? arrive(read, freshAsks(world.asks, read.world.asks))
          : $.set(read)
      }
      // No chat, no asks, and nothing to say about it.
      case "LostAsks":
        return message.absent && world.chat === "unknown"
          ? $.set(openedAsk(withWorld({ chat: "absent", asks: [] })))
          : model
      // A stream that opened again may have missed an ask.
      case "OpenedChatStream": {
        const rev = world.askRev + 1
        return $.set(withWorld({ askRev: rev })).run(LoadAsks.make({ rev }))
      }
      case "ChangedAsk": {
        const next = withWorld(asksWith(message.ask, message.now))
        return arrive(next, freshAsks(world.asks, next.world.asks))
      }
      case "LoadedAppearance": {
        const next: AppModel = {
          ...model,
          appearance: message.appearance,
          customThemes: message.themes.filter(
            (theme) => !builtInThemes.some((one) => one.id === theme.id),
          ),
          themesDir: message.themesDir,
          themeProblems: message.themeProblems,
          appearanceStored: "present",
        }
        return refreshTheme(next)
      }
      case "LostAppearance": {
        const next = message.absent ? { ...model, appearanceStored: "absent" as const } : model
        const draw = retexture(next)
        return draw ? $.set(next).run(draw) : $.set(next)
      }

      // Keys on Now.
      case "MovedCardFocus": {
        const count = waiting(shownWorld(model)).length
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
        const all = waiting(shownWorld(model))
        const one = all[Math.min(model.focusCard, all.length - 1)]
        if (!one) return model
        const yes = message._tag === "PressedYes"
        // A bot that is down: y restarts it.
        if (one.kind === "bot") {
          return message._tag === "PressedYes" ? bot(one.bot.name, "restart") : model
        }
        if (one.kind === "ask" && one.ask.group !== undefined) {
          // A dialog of several: a number picks for its first question still without an answer.
          if (message._tag !== "PickedFocused") return model
          const members = groupMembers(world.asks, one.ask)
          const next =
            members.find(
              (ask) =>
                (model.picks[`ask:${ask.id}`]?.length ?? 0) === 0 &&
                draftOf(model, `ask:${ask.id}`).trim() === "",
            ) ?? members.at(-1)
          const option = next?.options[message.n - 1]
          if (!next || !option) return model
          return $.set({
            ...model,
            picks: { ...model.picks, [`ask:${next.id}`]: [option.id] },
            drafts: { ...model.drafts, [`ask:${next.id}`]: "" },
          })
        }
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
          if (!option) return model
          // A link option's key opens its link as well: a tap follows the card's own <a>.
          const answered = answerAsk(ask.id, option.id, null)
          return option.url ? answered.run(OpenOptionLink.make({ url: option.url })) : answered
        }
        const t = one.terminal
        const id = idOf(t)
        if (message._tag === "PickedFocused") {
          const questions = questionsOf(t)
          if (questions.length === 0) return model
          if (questions.length === 1 && !questions[0]!.multi) {
            return message.n <= questions[0]!.options.length ? answerChoice(id, message.n) : model
          }
          const q = currentQuestion(model, id, questions.length)
          const option = questions[q]?.options[message.n - 1]
          return option ? pickOption(id, q, option) : model
        }
        if (asksTrust(t)) return yes ? trust(id) : close(id, true)
        if (permissionOf(t)) return permit(id, yes)
        return model
      }
      case "PressedOpenFocused": {
        const one = waiting(shownWorld(model))[model.focusCard]
        if (!one) return model
        return $.run(go(waitingRoute(one)))
      }
      case "OpenedHelp":
        return $.set({
          ...model,
          help: true,
          helpQuery: "",
          inbox: false,
          palette: false,
          menu: null,
        })
      case "ChangedHelpQuery":
        return $.set({ ...model, helpQuery: message.value })
      // On an agent's or a bot's page with asks waiting, the Inbox opens at its first;
      // anywhere else, at the first card.
      case "OpenedInbox": {
        const here = agentOnScreen(model)
        const place = placeOf(model.route)
        const theirs = waiting(shownWorld(model)).findIndex(
          (one) =>
            one.kind === "ask" &&
            (here !== undefined
              ? one.ask.agent?.address === here.address
              : place.kind === "bot" && one.ask.agent === undefined && one.ask.bot === place.name),
        )
        return $.set({
          ...model,
          inbox: true,
          focusCard: Math.max(0, theirs),
          help: false,
          palette: false,
          menu: null,
        })
      }
      case "OpenedInboxAt": {
        const at = waiting(shownWorld(model)).findIndex(
          (one) => one.kind === "ask" && one.ask.id === message.ask,
        )
        return $.set({
          ...model,
          inbox: true,
          focusCard: Math.max(0, at),
          help: false,
          palette: false,
          menu: null,
        })
      }
      case "ClosedInbox":
        return $.set({ ...model, inbox: false })
      case "PressedNowKey":
        return $.set({ ...model, inbox: false }).run(go(nowRoute))
      case "MovedInbox":
      case "WentInbox": {
        const count = waiting(shownWorld(model)).length
        const from = Math.min(model.focusCard, Math.max(0, count - 1))
        // A step past either end wraps, as the looping carousel's drag does:
        // back from the first card is the last one.
        const to =
          message._tag === "WentInbox"
            ? message.to
            : count > 0
              ? (((from + message.by) % count) + count) % count
              : 0
        return $.set({ ...model, focusCard: Math.max(0, Math.min(count - 1, to)) })
      }
      case "ToggledAgentOrder": {
        const order = model.agentOrder === "priority" ? "grouped" : "priority"
        return $.set({ ...model, agentOrder: order }).run(SaveUiState.make({ agentOrder: order }))
      }
      case "OpenedTip":
        return $.set({ ...model, tip: message.id })
      case "ClosedTip":
        return model.tip === message.id ? $.set({ ...model, tip: null }) : $.model
      case "ClosedHelp":
        return $.set({ ...model, help: false })
      case "ToggledExpand":
        return $.set({
          ...model,
          expanded: { ...model.expanded, [message.key]: !model.expanded[message.key] },
        })
      case "ToggledRailSection": {
        const folded = !model.folded[message.section]
        const next = $.set({
          ...model,
          folded: { ...model.folded, [message.section]: folded },
        }).run(SaveUiState.make({ folded: { [message.section]: folded } }))
        // Done sits at the rail's foot: opened below a long list it would stay
        // out of sight, so the rail scrolls up to show it.
        return message.section === "done" && !folded
          ? next.run(
              HtmlCommand.scrollIntoView(doneSection, () => Component.noop, {
                block: "nearest",
                behavior: "smooth",
              }),
            )
          : next
      }
      case "TickedUiState":
        return $.run(LoadUiState.make())
      // The session on screen: its claude.ai page, while its remote control is on.
      case "TickedSdkStream": {
        const terminal = agentOnScreen(model)
        if (!terminal || !streamsLive(terminal)) return model
        return $.run(
          LoadSdkStream.make({
            address: terminal.address,
            after: model.sdkLive[terminal.address]?.next ?? 0,
          }),
        )
      }
      case "LoadedSdkStream": {
        const kept = model.sdkLive[message.address] ?? emptyLive
        // A read from an offset that has moved on since is a repeat.
        if (kept.next !== message.from) return model
        // Another session (/clear, a resume): the last one's reply is not this one's.
        const moved =
          message.session != null && kept.session != null && message.session !== kept.session
        // The stream began again (a tap's buffer swept, or its throne restarted): its offset went back.
        // Only omp's own stream is started over: a Claude Code read that misses once keeps its reply.
        const reset =
          message.next < message.from &&
          (kept.message?.startsWith("omp:") === true || kept.prompt != null)
        const held = moved || reset ? emptyLive : kept
        const folded = foldSdkEvents(held, message.events)
        // A turn that ended with no message (Escape) keeps neither its reply nor what it asked.
        const cut =
          folded.message === null &&
          message.events.some(
            (one) =>
              typeof one === "object" && one !== null && "type" in one && one.type === "result",
          )
        // Another message started: the last turn's prompt is not this one's.
        const started =
          held.message !== null && folded.message !== null && folded.message !== held.message
        // The prompt stays for the turn it was asked in; another turn's, or an ended one's, does not.
        const prompt =
          cut || started ? (message.prompt ?? null) : (message.prompt ?? held.prompt ?? null)
        const next = {
          ...folded,
          next: message.next,
          busy: message.busy,
          error: message.error,
          // A new message is revealed from its start.
          shown: folded.message === held.message ? held.shown : 0,
          session: message.session ?? held.session ?? null,
          prompt,
          meta: message.meta ?? (moved ? null : (held.meta ?? null)),
          efforts: message.efforts ?? held.efforts ?? null,
        }
        return $.set({ ...model, sdkLive: { ...model.sdkLive, [message.address]: next } })
      }
      // The live reply's next words, a step at a time (domain/sdk.ts).
      case "TickedLiveReveal": {
        const live = model.sdkLive[message.address]
        const terminal = world.terminals.find((one) => one.address === message.address)
        if (!live || !terminal) return model
        const shown = revealStep(
          live,
          heldBlocks(live, model.world.transcripts[terminal.address]?.events ?? []),
          revealSteps,
        )
        return shown === live.shown
          ? model
          : $.set({
              ...model,
              sdkLive: { ...model.sdkLive, [message.address]: { ...live, shown } },
            })
      }
      case "TickedRemote": {
        const terminal =
          botSessionOnScreen(model) ?? agentOnScreen(model) ?? botTerminalOnScreen(model)
        return terminal ? $.run(LoadRemote.make({ address: terminal.address })) : $.model
      }
      case "ClickedResumeExited": {
        const ended = world.terminals.find((one) => one.address === message.address && !one.live)
        return ended
          ? $.set(model).run(ResumeAgent.make({ address: ended.address, title: titleOf(ended) }))
          : model
      }
      case "ClickedShellHere": {
        const ended = world.terminals.find((one) => one.address === message.address)
        return ended?.cwd
          ? $.set(model).run(
              StartTerminal.make({
                cwd: ended.cwd,
                command: "",
                title: "",
                machine: machineOf(ended.address),
                parent: null,
              }),
            )
          : model
      }
      case "ChangedPicture":
        return $.set({
          ...model,
          pictureRev: {
            ...model.pictureRev,
            [message.bot]: (model.pictureRev[message.bot] ?? 0) + 1,
          },
        })
      case "TickedRemotes":
        return $.run(LoadRemotes.make())
      case "LoadedRemotes": {
        const changed = Object.entries(message.remote).some(
          ([address, url]) => model.remote[address] !== url,
        )
        return changed
          ? $.set({ ...model, remote: { ...model.remote, ...message.remote } })
          : $.model
      }
      case "LoadedRemote":
        return model.remote[message.address] === message.url
          ? $.model
          : $.set({ ...model, remote: { ...model.remote, [message.address]: message.url } })
      // Throne's is the one state; the first read seeds an empty one from what this browser kept.
      case "LoadedUiState": {
        const panes = model.uiStateRead
          ? catchUpPages(model, message.panes)
          : keptPanes(message.panes ?? {}, model.panes)
        const empty = Object.keys(message.folded).length === 0 && message.agentOrder === null
        const kept = remembered(agentOrderKey)
        if (!model.uiStateRead && empty && (kept === "grouped" || kept === "priority")) {
          return $.set({ ...model, panes, uiStateRead: true, agentOrder: kept }).run(
            SaveUiState.make({ agentOrder: kept }),
          )
        }
        // throne's views, but a switch made here and not yet kept stays as it was made.
        const saving = Object.fromEntries(
          Object.keys(model.agentViewSaving).flatMap((id) => {
            const view = model.agentView[id]
            return view === undefined ? [] : [[id, view] as const]
          }),
        )
        const read: AppModel = {
          ...model,
          uiStateRead: true,
          folded: message.folded,
          agentOrder: message.agentOrder ?? "priority",
          agentView: { ...message.agentView, ...saving },
          newAgentView: message.newAgentView ?? "chat",
          panes,
        }
        // A bot opened with no tab before the kept state came: now it moves to its kept view.
        return model.route._tag === "Bot"
          ? $.set(read).run(
              replace(botRoute(model.route.params.name, botViewOf(read, model.route.params.name))),
            )
          : $.set(read)
      }
      case "CommittedAnswerText": {
        const key = `answer:${message.id}:${message.q}`
        const draft = resolveFiles(draftOf(model, key).trim(), draftFilesOf(model, key))
        if (draft.waiting) return $.set(stillSending(model))
        const text = draft.text
        const terminal = chatTerminal(world, message.id)
        const question = terminal ? questionsOf(terminal)[message.q] : undefined
        if (text === "" || !question) return model
        const held = model.picks[`${message.id}:${message.q}`] ?? []
        return $.set({
          ...model,
          drafts: { ...model.drafts, [key]: "" },
          draftFiles: { ...model.draftFiles, [key]: [] },
          picks: {
            ...model.picks,
            [`${message.id}:${message.q}`]: question.multi ? [...held, text] : [text],
          },
        })
      }
      case "ClearedPick":
        return $.set({ ...model, picks: { ...model.picks, [`${message.id}:${message.q}`]: [] } })
      case "PickedOption":
        return pickOption(message.id, message.q, message.option)

      // Agents.
      case "AnsweredQuestion":
        return answerChoice(message.id, message.choice)
      case "SentQuestionText": {
        const key = `answer:${message.id}:0`
        const draft = resolveFiles(draftOf(model, key).trim(), draftFilesOf(model, key))
        if (draft.waiting) return $.set(stillSending(model))
        const text = draft.text
        if (text === "") return model
        const cleared = {
          ...model,
          drafts: { ...model.drafts, [key]: "" },
          draftFiles: { ...model.draftFiles, [key]: [] },
        }
        const terminal = chatTerminal(world, message.id)
        if (!terminal || terminal.status?.state !== "blocked") return $.set(cleared)
        return $.set(
          notice(
            {
              ...cleared,
              answered: { ...cleared.answered, [terminal.address]: statusKey(terminal) },
            },
            `Answered ${titleOf(terminal)}.`,
          ),
        ).run(
          AnswerQuestionText.make({
            terminal: terminal.address,
            text,
            expect: terminal.status.msg ?? "",
          }),
        )
      }
      case "SubmittedAnswers": {
        const terminal = chatTerminal(world, message.id)
        if (!terminal) return model
        const questions = questionsOf(terminal)
        const answers = questions.map((_, q) => {
          const words = draftOf(model, `answer:${message.id}:${q}`).trim()
          const picked = model.picks[`${message.id}:${q}`] ?? []
          return [...picked, ...(words === "" ? [] : [words])]
        })
        if (answers.some((one) => one.length === 0)) return model
        const clear = <A>(record: Readonly<Record<string, A>>, prefix: string) =>
          Object.fromEntries(Object.entries(record).filter(([key]) => !key.startsWith(prefix)))
        const cleared: AppModel = {
          ...model,
          picks: clear(model.picks, `${message.id}:`),
          drafts: clear(model.drafts, `answer:${message.id}:`),
        }
        return $.set(
          notice(
            {
              ...cleared,
              answered: { ...cleared.answered, [terminal.address]: statusKey(terminal) },
            },
            `Answered ${titleOf(terminal)}.`,
          ),
        ).run(
          AnswerQuestions.make({
            terminal: terminal.address,
            answers,
            expect: terminal.status?.msg ?? "",
          }),
        )
      }
      case "AllowedPermission":
        return permit(message.id, true)
      case "DeniedPermission":
        return permit(message.id, false)
      case "PressedDialogKey":
        return answer(
          message.id,
          (t, expect) => PressDialogKey.make({ terminal: t.address, key: message.key, expect }),
          (title) =>
            message.key === "enter" ? `Pressed Enter in ${title}.` : `Pressed Esc in ${title}.`,
        )
      case "TrustedFolder":
        return trust(message.id)
      // Not trusting the folder ends the agent: Claude Code exits on No.
      case "DeclinedTrust":
        return close(message.id, true)
      case "FailedAnswer": {
        const answered = Object.fromEntries(
          Object.entries(model.answered).filter(([address]) => address !== message.terminal),
        )
        const text =
          message.reason === "not available yet"
            ? "Answering this from here is not available yet. Open the agent and answer in its terminal."
            : `Not answered: ${message.reason}`
        return $.set(notice({ ...model, answered }, text, { error: true }))
      }
      case "ClickedPark":
        return park([message.id])
      case "ClickedClose":
        return close(message.id, false)
      case "ClickedParkAllDone":
        return park(finished(shownWorld(model), seenOf(model)).map(idOf))
      case "ClickedParkAllQuiet":
        return park(quiet(shownWorld(model), seenOf(model)).map(idOf))
      case "ElapsedHold": {
        const action = model.held[String(message.id)]
        // Undone, or sent already.
        if (!action) return model
        const command =
          action.kind === "close"
            ? CloseTerminal.make({ id: message.id, terminal: action.terminal, title: action.title })
            : ParkTerminal.make({ id: message.id, terminal: action.terminal, title: action.title })
        return $.set(model).run(command)
      }
      case "ClosedTerminal": {
        const held = Object.fromEntries(
          Object.entries(model.held).filter(
            ([, action]) => action.title !== message.title || action.kind !== "close",
          ),
        )
        const next = { ...model, held }
        return message.kept === null
          ? $.set(next)
          : $.set(notice(next, `Worktree kept: ${message.kept}`))
      }
      case "ParkedTerminal": {
        const live = new Set(world.terminals.filter((one) => one.live).map((one) => one.address))
        // A park is done once its terminal is gone; until then it stays hidden.
        const held = Object.fromEntries(
          Object.entries(model.held).filter(
            ([, action]) => action.kind !== "park" || live.has(action.terminal),
          ),
        )
        return $.set({ ...model, held }).run(LoadParked.make())
      }
      case "FailedHeld": {
        const held = Object.fromEntries(
          Object.entries(model.held).filter(([id]) => id !== String(message.id)),
        )
        return $.set(notice({ ...model, held }, message.reason, { error: true }))
      }
      case "ClickedResume": {
        const parked = world.parked.find((one) => one.id === message.id)
        return parked
          ? $.set(model).run(ResumeParked.make({ id: parked.id, title: parked.title, message: "" }))
          : model
      }
      case "ClickedForget": {
        const parked = world.parked.find((one) => one.id === message.id)
        return parked
          ? $.set(withWorld({ parked: world.parked.filter((one) => one.id !== parked.id) })).run(
              ForgetParked.make({ id: parked.id, title: parked.title }),
            )
          : model
      }
      case "Resumed": {
        // The fleet may have listed it before the resume answered: it is opened
        // now, as no later change need say so again.
        const there = world.terminals.find((one) => one.live && one.address === message.address)
        const next = $.set(
          notice(
            { ...model, awaiting: there ? null : message.address },
            `Resumed ${message.title}.`,
          ),
        ).run(LoadParked.make())
        return there ? next.run(go(agentRoute(idOf(there)))) : next
      }
      case "ClickedNewAgent":
        return openCreator(model, "last", message.path)
      case "OpenedCreator":
        return openCreator(model, message.kind, message.path)
      case "ChoseCreatorKind":
        return $.set({ ...model, creator: { ...model.creator, kind: message.kind, problem: null } })
      case "ChangedCreatorPicks":
        return $.set({
          ...model,
          lastKind: message.change.kind ?? model.lastKind,
        }).run(SaveAgentDefaults.make({ change: message.change }))
      case "ClosedCreator":
        return $.set({ ...model, creator: { ...model.creator, open: false, busy: false } })
      case "CreatedAgent": {
        const machine =
          message.machine === "" || message.machine === world.core ? null : message.machine
        // Saved as throne's defaults once the agent starts: the next dialog, anywhere, starts here.
        const git = message.kind === "git"
        const picks = {
          ...(message.kind === "terminal"
            ? {}
            : {
                kind: message.kind,
                profile: message.pickedProfile === "" ? null : message.pickedProfile,
                harness: message.harness,
                extraArgs: message.extraArgs === "" ? null : message.extraArgs,
              }),
          ...(git
            ? {
                project: message.cwd,
                for_project: message.cwd,
                base: message.base === "" ? null : message.base,
                prefix: message.prefix === "" ? null : message.prefix,
              }
            : {}),
        }
        const creator = {
          ...model.creator,
          busy: true,
          problem: null,
          picks,
          stay: !message.openAfter,
        }
        if (message.kind === "terminal") {
          return $.set({ ...model, creator }).run(
            StartTerminal.make({
              cwd: message.cwd,
              command: message.command,
              title: message.title,
              machine,
              parent: null,
            }),
          )
        }
        return $.set({ ...model, creator }).run(
          StartAgent.make({
            cwd: message.cwd,
            prompt: message.prompt,
            worktree: message.worktree,
            title: message.title,
            machine,
            profile: message.profile === "" ? null : message.profile,
            branch: message.branch,
            base: message.base === "" ? null : message.base,
            updateBase: message.updateBase,
            scratch: message.kind === "scratch",
            harness: message.harness,
            model: message.model,
            effort: message.effort,
            preset: message.preset,
            planMode: message.planMode,
            archiveWhenFinished: message.archiveWhenFinished,
            autoTitle: message.autoTitle,
            named: message.named,
            scheme: activeTheme(model).scheme,
            screen: screenId,
            extraArgs: message.extraArgs,
            attachments: message.attachments,
          }),
        )
      }
      // Stays on the current view; the notice has Open once the fleet lists it.
      case "Started": {
        const picks = model.creator.picks
        // The dialog's "Go to" off: it stays open, a new prompt and a new name
        // suffix ready, and the notice offers to open this one.
        const stay = picks !== null && model.creator.stay
        // What was made opens at once, as a history entry; a notice over it
        // would only repeat what is on screen. One that does not open says so.
        const going = !stay && message.address !== null && (picks !== null || message.open)
        // A shell started under an agent: its tab, shown.
        const host =
          message.parent === undefined || message.address === null
            ? undefined
            : world.terminals.find((one) => one.address === message.parent)
        const placed =
          host !== undefined && message.address !== null
            ? showTab(model, pageOf(host), terminalTab(message.address))
            : null
        const known = placed?.next ?? model
        const settled = {
          ...known,
          creator: stay
            ? {
                ...model.creator,
                busy: false,
                picks: null,
                stay: false,
                made: model.creator.made + 1,
                opened: model.creator.opened + 1,
              }
            : { ...model.creator, open: false, busy: false, picks: null, stay: false },
          lastKind: picks?.kind ?? model.lastKind,
          awaiting: going ? message.address : model.awaiting,
        }
        const next = going
          ? settled
          : notice(settled, `Started ${message.title}`, { open: message.address })
        const shown =
          placed && host ? $.set(next).run(savePane(pageOf(host), placed.kept)) : $.set(next)
        const kept = picks?.kind ? shown.run(SaveAgentDefaults.make({ change: picks })) : shown
        // The dialog's prompt went with this agent: its draft is done.
        const saved = picks?.kind !== undefined ? kept.run(SaveDraft.make({ draft: "" })) : kept
        return going ? saved.run(go(agentRoute(message.address!.replaceAll("/", "~")))) : saved
      }
      case "FailedStart":
        return $.set({
          ...model,
          creator: {
            ...model.creator,
            busy: false,
            picks: null,
            problem:
              message.reason === "not available yet"
                ? "The server cannot start this yet."
                : message.reason,
          },
        })

      // An agent as a chat.
      case "ToggledAgentView":
        return keepView(message.id, message.view)
      case "PressedAgentView": {
        const place = placeOf(model.route)
        // On a bot's page it switches between the bot's Chat and its Terminal.
        if (place.kind === "bot") {
          return $.set(model).run(
            go(botRoute(place.name, place.tab === "terminal" ? "chat" : "terminal")),
          )
        }
        const terminal = agentOnScreen(model)
        if (!terminal || !hasClaudeSession(terminal)) return model
        return keepView(idOf(terminal), viewOf(model, terminal) === "chat" ? "terminal" : "chat")
      }
      // A page's pane shown or put away, its Files opened or switched; each change kept by throne.
      case "ToggledPane":
        return togglePane(message.page)
      case "PressedTogglePane": {
        const page = panePage(model)
        return page === undefined ? model : togglePane(page)
      }
      case "OpenedPaneView":
        return openTab(message.page, "files", {
          filesView: message.view === "changes" ? "changes" : "tree",
        })
      case "PickedFilesView": {
        const change = { filesView: message.view }
        return $.set(withPane(model, message.page, change)).run(savePane(message.page, change))
      }
      // A changed file's diff's "Open in Files": the file itself, in Files beside it.
      case "OpenedChangeInFiles": {
        const page = panePage(model)
        if (page === undefined) return model
        return openTab(page, "files", {
          file: fileFor(model, page, message.path, null),
          filesView: "tree",
        })
      }
      // A file the person opened in a page's Files, or its tree again: that page's to keep.
      case "ShowedPaneFile": {
        const had = model.panes[message.page]?.file ?? null
        if ((had?.path ?? null) === message.path) return model
        // The sequence number stays: the Files that told of it have it open already.
        const change = {
          file:
            message.path === null ? null : { seq: had?.seq ?? 1, path: message.path, line: null },
        }
        return $.set(withPane(model, message.page, change)).run(savePane(message.page, change))
      }
      case "RequestedPageState":
        return $.set(model).run(AccessPageState.make(message))
      case "ReceivedPageChange":
        return $.set(model).run(DeliverPageChange.make(message))
      case "EmittedPageEvent":
        return $.set(model).run(PostPageEvent.make(message))
      case "ReceivedPageMessage":
        return $.set(model).run(DeliverPageMessage.make(message))
      // An agent's or a bot's open_file: its own pane shows Files with the file,
      // whatever page is on screen; no other page's pane moves. Away from its
      // page a notice offers to go there (the page is never taken away). When
      // throne cannot tell which agent asked, only a notice says so.
      case "AskedOpenFile": {
        const place = placeOf(model.route)
        const here =
          place.kind === "agent"
            ? agentById(world, place.id)
            : place.kind === "bot"
              ? terminalOfBot(world.terminals, place.name)
              : undefined
        const from =
          message.terminal === null
            ? undefined
            : world.terminals.find((one) => one.address === message.terminal)
        // Its agent: the terminal itself, or the agent a split's pane belongs to.
        const parent = from === undefined || workingFor(from) ? undefined : parentOf(from)
        // One whose caller is unknown is nobody's: it never takes over the page on
        // screen, which may be another agent's.
        const owner =
          message.terminal === null
            ? undefined
            : parent === undefined
              ? from
              : (world.terminals.find((one) => one.address === parent) ?? from)
        const name = message.page?.title ?? message.path.slice(message.path.lastIndexOf("/") + 1)
        if (owner === undefined) {
          return $.set(notice(model, `An agent opened ${name}`, { open: null }))
        }
        // A bot's page is its name's (`bot:<name>`), and it is reached by its route.
        const bot = botOf(owner)
        const page = pageOf(owner)
        // A page (open_page) is a tab of its own; a file shows in the Files, on the tree.
        const asked = message.page
        const openedAt = asked?.openedAt ?? model.now
        if (
          asked?.openedAt !== undefined &&
          openedAt <= (model.panes[page]?.pages?.[asked.id]?.openedAt ?? -1)
        )
          return model
        const { next: opened, kept } =
          asked === undefined
            ? showTab(model, page, "files", {
                file: fileFor(model, page, message.path, message.line),
                filesView: "tree",
              })
            : showTab(model, page, pageTab(asked.id), {
                pages: {
                  ...model.panes[page]?.pages,
                  [asked.id]:
                    asked.url !== undefined
                      ? { url: asked.url, title: asked.title, openedAt }
                      : {
                          path: message.path,
                          ...(message.host === null ? {} : { host: message.host }),
                          title: asked.title,
                          openedAt,
                        },
                },
              })
        const shown = $.set(
          here !== undefined && here.address === owner.address
            ? opened
            : notice(opened, `${bot ?? titleOf(from ?? owner)} opened ${name}`, {
                open: owner.address,
              }),
        )
        // open_page already saved the tab. Writing this client's tab list back
        // could erase another open that has not arrived here yet.
        return asked === undefined
          ? shown.run(savePane(page, kept))
          : shown.run(NoteLibrary.make().pipe(Command.asNoop))
      }
      case "ExchangedDraft": {
        const { id, terminal, action, original, text, cursor, status } = message
        const key = `chat:${id}`
        const current = draftOf(model, key)
        const { [id]: _, ...draftTransfers } = model.draftTransfers
        const done = { ...model, draftTransfers }
        const conflict = () =>
          notice(
            {
              ...done,
              draftTransfers: { ...draftTransfers, [id]: "conflict" as const },
            },
            "Both views have drafts. Clear the terminal prompt and switch back to Chat to send.",
            { error: true },
          )
        // The dialog can also open between the switch and the server's readiness check.
        if (
          action !== "clear" &&
          status === "unavailable" &&
          agentById(world, id)?.status?.state === "blocked"
        )
          return action === "write" ? saveView(done, id, "terminal") : $.set(done)
        if (action === "write") {
          const copied = status === "ok" && text === original
          const next =
            copied && current === original
              ? { ...done, drafts: { ...model.drafts, [key]: "" } }
              : status === "unavailable"
                ? notice(done, "Draft kept in Chat. This terminal couldn't take it.", {
                    error: true,
                  })
                : conflict()
          return saveView(next, id, "terminal")
        }
        if (action === "clear") return $.set(status === "ok" && !text ? done : conflict())
        if (status === "unavailable")
          return $.set(
            notice(
              done,
              "Chat couldn't read the terminal prompt. Check Terminal for unsent text.",
              {
                error: true,
              },
            ),
          )
        if (status !== "ok" || (text && current && text !== current)) return $.set(conflict())
        if (!text) return $.set(done)
        // Copy first. Only release the terminal's copy if it still matches exactly.
        return $.set({ ...model, drafts: { ...model.drafts, [key]: text } }).run(
          ExchangeDraft.make({ id, terminal, action: "clear", original: text, cursor }),
        )
      }
      case "SavedAgentView": {
        const { [message.id]: _, ...rest } = model.agentViewSaving
        return $.set({ ...model, agentViewSaving: rest })
      }
      case "OpenedChatImage":
        return $.set({ ...model, chatImage: message.src })
      case "ClosedChatImage":
        return $.set({ ...model, chatImage: null })
      case "ToggledChatItem":
        return $.set({
          ...model,
          chatOpen: { ...model.chatOpen, [message.key]: !model.chatOpen[message.key] },
        })
      case "ChangedChatFile": {
        const held = model.chatFiles[message.id] ?? []
        const at = held.findIndex((one) => one.key === message.file.key)
        // A file removed while it was still going stays removed when its upload ends.
        if (at === -1 && message.file.state !== "sending") return model
        const files =
          at === -1
            ? [...held, message.file]
            : held.map((one, i) => (i === at ? message.file : one))
        return $.set({ ...model, chatFiles: { ...model.chatFiles, [message.id]: files } })
      }
      case "LoadedSessionCommands":
        return $.set({
          ...model,
          sessionCommands: { ...model.sessionCommands, [message.address]: message.commands },
        })
      case "RemovedChatFile": {
        const files = (model.chatFiles[message.id] ?? []).filter((one) => one.key !== message.key)
        return $.set({ ...model, chatFiles: { ...model.chatFiles, [message.id]: files } })
      }
      // Typed into the session's terminal: a bracketed paste, then Enter. The chat shows it once the transcript does.
      // Attached files go with it as their paths on the agent's machine, space-separated
      // after the words as today's throne sends them: Claude Code reads each, and loads an image.
      case "SentChat": {
        if (model.draftTransfers[message.id] || model.chatSending[message.id]) return model
        const key = `chat:${message.id}`
        const files = model.chatFiles[message.id] ?? []
        if (files.some((one) => one.state === "sending")) return model
        const typed = draftOf(model, key)
        const words = typed.trim()
        const paths = files.flatMap((one) => (one.state === "landed" && one.path ? [one.path] : []))
        // A file with no words gets some: Claude Code takes a paste that is one
        // image's path alone as an [Image #1] and drops the Enter that follows,
        // so the photo sat in the prompt unsent.
        const text = [words === "" && paths.length > 0 ? "Attached:" : words, ...paths]
          .filter((part) => part !== "")
          .join(" ")
        const sent = {
          ...model,
          drafts: { ...model.drafts, [key]: "" },
          chatFiles: { ...model.chatFiles, [message.id]: [] },
        }
        if (message.id.startsWith("parked:")) {
          const parked = world.parked.find((one) => parkedAddress(one.id) === message.id)
          if (!parked || text === "") return model
          return $.set(sent).run(
            ResumeParked.make({ id: parked.id, title: parked.title, message: text }),
          )
        }
        const terminal = chatTerminal(world, message.id)
        if (!terminal || text === "") return model
        return $.set({
          ...sent,
          chatSending: { ...model.chatSending, [message.id]: { text, files } },
        }).run(
          // A slash command is the session's own to run, even mid-turn: queued, the
          // mod would hand its words to the model instead.
          isSessionCommand(model, terminal, text)
            ? SendToTerminal.make({
                terminal: terminal.address,
                text,
                chat: message.id,
                restore: typed,
              })
            : chatCommand(world, terminal, text, message.id, typed),
        )
      }
      case "LoadedOmpCatalog":
        // The stream hands the same catalog on every mount: only news redraws.
        return model.ompCatalogs?.[message.machine] === message.catalog
          ? model
          : $.set({
              ...model,
              ompCatalogs: { ...model.ompCatalogs, [message.machine]: message.catalog },
            })
      case "PickedSessionSetting": {
        const terminal = chatTerminal(world, message.id)
        if (!terminal) return model
        const omp = isOmpAgent(terminal)
        const text = sessionSettingCommand(omp, message.setting, message.value)
        if (text === undefined) return model
        // A slash command switches the session, not a message to the model: it
        // goes straight to its prompt, never through the chat queue and the mod.
        return $.run(
          omp
            ? SendToTerminal.make({ terminal: terminal.address, text, chat: null, restore: "" })
            : chatCommand(world, terminal, text, null, ""),
        )
      }
      case "ClickedUnqueue": {
        const terminal = chatTerminal(world, message.id)
        if (!terminal) return model
        return $.run(
          UnqueueFromTerminal.make({
            id: message.id,
            terminal: terminal.address,
            queued: message.queued,
            edit: message.edit,
          }),
        )
      }
      case "UnqueuedChat": {
        // Back in the box, before whatever is being written there now.
        const key = `chat:${message.id}`
        const draft = draftOf(model, key)
        const value = draft.trim() === "" ? message.text : `${message.text}\n\n${draft}`
        return $.set({ ...model, drafts: { ...model.drafts, [key]: value } })
      }
      case "AcceptedChat": {
        const { [message.id]: _, ...chatSending } = model.chatSending
        return $.set({ ...model, chatSending })
      }
      case "NotSentChat": {
        const { [message.id]: pending, ...chatSending } = model.chatSending
        // Refused (a dialog open, the agent gone): the words go back in the box,
        // before anything typed since, so they can be sent once it is clear.
        const key = `chat:${message.id}`
        const draft = draftOf(model, key)
        const value =
          message.text.trim() === ""
            ? draft
            : draft.trim() === ""
              ? message.text
              : `${message.text}\n\n${draft}`
        return $.set(
          notice(
            {
              ...model,
              chatSending,
              drafts: { ...model.drafts, [key]: value },
              chatFiles: {
                ...model.chatFiles,
                [message.id]: [...(pending?.files ?? []), ...(model.chatFiles[message.id] ?? [])],
              },
            },
            message.reason,
            { error: true },
          ),
        )
      }
      case "InterruptedAgent": {
        const terminal = chatTerminal(world, message.id)
        // Whether it works is herdr-core's word; an SDK agent's runner reports it there too.
        if (!terminal || terminal.status?.state !== "working") return model
        return $.run(InterruptTerminal.make({ terminal: terminal.address }))
      }
      case "TickedTranscript": {
        const here = placeOf(model.route)
        if (here.kind === "parked") {
          const address = parkedAddress(here.id)
          const transcript = world.transcripts[address]
          if (transcript?.state === "absent") return model
          return $.run(LoadTranscript.make({ address, after: transcript?.cursor ?? "" }))
        }
        // The agent beside the theme editor, whose chat shows there.
        const beside = agentOnScreen(model) === undefined ? themeAgentOf(model) : undefined
        if (beside) {
          const transcript = world.transcripts[beside.address]
          if (transcript?.state === "absent") return model
          return $.run(
            LoadTranscript.make({ address: beside.address, after: transcript?.cursor ?? "" }),
          )
        }
        const session = botSessionOnScreen(model)
        const terminal = session ?? agentOnScreen(model)
        if (
          !terminal ||
          (session === undefined &&
            (!hasClaudeSession(terminal) || viewOf(model, terminal) !== "chat"))
        )
          return model
        const transcript = world.transcripts[terminal.address]
        if (transcript?.state === "absent") return model
        return $.run(
          LoadTranscript.make({ address: terminal.address, after: transcript?.cursor ?? "" }),
        )
      }
      case "LoadedTranscript": {
        const held = world.transcripts[message.address]
        // A page read from a cursor that has moved on since is a repeat.
        if (held !== undefined && held.cursor !== message.from) return model
        if (held !== undefined && message.records.length === 0 && held.cursor === message.cursor)
          return model
        // A cursor is `<session>:<line>`. Another session (a new conversation in
        // the terminal, or the first read of the right one) starts the chat over.
        const sessionOf = (cursor: string) =>
          cursor.includes(":") ? cursor.slice(0, cursor.indexOf(":")) : null
        const was = held === undefined ? null : sessionOf(held.cursor)
        const now = sessionOf(message.cursor)
        const same = held !== undefined && (was === null || now === null || was === now)
        const cwd = world.terminals.find((one) => one.address === message.address)?.cwd ?? null
        // The same session keeps what was read above (base, a page on its way),
        // so a reply arriving redraws nothing the reader is looking at.
        const { records, events, base } = withNewer(
          same ? held : undefined,
          message.records,
          cwd,
          (ref) => transcriptImageSrc(message.address, ref),
        )
        // A first read (or a new session) is the newest page: it says where earlier ones are.
        const older = same ? (held.older ?? null) : (message.older ?? null)
        return $.set(
          withWorld({
            transcripts: {
              ...world.transcripts,
              [message.address]: {
                ...(same && held.loadingOlder !== undefined
                  ? { loadingOlder: held.loadingOlder }
                  : {}),
                ...(same && held.chained !== undefined ? { chained: held.chained } : {}),
                state: "present",
                records,
                events,
                cursor: message.cursor,
                older,
                ...(base !== 0 ? { base } : {}),
              },
            },
          }),
        )
      }
      case "ScrolledChat": {
        const { [message.address]: _, ...rest } = model.chatAway
        if (!message.away)
          return message.address in model.chatAway ? $.set({ ...model, chatAway: rest }) : model
        if (message.address in model.chatAway) return model
        const events = world.transcripts[message.address]?.events.length ?? 0
        return $.set({ ...model, chatAway: { ...model.chatAway, [message.address]: events } })
      }
      case "SawLastPrompt": {
        const out = model.promptOutOfView[message.address] === true
        if (out === !message.seen) return model
        const { [message.address]: _, ...rest } = model.promptOutOfView
        return $.set({
          ...model,
          promptOutOfView: message.seen
            ? rest
            : { ...model.promptOutOfView, [message.address]: true },
        })
      }
      case "ClickedPinnedPrompt":
        return $.set(model).run(ScrollChatToPrompt.make({ address: message.address }))
      case "ClickedLatest": {
        const { [message.address]: _, ...rest } = model.chatAway
        return $.set({ ...model, chatAway: rest }).run(
          ScrollChatToLatest.make({ address: message.address }),
        )
      }
      case "ReachedChatTop": {
        const held = world.transcripts[message.address]
        if (!held?.older || held.loadingOlder) return model
        return $.set(
          withWorld({
            transcripts: {
              ...world.transcripts,
              [message.address]: { ...held, loadingOlder: true, chained: 0 },
            },
          }),
        ).run(LoadOlderTranscript.make({ address: message.address, before: held.older }))
      }
      case "LoadedOlderTranscript": {
        const held = world.transcripts[message.address]
        // Only the page for where the chat begins now: another read (a new session) moved on.
        if (!held || held.older !== message.before) return model
        const records = [...message.records, ...held.records]
        const cwd = world.terminals.find((one) => one.address === message.address)?.cwd ?? null
        const events = chatOfRecords(records, cwd, (ref) =>
          transcriptImageSrc(message.address, ref),
        )
        // A page that only lengthened the oldest turn's folded work shows nothing new:
        // read on until that turn's start is here (or the file's), at most a dozen pages.
        const chained = (held.chained ?? 0) + 1
        const before = message.older
        const more =
          !message.failed &&
          before !== null &&
          turnsOf(events, true)[0]?.prompt === undefined &&
          chained < 12
        const next = $.set(
          withWorld({
            transcripts: {
              ...world.transcripts,
              [message.address]: {
                ...held,
                records,
                events,
                older: before,
                loadingOlder: more,
                chained,
                base: (held.base ?? 0) + (events.length - held.events.length),
              },
            },
          }),
        )
        return more && before !== null
          ? next.run(LoadOlderTranscript.make({ address: message.address, before }))
          : next
      }
      // The read failed or found no session (none yet, or none at all): said so, never
      // "Nothing said yet", and read again on the next tick.
      case "LostTranscript":
        if (!message.absent && world.transcripts[message.address] === undefined) {
          return $.set(
            withWorld({
              transcripts: {
                ...world.transcripts,
                [message.address]: { state: "unknown", records: [], events: [], cursor: "" },
              },
            }),
          )
        }
        return message.absent
          ? $.set(
              withWorld({
                transcripts: {
                  ...world.transcripts,
                  [message.address]: { state: "absent", records: [], events: [], cursor: "" },
                },
              }),
            )
          : model

      // A page's pane: its tabs, the way they sit, the divider.
      case "ClickedNewTerminal":
        return newTerminal(message.page)
      case "PressedNewTerminal": {
        // A phone has no terminal to start one beside.
        const page = model.narrow ? undefined : panePage(model)
        return page === undefined ? model : newTerminal(page)
      }
      case "ClosedChild":
        return closeChild(message.address)
      case "OpenedLibraryPage": {
        const { stored, open } = message
        const owner = libraryPageRoute(model, stored.page)
        if (owner === null) return model
        const tab = pageTab(stored.id)
        if (open) {
          const { next, kept } = showTab(model, stored.page, tab)
          return $.set(next).run(savePane(stored.page, kept)).run(go(owner))
        }
        // Its tab had closed: throne puts it back in the pane as it kept it, and
        // this page shows it now, as open_page's tab, at the time throne keeps.
        const { next } = showTab(model, stored.page, tab, {
          pages: {
            ...model.panes[stored.page]?.pages,
            [stored.id]:
              stored.url !== undefined
                ? { url: stored.url, title: stored.title, openedAt: stored.openedAt }
                : {
                    path: stored.path ?? "",
                    ...(stored.host === undefined ? {} : { host: stored.host }),
                    title: stored.title,
                    openedAt: stored.openedAt,
                  },
          },
        })
        return $.set(next).run(
          ReopenLibraryPage.make({ page: stored.page, id: stored.id, to: href(owner) }),
        )
      }
      case "PickedPaneTab": {
        if (message.tab === null) return $.set(withPane(model, message.page, { phone: "agent" }))
        const change = { selected: message.tab }
        const picked = $.set(
          withPane(model, message.page, {
            ...change,
            back: undefined,
            ...(model.narrow ? { phone: "side" as const } : {}),
          }),
        ).run(savePane(message.page, change))
        // A terminal's tab takes the keys, as its rail row does (OpenedChild): the
        // click leaves them on the tab's button, or in Safari wherever they were.
        const address = addressOf(message.tab)
        return address === null || model.narrow
          ? picked
          : picked.run(FocusLanding.make({ key: message.page, pane: address }))
      }
      case "ClosedPaneTab": {
        const address = addressOf(message.tab)
        if (address !== null) return closeChild(address)
        // Its Files are always there, its Asks while any are open.
        if (isView(message.tab)) return model
        const { next, kept } = closeTab(model, message.page, message.tab)
        return $.set(next).run(savePane(message.page, kept))
      }
      case "TurnedPane":
        return turn(message.page, message.orientation)
      case "PressedTurnPane": {
        const page = model.narrow ? undefined : panePage(model)
        if (page === undefined) return model
        return turn(page, horizontalOf(model.panes[page], model.atLeast1024) ? "below" : "beside")
      }
      case "ToggledPaneExpand": {
        const current = model.panes[message.page]?.expanded
        return $.set(
          withPane(model, message.page, {
            expanded: current === "side" ? undefined : "side",
          }),
        )
      }
      // A tab dragged along the bar: where it would land, then moved there.
      case "DraggedPaneTab": {
        const at = model.tabDrop
        if (at?.page === message.page && at.onto === message.onto && at.after === message.after)
          return model
        return $.set({
          ...model,
          tabDrop: { page: message.page, onto: message.onto, after: message.after },
        })
      }
      case "LeftPaneTab":
        return model.tabDrop?.page === message.page && model.tabDrop.onto === message.onto
          ? $.set({ ...model, tabDrop: null })
          : model
      case "EndedPaneTabDrag":
        return model.tabDrop === null ? model : $.set({ ...model, tabDrop: null })
      case "DroppedPaneTab": {
        const tabs = paneTabs(model, message.page)
        const moved = movedTab(tabs, message.tab, message.onto, message.after)
        const settled = { ...model, tabDrop: null }
        if (moved === tabs) return $.set(settled)
        return $.set(withPane(settled, message.page, { tabs: moved })).run(
          savePane(message.page, { tabs: moved }),
        )
      }
      case "RestoredPane":
        return $.set(withPane(model, message.page, { expanded: undefined }))
      case "FocusedPane":
        return model.focusedPane === message.address
          ? model
          : $.set({ ...model, focusedPane: message.address })
      case "PressedExpand": {
        const page = model.narrow ? undefined : panePage(model)
        if (page === undefined) return model
        if (model.panes[page]?.expanded !== undefined)
          return $.set(withPane(model, page, { expanded: undefined }))
        // The side area fills the pane when the keys are in one of its terminals;
        // from the agent, the side area is put away (or shown again).
        const host = hostOf(world, page)
        const focused = model.focusedPane
        const inSide =
          host !== undefined &&
          focused !== null &&
          childrenOf(world, host.address).some((kid) => kid.address === focused)
        return inSide && paneShown(model, page)
          ? $.set(withPane(model, page, { expanded: "side" }))
          : togglePane(page)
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
        return $.set(withPane(model, drag.id, { size: clampShare(share) }))
      }
      case "EndedDrag": {
        const drag = model.drag
        if (drag === null) return model
        const size = model.panes[drag.id]?.size
        const ended = $.set({ ...model, drag: null })
        return size === undefined ? ended : ended.run(savePane(drag.id, { size }))
      }
      case "NudgedSplit": {
        const size = clampShare((model.panes[message.id]?.size ?? paneShare.initial) + message.by)
        return $.set(withPane(model, message.id, { size })).run(savePane(message.id, { size }))
      }
      case "ResetPaneSize":
        return $.set(withPane(model, message.page, { size: undefined })).run(
          savePane(message.page, { size: undefined }),
        )
      case "OpenedChild": {
        // The row's link goes to the parent's page; this shows the child there, and the keys in it.
        const host = hostOf(world, message.id)
        if (
          !host ||
          !childrenOf(world, host.address).some((kid) => kid.address === message.address)
        )
          return model
        const page = pageOf(host)
        const { next, kept } = showTab(model, page, terminalTab(message.address))
        const run = $.set(next).run(savePane(page, kept))
        return model.narrow
          ? run
          : run.run(FocusLanding.make({ key: message.id, pane: message.address }))
      }
      case "UpdatedDraft":
        return $.set({ ...model, drafts: { ...model.drafts, [message.key]: message.value } })
      case "PastedAnswerFile": {
        const { key, event } = message
        const files = draftFilesOf(model, key)
        if (event.phase === "landed") {
          const landed = files.map((one) =>
            one.id === event.id ? { ...one, path: event.path } : one,
          )
          return $.set({ ...model, draftFiles: { ...model.draftFiles, [key]: landed } })
        }
        const next =
          event.phase === "sending"
            ? addFiles(draftOf(model, key), files, event)
            : dropFile(draftOf(model, key), files, event.id)
        const updated = {
          ...model,
          drafts: { ...model.drafts, [key]: next.text },
          draftFiles: { ...model.draftFiles, [key]: next.files },
        }
        return $.set(
          event.phase === "failed"
            ? notice(updated, `Not attached: ${event.reason}`, { error: true })
            : updated,
        )
      }
      case "ToggledDiff": {
        const open = model.diffsOpen[message.id] ?? []
        return $.set({
          ...model,
          diffsOpen: {
            ...model.diffsOpen,
            [message.id]: open.includes(message.path)
              ? open.filter((one) => one !== message.path)
              : [...open, message.path],
          },
        })
      }
      case "SetDiffsOpen":
        return $.set({ ...model, diffsOpen: { ...model.diffsOpen, [message.id]: message.paths } })
      case "ToggledQuiet":
        return $.set({ ...model, quietOpen: !model.quietOpen })
      case "ToggledDoneAll":
        return $.set({ ...model, doneAll: !model.doneAll })
      case "ClickedReopenAsk":
        return reopenAsk(model, message.id)

      // Bots and chat.
      case "AnsweredAsk":
        return answerAsk(message.ask, message.option, null)
      case "SentAskReply": {
        const key = `ask:${message.ask}`
        const draft = resolveFiles(draftOf(model, key).trim(), draftFilesOf(model, key))
        if (draft.waiting) return $.set(stillSending(model))
        return draft.text === "" ? model : answerAsk(message.ask, null, draft.text)
      }
      case "SettledAsk": {
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(([id]) => id !== message.ask.id),
        )
        return $.set({ ...withWorld(asksWith(message.ask, 0)), answeredAsks })
      }
      case "FailedAsk": {
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(([id]) => id !== message.ask),
        )
        return $.set(
          notice({ ...model, answeredAsks }, `Not sent: ${message.reason}`, { error: true }),
        )
      }
      case "PickedAskOption": {
        const key = `ask:${message.ask}`
        const held = model.picks[key] ?? []
        // The card sends what it shows: a pick takes the place of words typed for that question.
        return $.set({
          ...model,
          picks: { ...model.picks, [key]: held[0] === message.option ? [] : [message.option] },
          drafts: { ...model.drafts, [key]: "" },
          draftFiles: { ...model.draftFiles, [key]: [] },
        })
      }
      case "SubmittedAskGroup":
        return answerGroup(message.lead)
      case "SettledAsks": {
        const settled = new Set(message.asks.map((one) => one.id))
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(([id]) => !settled.has(id)),
        )
        const keys = message.asks.map((one) => `ask:${one.id}`)
        const none = Object.fromEntries(keys.map((key) => [key, [] as ReadonlyArray<never>]))
        let next = { ...world, askRev: world.askRev + 1 }
        for (const ask of message.asks) {
          next = {
            ...next,
            asks: withAsk(next.asks, ask, 0),
            closedAsks: withClosedAsk(next.closedAsks, ask),
          }
        }
        return $.set({
          ...model,
          world: next,
          answeredAsks,
          drafts: { ...model.drafts, ...Object.fromEntries(keys.map((key) => [key, ""])) },
          draftFiles: { ...model.draftFiles, ...none },
          picks: { ...model.picks, ...none },
        })
      }
      case "FailedAsks": {
        const failed = new Set(message.asks)
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(([id]) => !failed.has(id)),
        )
        return $.set(
          notice({ ...model, answeredAsks }, `Not sent: ${message.reason}`, { error: true }),
        )
      }
      case "DroppedAsk":
        return dropAsk(message.ask)
      case "SettledDrop": {
        // The rest of a dialog went with it: its questions are dropped too, or come back on Undo.
        const dialog = dialogIds(message.ask)
        const answeredAsks = Object.fromEntries(
          Object.entries(model.answeredAsks).filter(
            ([id]) => id !== message.ask.id && !dialog.has(id),
          ),
        )
        const until =
          message.ask.reopen_until === undefined ? Number.NaN : Date.parse(message.ask.reopen_until)
        // Its questions were dropped with it: shown so at once, not open until their own events come.
        let next: World = { ...world, ...asksWith(message.ask, 0) }
        for (const one of world.asks) {
          if (one.id === message.ask.id || !dialog.has(one.id) || one.state !== "open") continue
          const dropped: Ask = {
            ...one,
            state: "dropped",
            ...(message.ask.reopen_until ? { reopen_until: message.ask.reopen_until } : {}),
          }
          next = {
            ...next,
            asks: withAsk(next.asks, dropped, 0),
            closedAsks: withClosedAsk(next.closedAsks, dropped),
          }
        }
        return $.set({
          ...model,
          world: next,
          answeredAsks,
          lastDrop: Number.isNaN(until) ? model.lastDrop : { ask: message.ask.id, until },
        })
      }
      case "PressedUndoDrop": {
        const last = model.lastDrop
        if (last === null || last.until <= Date.now()) return $.set({ ...model, lastDrop: null })
        return reopenAsk(model, last.ask)
      }
      case "PressedDrop": {
        const all = waiting(shownWorld(model))
        const one = all[Math.min(model.focusCard, all.length - 1)]
        return one?.kind === "ask"
          ? dropAsk(one.ask.id)
          : one?.kind === "bot"
            ? dismissBot(one.bot.name)
            : model
      }
      case "ClickedStartBot":
        return bot(message.name, "start")
      case "ClickedStopBot":
        return bot(message.name, "stop")
      case "ClickedRestartBot":
        return bot(message.name, "restart")
      case "DismissedBotAlert":
        return dismissBot(message.name)
      case "ChangedBot":
        return $.run(LoadBots.make())
      case "PressedForkBot":
        return forkBot(model, message.name)
      case "AskedDeleteBot":
        return askDelete(message.name)
      case "CancelledDeleteBot":
        // Stopping a running bot takes seconds: the dialog stays, saying so, until throne answers.
        return model.deletingBot?.busy === true ? model : $.set({ ...model, deletingBot: null })
      case "ConfirmedDeleteBot":
        return model.deletingBot === null ||
          model.deletingBot.busy ||
          model.deletingBot.name !== message.name
          ? model
          : $.set({ ...model, deletingBot: { name: message.name, busy: true, error: null } }).run(
              DeleteBot.make({ name: message.name }),
            )
      case "DeletedBot": {
        if (message.reason !== null)
          // Refused: the dialog stays open, with why, to be read and tried again.
          return $.set({
            ...model,
            deletingBot: { name: message.name, busy: false, error: message.reason },
          })
        const gone = { ...model, deletingBot: null }
        const place = placeOf(model.route)
        // Its page is gone with it: to Bots. Anywhere else stays where it is.
        const leave = place.kind === "bot" && place.name === message.name
        const next = $.set(
          notice(
            {
              ...gone,
              world: { ...world, bots: world.bots.filter((one) => one.name !== message.name) },
            },
            `Deleted ${message.name}; its folder stays`,
          ),
        ).run(LoadBots.make())
        return leave ? next.run(go(botsRoute)) : next
      }

      // The pins' order: a drag on a pinned row, or Alt+↑/↓ on it.
      case "PressedPinRow": {
        const shown = pinnedOf(world, model.pins).map((one) => one.key)
        if (!shown.includes(message.key)) return model
        return $.set({
          ...model,
          pinDrag: {
            name: message.key,
            startY: message.y,
            y: message.y,
            active: false,
            rows: [],
          },
        }).run(
          ...shown.map((key) =>
            HtmlCommand.measure(pinLink.at(key), (rect) =>
              rect._tag === "Some"
                ? AppMessage.MeasuredPinRow({
                    key,
                    top: rect.value.top,
                    height: rect.value.height,
                  })
                : Component.noop,
            ),
          ),
        )
      }
      case "MeasuredPinRow": {
        const drag = model.pinDrag
        if (drag === null) return model
        const rows = [
          ...drag.rows.filter((row) => row.name !== message.key),
          { name: message.key, top: message.top, height: message.height },
        ]
        return $.set({ ...model, pinDrag: { ...drag, rows } })
      }
      case "MovedPinDrag": {
        const drag = model.pinDrag
        if (drag === null) return model
        const active = drag.active || Math.abs(message.y - drag.startY) >= dragThreshold
        return $.set({ ...model, pinDrag: { ...drag, y: message.y, active } })
      }
      case "ReleasedPinDrag": {
        const drag = model.pinDrag
        if (drag === null) return model
        // The order of the pins on screen; any pin of something not there keeps its place after.
        const shown = pinnedOf(world, model.pins).map((one) => one.key)
        const drop = drag.active ? dropOf(shown, drag) : null
        return drop === null
          ? $.set({ ...model, pinDrag: null })
          : reorderPins({ ...model, pinDrag: null }, [
              ...drop.order,
              ...model.pins.filter((one) => !shown.includes(one)),
            ])
      }
      case "CancelledPinDrag":
        return model.pinDrag === null ? model : $.set({ ...model, pinDrag: null })
      case "MovedPin": {
        const shown = pinnedOf(world, model.pins).map((one) => one.key)
        const order = movedBy(shown, message.key, message.by)
        if (order === shown) return model
        return reorderPins(model, [
          ...order,
          ...model.pins.filter((one) => !shown.includes(one)),
        ]).run(HtmlCommand.focus(pinLink.at(message.key), () => Component.noop))
      }

      // Appearance and themes.
      case "PickedMode":
        return restyle({ ...model, appearance: { ...model.appearance, mode: message.mode } })
      case "CycledMode": {
        // From System, first to the opposite of what System shows now, so a
        // click always changes the screen; then the other; then System again.
        const shown = model.systemDark ? "dark" : "light"
        const opposite = shown === "dark" ? "light" : "dark"
        const current = model.appearance.mode
        const mode =
          current === "system" ? opposite : current === opposite ? shown : ("system" as const)
        return restyle(
          notice(
            { ...model, appearance: { ...model.appearance, mode } },
            `Appearance: ${mode === "system" ? "System" : mode === "light" ? "Light" : "Dark"}`,
          ),
        )
      }
      case "PickedSchemeTheme":
        return restyle({
          ...model,
          appearance:
            message.scheme === "light"
              ? { ...model.appearance, light: message.id }
              : { ...model.appearance, dark: message.id },
        })
      case "ChangedSystemDark":
        return refreshTheme({ ...model, systemDark: message.dark })
      case "ChangedText": {
        // Kept only within the server's ranges (domain/text.ts specs), and fonts from the list.
        const spec: Record<string, { min: number; max: number }> =
          message.part === "chat" ? chatSpec : terminalSpec
        const fonts: ReadonlyArray<string> =
          message.part === "chat" ? ChatFont.literals : TerminalFont.literals
        const ok =
          message.key === "font"
            ? typeof message.value === "string" && fonts.includes(message.value)
            : typeof message.value === "number" &&
              spec[message.key] !== undefined &&
              message.value >= spec[message.key]!.min &&
              message.value <= spec[message.key]!.max
        if (!ok) return model
        const text = model.appearance.text ?? {}
        return restyle({
          ...model,
          appearance: {
            ...model.appearance,
            text: {
              ...text,
              [message.part]: { ...text[message.part], [message.key]: message.value },
            },
          },
        })
      }
      case "ResetText": {
        const { [message.part]: _dropped, ...text } = model.appearance.text ?? {}
        return restyle({ ...model, appearance: { ...model.appearance, text } })
      }
      case "ToggledWholeBackdrop":
        return restyle({
          ...model,
          appearance: { ...model.appearance, whole: model.appearance.whole === false },
        })
      case "ToggledBackdropMotion":
        return restyle({
          ...model,
          appearance: { ...model.appearance, motion: model.appearance.motion === false },
        })
      case "ToggledGlass":
        return restyle({
          ...model,
          appearance: { ...model.appearance, glass: model.appearance.glass === false },
        })
      case "ToggledCodexUsage": {
        const { codexUsage: was, ...rest } = model.appearance
        const next = { ...model, appearance: was === true ? rest : { ...rest, codexUsage: true } }
        return next.appearanceStored === "present"
          ? $.set(next).run(
              SaveAppearanceThenUsage.make({
                appearance: next.appearance,
                themes: next.customThemes,
              }),
            )
          : $.set(next)
      }
      case "ClickedRecordShortcut":
        return $.set({ ...model, recordingShortcut: message.id })
      case "ChangedShortcut": {
        const { keys: chosen = {}, ...rest } = model.appearance
        const { next, taken } = withShortcut(message.id as ShortcutId, message.keys, chosen)
        const set = {
          ...model,
          recordingShortcut: null,
          appearance: Object.keys(next).length === 0 ? rest : { ...rest, keys: next },
        }
        return restyle(
          taken.length === 0
            ? set
            : notice(set, `${taken.map((one) => one.title).join(", ")} now has no key.`),
        )
      }
      case "PickedSendKey": {
        const { send: _was, ...rest } = model.appearance
        return restyle({
          ...model,
          appearance: message.send === "mod-enter" ? { ...rest, send: "mod-enter" } : rest,
        })
      }
      case "PickedClaudeTheme": {
        const { claude: _was, ...rest } = model.appearance
        return restyle({
          ...model,
          appearance: message.choice === "launch" ? { ...rest, claude: "launch" } : rest,
        })
      }
      case "PickedTexture":
      case "PickedBackdrop":
      case "ChangedSurface":
      case "ChangedDim": {
        const theme = themeById(model, message.id)
        const prefs = prefsOf(model, theme)
        const changed =
          message._tag === "PickedTexture"
            ? { ...prefs, texture: message.texture }
            : message._tag === "PickedBackdrop"
              ? { ...prefs, backdrop: message.backdrop }
              : message._tag === "ChangedSurface"
                ? { ...prefs, surface: Math.min(1, Math.max(0, message.surface)) }
                : { ...prefs, dim: Math.min(0.95, Math.max(0, message.dim)) }
        return restyle({
          ...model,
          appearance: {
            ...model.appearance,
            prefs: { ...model.appearance.prefs, [message.id]: changed },
          },
        })
      }
      case "EditedThemeColour": {
        if (!/^#[0-9a-f]{6}$/i.test(message.value)) return model
        const value = message.value.toLowerCase()
        return editTheme(message.id, (theme) =>
          message.part === "ui"
            ? { ...theme, ui: { ...theme.ui, [message.key]: value } }
            : message.part === "ansi"
              ? { ...theme, ansi: { ...theme.ansi, [message.key]: value } }
              : {
                  ...theme,
                  claude: {
                    ...theme.claude,
                    overrides: { ...theme.claude?.overrides, [message.key]: value },
                  },
                },
        )
      }
      case "ResetThemeColour":
        return editTheme(message.id, (theme) => {
          if (message.part === "ui") {
            const { [message.key as "diffAdded"]: _gone, ...ui } = theme.ui
            return { ...theme, ui: ui as ThemeDef["ui"] }
          }
          const { [message.key]: _gone, ...overrides } = theme.claude?.overrides ?? {}
          const { overrides: _was, ...claude } = theme.claude ?? {}
          const next = Object.keys(overrides).length > 0 ? { ...claude, overrides } : claude
          const { claude: _old, ...rest } = theme
          return Object.keys(next).length > 0 ? { ...rest, claude: next } : rest
        })
      case "PickedClaudeColours":
        return editTheme(message.id, (theme) => {
          const { colors: _was, ...claude } = theme.claude ?? {}
          const next = message.colors === "ansi" ? { ...claude, colors: "ansi" as const } : claude
          const { claude: _old, ...rest } = theme
          return Object.keys(next).length > 0 ? { ...rest, claude: next } : rest
        })
      case "ChangedThemeScheme": {
        const theme = model.customThemes.find((one) => one.id === message.id)
        if (!theme || theme.scheme === message.scheme) return model
        // A scheme that used it falls back to throne's own, as a deleted theme's does.
        const a = model.appearance
        return editTheme(message.id, (one) => ({ ...one, scheme: message.scheme }), {
          appearance: {
            ...a,
            light: a.light === message.id ? "ocai" : a.light,
            dark: a.dark === message.id ? "execution-associates" : a.dark,
          },
        })
      }
      case "GeneratedPalette":
        return editTheme(message.id, (theme) => ({
          ...theme,
          ...paletteFrom(theme.scheme, message.accent),
        }))
      case "FixedThemeContrast":
        return editTheme(message.id, (theme) => {
          const key = message.key as keyof ThemeDef["ui"]
          const needs = key === "text" ? 7 : key === "subtext0" ? 4.75 : 4.5
          const now = theme.ui[key]
          return now === undefined
            ? theme
            : { ...theme, ui: { ...theme.ui, [key]: fixContrast(now, theme.ui.panelBg, needs) } }
        })
      case "CopiedAnsiFromUi":
        return editTheme(message.id, (theme) => ({ ...theme, ansi: ansiFromUi(theme) }))
      case "EditedThemeFont":
        return editTheme(message.id, (theme) => ({
          ...theme,
          fonts: {
            ...theme.fonts,
            [message.key]:
              message.value.trim() === "" ? throneThemeFonts[message.key] : message.value,
          },
        }))
      case "EditedThemeTerminal":
        return editTheme(message.id, (theme) => {
          const { [message.key as "size"]: _gone, ...terminal } = theme.terminal ?? {}
          const raw = message.value.trim()
          const number = Number(raw)
          const words = ["font", "cursorStyle", "cursor", "selection"]
          const next =
            raw === ""
              ? terminal
              : words.includes(message.key)
                ? { ...terminal, [message.key]: raw }
                : message.key === "boldIsBright"
                  ? { ...terminal, boldIsBright: raw === "true" }
                  : Number.isFinite(number)
                    ? { ...terminal, [message.key]: number }
                    : (theme.terminal ?? {})
          const { terminal: _old, ...rest } = theme
          return Object.keys(next).length > 0 ? { ...rest, terminal: next } : rest
        })
      case "EditedThemeShape":
        return editTheme(message.id, (theme) => {
          const { [message.key as "controls"]: _gone, ...shape } = theme.shape ?? {}
          const raw = message.value.trim()
          const number = Number(raw)
          const words = ["chips", "shadow", "density"]
          const next =
            raw === ""
              ? shape
              : words.includes(message.key)
                ? { ...shape, [message.key]: raw }
                : Number.isFinite(number)
                  ? { ...shape, [message.key]: number }
                  : (theme.shape ?? {})
          const { shape: _old, ...rest } = theme
          return Object.keys(next).length > 0
            ? { ...rest, shape: next as ThemeDef["shape"] & object }
            : rest
        })
      case "PickedThemeTexture":
        return editTheme(message.id, (theme) => ({ ...theme, texture: message.texture }))
      case "PickedThemeWallpapers":
        return editTheme(message.id, (theme) => {
          const { wallpapersFrom: _was, ...rest } = theme
          const from = builtInThemes.find((one) => one.id === message.from)
          return message.from === "none" || !from
            ? { ...rest, wallpapers: [], backdrop: "none" }
            : {
                ...rest,
                wallpapersFrom: message.from,
                wallpapers: from.wallpapers,
                backdrop: from.backdrop,
              }
        })
      case "RevertedTheme": {
        const original = model.themeOriginal
        if (!original || original.id !== message.id) return model
        return editTheme(message.id, () => original)
      }
      case "RevertedThemeTo": {
        const step = model.themeHistory[message.index]
        if (!step || model.editingTheme !== step.theme.id) return model
        return editTheme(step.theme.id, () => step.theme)
      }
      case "ThemesChanged": {
        // A theme the folder has that this page does not, or has otherwise:
        // taken, unless it is this page's own save coming back.
        let history = model.themeHistory
        const mine = new Set(model.themeEchoes)
        const changed = new Map<string, ThemeDef>()
        for (const theme of message.themes) {
          if (builtInThemes.some((one) => one.id === theme.id)) continue
          const here = model.customThemes.find((one) => one.id === theme.id)
          const key = themeKey(theme)
          if (here && themeKey(here) === key) continue
          if (mine.has(key)) continue
          // The page's own per-theme choices (backdrop, dim) stay as they are.
          changed.set(theme.id, here ? { ...theme, backdrop: here.backdrop, dim: here.dim } : theme)
          if (theme.id === model.editingTheme && here) {
            history = [
              ...history,
              {
                who: "outside" as const,
                label: changeSummary(here, theme),
                at: Date.now(),
                theme: changed.get(theme.id)!,
              },
            ].slice(-60)
          }
        }
        if (changed.size === 0 && message.themeProblems.length === model.themeProblems.length)
          return model
        const next: AppModel = {
          ...model,
          customThemes: [
            ...model.customThemes.map((one) => changed.get(one.id) ?? one),
            ...[...changed.values()].filter(
              (one) => !model.customThemes.some((here) => here.id === one.id),
            ),
          ],
          themeProblems: message.themeProblems,
          themeHistory: history,
        }
        return refreshTheme(next)
      }
      case "OpenedThemeEditor": {
        // Throne's own themes open too, on their General tab: their backdrop and texture are the person's.
        const theme = allThemes(model).find((one) => one.id === message.id)
        if (!theme) return model
        return $.set({
          ...model,
          themeCard: theme.id,
          editingTheme: theme.id,
          themeOriginal: theme,
          themeEditorTab: theme.builtIn ? "general" : "interface",
          // An agent already at this theme's side: back to working with it.
          themeEditorMode: model.world.terminals.some(
            (one) => one.live && one.title === themeAgentTitle(theme.id),
          )
            ? "agent"
            : "hand",
          themeHistory: [{ who: "you", label: "Opened", at: Date.now(), theme }],
        })
      }
      case "CreatedTheme": {
        const from = activeTheme(model)
        const taken = allThemes(model).map((theme) => theme.id)
        let n = 1
        while (taken.includes(n === 1 ? "my-theme" : `my-theme-${n}`)) n += 1
        const id = n === 1 ? "my-theme" : `my-theme-${n}`
        const made: ThemeDef = {
          id,
          name: n === 1 ? "My theme" : `My theme ${n}`,
          scheme: from.scheme,
          ...paletteFrom(from.scheme, from.ui.accent),
          fonts: { ...throneThemeFonts },
          texture: "subtle",
          backdrop: "none",
          dim: 0.7,
          wallpapers: [],
          builtIn: false,
        }
        return restyle({
          ...model,
          customThemes: [...model.customThemes, made],
          themeCard: id,
          editingTheme: id,
          themeOriginal: made,
          themeEditorTab: "interface",
          themeHistory: [{ who: "you", label: "Made", at: Date.now(), theme: made }],
          themeEchoes: [...model.themeEchoes, themeKey(made)].slice(-40),
        })
      }
      case "ChangedThemePreview":
        return $.set({
          ...model,
          themePreview: {
            screen: message.screen ?? model.themePreview.screen,
            device: message.device ?? model.themePreview.device,
            compare: message.compare ?? model.themePreview.compare,
            side: message.side ?? model.themePreview.side,
          },
        })
      case "PickedInPreview": {
        const theme = model.customThemes.find((one) => one.id === message.id)
        if (!theme) return model
        return $.run(
          PickThemeColour.make({
            x: message.x,
            y: message.y,
            // On the terminal's screen its own colours win a tie, on Claude Code's Claude Code's.
            roles: JSON.stringify(
              [...pickableRoles(theme)].sort(
                (a, b) =>
                  Number(b.part === preferred(model.themePreview.screen)) -
                  Number(a.part === preferred(model.themePreview.screen)),
              ),
            ),
          }),
        )
      }
      case "PickedThemeRole":
        return $.set({
          ...model,
          themeEditorTab:
            message.part === "ui" ? "interface" : message.part === "ansi" ? "terminal" : "claude",
        }).run(FocusThemeField.make({ id: `swatch-${message.part}-${message.key}` }))
      case "StartedThemeAgent": {
        const theme = model.customThemes.find((one) => one.id === message.id)
        // One at a time: a new one only once the last is gone (archived, closed) and none is starting.
        if (
          !theme ||
          themeAgentOf(model) !== undefined ||
          model.themeAgents[theme.id] === "starting"
        )
          return model
        return $.set({
          ...model,
          themeAgents: { ...model.themeAgents, [theme.id]: "starting" },
          themePreview: { ...model.themePreview, side: "agent" },
          themeEditorMode: "agent",
        }).run(
          StartThemeAgent.make({
            id: theme.id,
            title: themeAgentTitle(theme.id),
            prompt: themeAgentPrompt(theme),
            scheme: activeTheme(model).scheme,
          }),
        )
      }
      case "ThemeAgentStarted": {
        const { [message.id]: _was, ...agents } = model.themeAgents
        return message.address === null
          ? $.set(
              notice(
                { ...model, themeAgents: agents, themeEditorMode: "hand" },
                `The agent did not start: ${message.reason ?? "no reason given"}`,
              ),
            )
          : $.set({ ...model, themeAgents: { ...agents, [message.id]: message.address } })
      }
      case "MentionedThemeField": {
        const agent = themeAgentOf(model)
        if (!agent) return model
        const key = `chat:${idOf(agent)}`
        const draft = draftOf(model, key)
        const mention = `@${message.path}`
        return $.set({
          ...model,
          drafts: {
            ...model.drafts,
            [key]: draft === "" ? `${mention} ` : `${draft.replace(/\s*$/, "")} ${mention} `,
          },
        })
      }
      case "PickedThemeEditorMode":
        return $.set({ ...model, themeEditorMode: message.mode })
      case "PickedEditorTab":
        return $.set({ ...model, themeEditorTab: message.tab })
      case "DeletedTheme": {
        // A built-in cannot go; a scheme that used the deleted one falls back to its default.
        if (builtInThemes.some((theme) => theme.id === message.id)) return model
        const a = model.appearance
        // Its file goes as the appearance saves; a save never deletes one.
        const gone = model.customThemes.find((theme) => theme.id === message.id)
        const deleted = gone !== undefined
        const base: AppModel = {
          ...model,
          customThemes: model.customThemes.filter((theme) => theme.id !== message.id),
          appearance: {
            ...a,
            light: a.light === message.id ? "ocai" : a.light,
            dark: a.dark === message.id ? "execution-associates" : a.dark,
          },
          themeCard: model.themeCard === message.id ? "execution-associates" : model.themeCard,
          editingTheme: model.editingTheme === message.id ? null : model.editingTheme,
          themeOriginal: model.editingTheme === message.id ? null : model.themeOriginal,
        }
        // Its Undo writes the file back: a slip in a menu costs nothing.
        const step = restyle(
          gone
            ? notice(base, `Deleted ${gone.name}.`, {
                restoreTheme: { theme: gone, light: a.light, dark: a.dark },
              })
            : base,
        )
        return deleted ? step.run(DeleteThemeFile.make({ id: message.id })) : step
      }
      case "TexturesDrawn": {
        // Older images are let go; a draw that was overtaken is dropped.
        if (message.key !== textureKey(model)) {
          for (const url of [message.glow, message.grain]) if (url) URL.revokeObjectURL(url)
          return model
        }
        for (const url of [model.fx.glow, model.fx.grain]) if (url) URL.revokeObjectURL(url)
        return $.set({
          ...model,
          fx: { key: message.key, glow: message.glow, grain: message.grain },
        })
      }
      // A card's click puts that theme in use for its scheme. A mode fixed to the
      // other scheme follows it, so the click changes the screen; System stays
      // System, and the notice says when the theme shows.
      case "SelectedThemeCard": {
        const theme = themeById(model, message.id)
        const scheme = theme.scheme
        const a = model.appearance
        const mode = a.mode !== "system" && a.mode !== scheme ? scheme : a.mode
        const appearance =
          scheme === "light" ? { ...a, light: theme.id, mode } : { ...a, dark: theme.id, mode }
        const shown = mode === "system" ? (model.systemDark ? "dark" : "light") : mode
        const next = { ...model, themeCard: theme.id, appearance }
        return restyle(
          notice(
            next,
            shown === scheme
              ? `${theme.name} is in use.`
              : `${theme.name} is in use whenever this device is ${scheme}.`,
          ),
        )
      }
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
        return restyle({
          ...model,
          customThemes: [...model.customThemes, copy],
          themeCard: id,
          editingTheme: id,
          themeOriginal: copy,
          themeEditorTab: "interface",
          themeHistory: [{ who: "you", label: "Copied", at: Date.now(), theme: copy }],
          themeEchoes: [...model.themeEchoes, themeKey(copy)].slice(-40),
        })
      }
      case "RenamedTheme":
        return editTheme(message.id, (theme) => ({ ...theme, name: message.name }))
      case "ClosedThemeEditor":
        return $.set({ ...model, editingTheme: null, themeOriginal: null, themeHistory: [] })
      case "CopiedTheme": {
        const origin = globalThis.location?.origin ?? ""
        if (message.what === "schema")
          return $.run(
            CopyText.make({
              text: JSON.stringify(themeJsonSchema(origin), null, 2),
              done: "Copied the theme schema. Hand it to an agent to write a theme.",
              fallback:
                "The clipboard is not available here: open Theme schema and copy it from there.",
            }),
          )
        const theme = allThemes(model).find((one) => one.id === message.id)
        if (!theme) return model
        return $.run(
          CopyText.make({
            text: exportTheme(theme, `${origin}${themeSchemaPath}`),
            done: `Copied ${theme.name} as JSON.`,
            fallback:
              "The clipboard is not available here: open Theme JSON and copy it from there.",
          }),
        )
      }
      case "ImportedTheme":
      case "LaterThemeFileRead": {
        const text = message._tag === "ImportedTheme" ? draftOf(model, "import") : message.text
        const parsed = parseTheme(
          text,
          allThemes(model).map((theme) => theme.id),
        )
        if (!parsed.ok) {
          return $.set({
            ...model,
            importProblems: parsed.problems,
            drafts: { ...model.drafts, import: text },
          })
        }
        return restyle(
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
    }
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    Subscription.make("clock", "1 second", (every) =>
      Stream.tick(every).pipe(Stream.map(() => AppMessage.Ticked({ now: Date.now() }))),
    ),
    Subscription.make("plan-revision", "live", () =>
      planRevisions.pipe(Stream.map((revision) => AppMessage.ChangedPlanRevision({ revision }))),
    ),
    Subscription.make("fleet", "live", () =>
      fleetChanges.pipe(
        Stream.map((fleet) =>
          fleet === null ? AppMessage.LostFleet() : AppMessage.ChangedFleet({ fleet }),
        ),
      ),
    ),
    // So a card dismissed on another device goes away here too.
    model.visible &&
      Subscription.make("reads", readsEvery, (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => AppMessage.TickedReads()),
        ),
      ),
    model.world.chat === "present" &&
      Subscription.make("asks", "live", () =>
        chatEvents.pipe(
          Stream.map((event) =>
            event.type === "ask"
              ? AppMessage.ChangedAsk({ ask: event.ask, now: Date.now() })
              : event.type === "hello"
                ? AppMessage.OpenedChatStream()
                : null,
          ),
          Stream.filter((one) => one !== null),
        ),
      ),
    HtmlSubscription.onVisibility((visible) => AppMessage.ChangedVisibility({ visible })),
    // Files agents ask to show (open_file).
    Subscription.make("open-file", "live", () => openFileAsks),
    Subscription.make("themes", "live", () => themeChanges),
    Subscription.make("send-key", model.appearance.send ?? "enter", (send) => keepSendKey(send)),
    // The agent whose asks the pane shows keeps its terminal's ask band to one line.
    (() => {
      const terminal = asksOnScreen(model, panePage(model))
      return terminal !== undefined
        ? Subscription.make("asks-viewed", terminal, (address) => keepAsksViewed(address))
        : false
    })(),
    // A close or park still waiting for its Undo is sent if the page goes first.
    Subscription.make("held", JSON.stringify(model.held), () => keepHeld(model.held)),
    // In the desktop app, the Inbox raises native notifications (desktop.ts).
    ...(isDesktop()
      ? ((notices) => [
          Subscription.make("desktop-notices", notices.map(noticeKey).join("\n"), () =>
            keepDesktopNotices(notices),
          ),
        ])(noticesOf(waiting(shownWorld(model))))
      : []),
    // Every agent's and bot's claude.ai link, read at once from the start and every
    // fifteen seconds after, so a header's menu has it before it is opened.
    Subscription.make("remotes", "live", () =>
      Stream.concat(
        Stream.make(0, 1).pipe(Stream.schedule(Schedule.spaced("2 seconds"))),
        Stream.tick("15 seconds"),
      ).pipe(Stream.map(() => AppMessage.TickedRemotes())),
    ),
    // Remote control is toggled in the session (/rc): its link is read again every five seconds.
    (placeOf(model.route).kind === "agent" || placeOf(model.route).kind === "bot") &&
      Subscription.make("remote", AppRoute.print(model.route), () =>
        // At once (and again in a second, for a fleet still arriving), then every five seconds.
        Stream.concat(
          Stream.make(0, 1).pipe(Stream.schedule(Schedule.spaced("1 second"))),
          Stream.tick("5 seconds"),
        ).pipe(Stream.map(() => AppMessage.TickedRemote())),
      ),
    // An agent's reply streams in while its chat shows: read twice a second.
    (() => {
      const terminal = agentOnScreen(model)
      return terminal !== undefined &&
        streamsLive(terminal) &&
        viewOf(model, terminal) === "chat" &&
        model.visible
        ? Subscription.make("sdk-stream", terminal.address, () =>
            Stream.tick("500 millis").pipe(Stream.map(() => AppMessage.TickedSdkStream())),
          )
        : false
    })(),
    // Its words come out a step at a time while some are still to show.
    (() => {
      const terminal = agentOnScreen(model)
      const live = terminal ? model.sdkLive[terminal.address] : undefined
      return terminal !== undefined &&
        live !== undefined &&
        live.shown < textLength(live.blocks) &&
        viewOf(model, terminal) === "chat" &&
        model.visible
        ? Subscription.make("live-reveal", terminal.address, (address) =>
            Stream.tick(`${revealEvery} millis`).pipe(
              Stream.map(() => AppMessage.TickedLiveReveal({ address })),
            ),
          )
        : false
    })(),
    // The rail's Jobs mark and RUNNING: throne has no stream for runs yet, so it is read.
    model.visible &&
      Subscription.make("job-runs", "3 seconds", (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => AppMessage.TickedJobRuns()),
        ),
      ),
    // Another tab's or device's change to the sidebar's state arrives within five seconds.
    model.visible &&
      Subscription.make("ui-state", "5 seconds", (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => AppMessage.TickedUiState()),
        ),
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
    HtmlSubscription.onMediaQuery("(min-width: 1024px)", (on) =>
      AppMessage.ChangedWide({ at: "1024", on }),
    ),
    HtmlSubscription.onMediaQuery("(min-width: 1248px)", (on) =>
      AppMessage.ChangedWide({ at: "1248", on }),
    ),
    recordingKeys(model) !== null &&
      Subscription.make("record-shortcut", recordingKeys(model)!, (id) => recordShortcut(id)),
    recordingKeys(model) === null &&
      HtmlSubscription.keySequences([
        // g then a letter: the three places.
        { keys: ["g", "n"], message: AppMessage.ClickedGo({ route: nowRoute }) },
        { keys: ["g", "p"], message: AppMessage.ClickedGo({ route: planRoute() }) },
        { keys: ["g", "l"], message: AppMessage.ClickedGo({ route: docsRoute }) },
        { key: "?", message: model.help ? AppMessage.ClosedHelp() : AppMessage.OpenedHelp() },
        // The ⌘/Ctrl shortcuts, on the person's keys (domain/shortcuts.ts).
        ...shortcutRows(model),
        // Escape lets Now's picked tasks go (Plan's pages say it themselves).
        ...(model.taskPicks.ids.length > 0 && placeOf(model.route).kind === "now"
          ? [{ key: "Escape", message: AppMessage.PickedTasks({ ids: [], anchor: null }) }]
          : []),
        // Escape lets go of a pinned row being dragged, where it was.
        ...(model.pinDrag?.active === true
          ? [{ key: "Escape", whileModal: true, message: AppMessage.CancelledPinDrag() }]
          : []),
        // ⌘Z brings back the ask just dropped, while chat still lets it.
        ...(model.lastDrop !== null
          ? [
              {
                key: "z",
                // ⌘ on a Mac, Ctrl elsewhere: a Mac keeps Ctrl for its text fields.
                ...(mac() ? { meta: true } : { ctrl: true }),
                whileModal: true,
                message: AppMessage.PressedUndoDrop(),
              },
            ]
          : []),
        // The Inbox's keys while it is open: the arrows move, the card's own keys answer.
        ...(model.inbox
          ? [
              { key: "ArrowLeft", whileModal: true, message: AppMessage.MovedInbox({ by: -1 }) },
              { key: "ArrowRight", whileModal: true, message: AppMessage.MovedInbox({ by: 1 }) },
              { key: "y", whileModal: true, message: AppMessage.PressedYes() },
              { key: "d", whileModal: true, message: AppMessage.PressedNo() },
              { key: "x", whileModal: true, message: AppMessage.PressedDrop() },
              ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
                key: String(n),
                whileModal: true,
                message: AppMessage.PickedFocused({ n }),
              })),
            ]
          : []),
        // Now's keys, while Now is on screen and nothing covers it.
        ...(placeOf(model.route).kind === "now" && !model.inbox
          ? [
              { key: "j", message: AppMessage.MovedCardFocus({ by: 1 }) },
              { key: "k", message: AppMessage.MovedCardFocus({ by: -1 }) },
              { key: "y", message: AppMessage.PressedYes() },
              { key: "d", message: AppMessage.PressedNo() },
              { key: "x", message: AppMessage.PressedDrop() },
              { key: "n", message: AppMessage.OpenedCreator({ kind: "last", path: "" }) },
              ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
                key: String(n),
                message: AppMessage.PickedFocused({ n }),
              })),
            ]
          : []),
      ]),
    // A pinned row pressed for a drag ends wherever the pointer is let go.
    model.pinDrag !== null &&
      HtmlSubscription.onDocument("pointerup", () => AppMessage.ReleasedPinDrag()),
    model.pinDrag !== null &&
      HtmlSubscription.onDocument("pointercancel", () => AppMessage.CancelledPinDrag()),
    // The session on screen, read as its chat first shows (a page opened on
    // it has no terminal to read until the fleet answers) and again every two
    // seconds while it does.
    // A done agent's kept session as well, so a read that failed is tried again.
    (placeOf(model.route).kind === "agent" ||
      placeOf(model.route).kind === "parked" ||
      themeAgentOf(model) !== undefined ||
      botSessionOnScreen(model) !== undefined) &&
      Subscription.make("transcript", "2 seconds", (every) =>
        Stream.tick(every).pipe(Stream.map(() => AppMessage.TickedTranscript())),
      ),
    // What has left the Inbox goes from this device's notifications too, once
    // the fleet, chat and the bots have each answered (until then, nothing is known gone).
    model.world.fleetLoaded &&
      model.world.botsLoaded &&
      model.world.chat !== "unknown" &&
      Subscription.make(
        "close-notifications",
        waiting(model.world).map(inboxTag).join("\n"),
        (tags) =>
          Stream.fromEffect(
            Effect.promise(() => closeGoneNotifications(tags === "" ? [] : tags.split("\n"))),
          ).pipe(Stream.flatMap(() => Stream.empty)),
      ),
    // Each toast goes after its time, counted only while the page is in view.
    ...(model.visible
      ? model.toasts.map((toast) =>
          Subscription.make(`toast-${toast.n}`, toast.n, (n) =>
            Stream.tick(toastFor).pipe(
              Stream.drop(1),
              Stream.take(1),
              Stream.map(() => AppMessage.TickedToast({ n })),
            ),
          ),
        )
      : []),
    model.notice !== null &&
      Subscription.make("notice", model.notice.n, (n) =>
        Stream.tick(noticeFor).pipe(
          Stream.drop(1),
          Stream.take(1),
          Stream.map(() => AppMessage.TickedNotice({ n })),
        ),
      ),
  ],
  view: (h, held) => {
    holdShortcuts(held.appearance.keys)
    // The screen draws the world as the person's own actions left it: held closes gone, answers on their way.
    const model: AppModel = { ...held, world: shownWorld(held) }
    const place = placeOf(model.route)
    const world = model.world
    const menu = model.menu
    const menuFor = menu === null ? null : menuItemsOf(model, menu.target)
    const confirming = model.confirm === null ? undefined : agentById(world, model.confirm)
    const renaming =
      model.renaming === null
        ? undefined
        : model.renaming.id.startsWith("parked:")
          ? (() => {
              const parked = world.parked.find(
                (one) => parkedAddress(one.id) === model.renaming?.id,
              )
              return parked ? parkedTerminal(parked) : undefined
            })()
          : renameTarget(world, model.renaming.id)
    const renamingTitle = renaming === undefined ? undefined : titleOf(renaming)
    const deleting =
      model.deletingBot === null
        ? undefined
        : world.bots.find((one) => one.name === model.deletingBot?.name)
    const confirmKids = confirming === undefined ? [] : childrenOf(world, confirming.address)
    const confirmChanges =
      confirming === undefined ? 0 : (world.changes[confirming.address]?.files.length ?? 0)
    // Only a worktree throne made goes with its agent; any other folder is never touched.
    const confirmCheckout = confirming?.labels["throne.checkout"] !== undefined
    const confirmPlain = confirming?.labels["throne.kind"] === "terminal"
    const gone = (what: string) => {
      const loading = !world.fleetLoaded && what === "This agent"
      if (loading)
        return h.div
          .class("view ground flex min-h-full flex-col p-6 max-md:p-3")
          .children(Loading(h, "Loading the agent…"))
      return h.div
        .class("view ground flex min-h-full flex-col p-6 max-md:p-3")
        .children(
          h.div
            .class(
              "gone flex max-w-field flex-col items-start gap-3 rounded-surface border border-line bg-plate p-6",
            )
            .children(
              h.h1.class("view-title text-22 font-medium text-strong").children(`${what} is gone`),
              h.p
                .class("muted text-13 text-muted")
                .children("It was deleted or archived, or the link is old."),
              ButtonLink(h, AppRoute.print(nowRoute), { label: "Back to Now", hook: "button" }),
            ),
        )
    }
    const theme = activeTheme(model)
    const screen = (() => {
      switch (place.kind) {
        case "docs":
          return DocsIndex(h, {
            key: "docs",
            props: { now: model.now, narrow: model.narrow, owners: libraryOwners(model) },
            onEmit: {
              Noticed: ({ text }) => AppMessage.Noticed({ text }),
              OpenedPage: ({ stored, open }) => AppMessage.OpenedLibraryPage({ stored, open }),
            },
          })
        case "doc":
          return DocPage(h, {
            key: place.id,
            props: { id: place.id, now: model.now, narrow: model.narrow },
            onEmit: { Noticed: ({ text }) => AppMessage.Noticed({ text }) },
          })
        case "log":
          return LogPage(h, { key: "log", props: { now: model.now } })
        case "webhooks":
          return h.div.class(pageClass).children(
            Bar(h, { title: "Jobs", controls: [JobsTabs(h, "webhooks")] }),
            h.div.class(bodyClass).children(
              Webhooks(h, {
                key: "webhooks",
                props: {
                  now: model.now,
                  only: null,
                  linked: true,
                  at: place.at,
                  targets: pushTargets(world),
                },
              }),
            ),
          )
        case "now":
          return NowView(h, model)
        case "agents":
          return AgentsList(h, model, place)
        case "bots":
          return BotsList(h, model, place)
        case "parked": {
          const parked = world.parked.find((one) => one.id === place.id)
          return parked ? ParkedView(h, model, parked) : gone("This done agent")
        }
        case "agent": {
          const terminal = agentById(world, place.id)
          // Just created: its page waits for the fleet to list it rather than saying it is gone.
          const starting =
            model.awaiting !== null && model.awaiting.replaceAll("/", "~") === place.id
          // Finished, not closed: its last screen and a way back, never "gone".
          const ended = terminal || starting ? undefined : endedById(world, place.id)
          return terminal
            ? AgentView(h, model, terminal, place.tab)
            : starting
              ? h.div
                  .class("view ground flex min-h-full flex-col p-6")
                  .children(h.p.class("starting text-13 text-muted").children("Starting…"))
              : ended
                ? ExitedView(h, ended)
                : gone("This agent")
        }
        case "bot": {
          const bot = world.bots.find((one) => one.name === place.name)
          if (!bot)
            return world.botsLoaded
              ? gone("This bot")
              : h.div
                  .class("view ground flex min-h-full flex-col p-6")
                  .children(Loading(h, "Loading the bot…"))
          const session: View.Input<AppMessage, never> = BotSession(h, model, bot.name)
          const botTerminal = terminalOfBot(world.terminals, bot.name)
          const page = botPage(bot.name)
          const state = botState(world, bot)
          // A phone shows a bot as its chat only.
          const onTerminal = place.tab === "terminal" && !model.narrow
          // Its pane: its chat or its terminal, and its tabs beside (its shells, its Files).
          const work =
            place.tab === "chat" || place.tab === "terminal"
              ? PaneWork(h, model, {
                  page,
                  host: botTerminal,
                  mainLabel: onTerminal ? "Terminal" : "Chat",
                  main:
                    onTerminal && botTerminal
                      ? Screen(h, model, botTerminal)
                      : BotChat(h, bot.name, BotSession(h, model, bot.name, true)),
                  files: { host: bot.machine ?? null, root: bot.folder },
                })
              : false
          return BotPage(h, {
            key: bot.name,
            props: {
              bot,
              tab: place.tab,
              terminal: terminalOfBot(world.terminals, bot.name) ?? null,
              state,
              where: whereOf(bot, world.core),
              reach: reachOf(bot.machine, world.machines),
              narrow: model.narrow,
              folded: botOverflow(model, bot.name),
              pictureRev: model.pictureRev[bot.name] ?? 0,
              remote: (() => {
                const terminal = terminalOfBot(world.terminals, bot.name)
                return terminal ? (model.remote[terminal.address] ?? null) : null
              })(),
              paneShown: paneShown(model, page),
              paneTabs: paneTabs(model, page).filter((tab) => tab !== "files").length,
              paneBeside: horizontalOf(model.panes[page], model.atLeast1024),
              now: model.now,
              profiles: Object.keys(world.models?.profiles ?? {}),
            },
            slots: {
              session,
              work,
            },
            onEmit: {
              OpenedMenu: ({ x, y, folded }) =>
                AppMessage.OpenedMenu({ target: `${folded ? "botf" : "bot"}:${bot.name}`, x, y }),
              ToggledPane: () => AppMessage.ToggledPane({ page }),
              ChangedBot: () => AppMessage.ChangedBot(),
              Noticed: ({ text }) => AppMessage.Noticed({ text }),
              ChangedPicture: () => AppMessage.ChangedPicture({ bot: bot.name }),
              RequestedDelete: () => AppMessage.AskedDeleteBot({ name: bot.name }),
              RequestedFork: () => AppMessage.PressedForkBot({ name: bot.name }),
            },
          })
        }
        case "settings":
          return SettingsView(h, model, place.section, place.row)
        case "jobs":
          return JobsIndex(h, { key: "jobs", props: { tab: place.tab, now: model.now } })
        case "job":
          return JobPage(h, {
            key: `job:${place.name}`,
            props: { name: place.name, tab: place.tab, now: model.now },
          })
        case "jobNew":
          return JobNew(h, { key: `job-new:${place.starter}`, props: { starter: place.starter } })
        case "run":
          return RunPage(h, {
            key: `run:${place.id}`,
            props: { id: place.id, now: model.now, jobTabs: model.jobTabs },
          })
        case "plan":
        case "area":
        case "project":
        case "task": {
          const at: PlanAt =
            place.kind === "plan"
              ? { kind: "plan", lens: place.lens, ...(place.on ? { on: place.on } : {}) }
              : place.kind === "task"
                ? planAtOfTask(model, place.id)
                : { kind: place.kind, id: place.id }
          return PlanView(h, {
            // Mounted again once the Plan arrives, so its init sees the page's lead.
            key: `${planKey(at)}${model.plan === null ? ":loading" : ""}`,
            props: {
              plan: model.plan,
              state: model.planState,
              at,
              now: model.now,
              agents: planAgents(model),
              bots: planBots(model),
              picks: model.taskPicks,
              completing: model.completing,
              editRhythm: model.rhythmEdit,
              covered:
                model.taskDialog !== null ||
                model.sheet !== null ||
                place.kind === "task" ||
                model.capture.open ||
                model.palette ||
                model.help,
            },
            onEmit: {
              OpenedTask: ({ id }) => AppMessage.OpenedTask({ id }),
              ChangedTask: ({ id, change }) => AppMessage.ChangedTask({ id, change }),
              OpenedCapture: () => AppMessage.OpenedCapture({ text: "" }),
              Wrote: ({ said }) => AppMessage.WrotePlan({ said }),
              Failed: ({ reason }) => AppMessage.FailedPlanWrite({ reason }),
              LoggedRhythm: ({ id, undo, day }) =>
                AppMessage.LoggedRhythm({ id, undo, ...(day === undefined ? {} : { day }) }),
              OpenedRhythmMenu: ({ id, x, y }) => AppMessage.OpenedRhythmMenu({ id, x, y }),
              StartedEditRhythm: () => AppMessage.StartedEditRhythm(),
              CompletedTask: ({ id }) => AppMessage.CompletedTask({ id }),
              PickedTasks: ({ ids, anchor }) => AppMessage.PickedTasks({ ids, anchor }),
              OpenedTaskMenu: ({ id, x, y }) => AppMessage.OpenedTaskMenu({ id, x, y }),
            },
          })
        }
        case "review":
          return ReviewView(h, {
            key: "plan-review",
            props: {
              plan: model.plan,
              now: model.now,
              bots: planBots(model).map((bot) => bot.name),
              covered:
                model.taskDialog !== null ||
                model.sheet !== null ||
                model.capture.open ||
                model.palette ||
                model.help,
            },
            onEmit: {
              OpenedTask: ({ id }) => AppMessage.OpenedTask({ id }),
              ChangedTask: ({ id, change }) => AppMessage.ChangedTask({ id, change }),
              Wrote: ({ said }) => AppMessage.WrotePlan({ said }),
              Failed: ({ reason }) => AppMessage.FailedPlanWrite({ reason }),
              OpenedTaskMenu: ({ id, x, y }) => AppMessage.OpenedTaskMenu({ id, x, y }),
              OpenedRhythmMenu: ({ id, x, y }) => AppMessage.OpenedRhythmMenu({ id, x, y }),
            },
          })
      }
    })()
    const inside = place.kind === "agent" || place.kind === "bot"
    const prefs = prefsOf(model, theme)
    const wallpaper =
      prefs.backdrop === "none" || inClaude()
        ? undefined
        : theme.wallpapers.find((one) => one.id === prefs.backdrop)
    // The backdrop across the whole window: plates see-through, the scrim raised as text needs.
    const whole = wallpaper !== undefined && model.appearance.whole !== false
    const dim = whole ? wholeDim(theme, prefs.dim) : prefs.dim
    const scrim = `color-mix(in srgb, ${theme.ui.panelBg} ${Math.round(dim * 100)}%, transparent)`
    const opened = model.notice?.open
    const openTerminal = opened
      ? world.terminals.find((one) => one.live && one.address === opened)
      : undefined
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
      .attr("data-backdrop", wallpaper ? (whole ? "whole" : "on") : undefined)
      .attr("data-glass", model.appearance.glass === false ? undefined : "")
      .style({
        ...themeVars(theme),
        ...chatVars(model.appearance.text, theme.fonts.sans),
        colorScheme: theme.scheme,
        "--fx-grain": model.fx.grain ? `url("${model.fx.grain}")` : "none",
        "--fx-glow": model.fx.glow ? `url("${model.fx.glow}")` : "none",
        "--plate-a": `${Math.round((whole ? (prefs.surface ?? SURFACE) : PLATE) * 100)}%`,
        "--fx-k": String(STRENGTH[prefs.texture] * (theme.scheme === "light" ? 0.6 : 1)),
        backgroundImage: wallpaper
          ? `linear-gradient(${scrim}, ${scrim}), url("${wallpaper.image}")`
          : undefined,
      })
      .children(
        wallpaper?.video !== undefined &&
          model.appearance.motion !== false &&
          MovingBackdrop(h, wallpaper.video, scrim),
        // The page root and the browser's bar in this theme (the iOS status bar's strip).
        h.span
          .class("hidden")
          .attr("aria-hidden", "true")
          .onMount(PaintChrome({ color: theme.ui.panelBg, scheme: theme.scheme })),
        // Files pasted or dropped on an ask's answer field (now/answerFiles.ts).
        h.span
          .class("hidden")
          .attr("aria-hidden", "true")
          .onMount(
            AnswerPastes({}).pipe(
              Mount.map(({ field, event }) => AppMessage.PastedAnswerFile({ key: field, event })),
            ),
          ),
        model.railOpen ? Rail(h, model, place) : RailStrip(h, model, place),
        h.main
          .class("main flex min-h-0 min-w-0 flex-1 flex-col")
          .attr("id", "main")
          .children(
            h.div
              .class("main-stage relative min-h-0 flex-1")
              .onMount(EdgeBack())
              .children(
                h.div
                  .class("main-body @container/main h-full overflow-auto")
                  .onMount(pageMotion(model.route))
                  .children(screen),
                Toasts(h, model),
                // Notices sit 12px above the footer (or the tab bar); inside an agent on a phone, above its composer.
                h.div
                  .class(
                    "notice-region pointer-events-none absolute bottom-3 left-4 right-4 z-20 flex flex-col items-start gap-2 max-md:left-3 max-md:right-3",
                    inside && "max-md:bottom-8 max-md:mb-8 max-md:-translate-y-3",
                  )
                  .attr("role", "status")
                  .attr("aria-live", "polite")
                  .children(
                    picksShown(place) && PicksBar(h, model),
                    model.notice !== null &&
                      h.div
                        .class(
                          "notice pointer-events-auto flex min-w-0 max-w-dialog items-center gap-4 rounded-surface border bg-surface-deep py-1 pl-3 pr-2 text-13 shadow-float",
                          model.notice.error
                            ? "notice-error border-bad text-bad"
                            : "border-faint text-strong",
                        )
                        .children(
                          h.span.class("notice-text min-w-0 py-1").children(model.notice.text),
                          h.span.class("flex flex-none items-center gap-2").children(
                            openTerminal !== undefined &&
                              h.a
                                .class(noticeActionClass)
                                .attr(
                                  "href",
                                  AppRoute.print(
                                    botOf(openTerminal) === null
                                      ? agentRoute(idOf(openTerminal))
                                      : botRoute(botOf(openTerminal) ?? "", "chat"),
                                  ),
                                )
                                .children("Open"),
                            (model.notice.reopen !== undefined ||
                              model.notice.unlog !== undefined ||
                              model.notice.rehit !== undefined ||
                              model.notice.restoreTasks !== undefined ||
                              model.notice.restoreTheme !== undefined ||
                              model.notice.undo.some(
                                (id) => model.held[String(id)] !== undefined,
                              )) &&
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
        // A phone's usage, on every page, right above its tab bar.
        model.narrow && UsageStrip(h, model),
        TabBar(h, model, place),
        menu !== null &&
          menuFor !== null &&
          (menuFor.items.length > 0 || menuFor.grid !== undefined) &&
          RowMenu(h, {
            key: `menu-${menu.n}`,
            x: menu.x,
            y: menu.y,
            label: menuFor.label,
            items: menuFor.items,
            grid: menuFor.grid,
            onChose: (id) => AppMessage.ChoseMenu({ target: menu.target, id }),
            onDismissed: AppMessage.DismissedMenu({ n: menu.n }),
          }),
        Help(h, model.help, model.helpQuery),
        Inbox(h, model),
        MeetingDetails(h, model),
        model.creator.n > 0 &&
          Creator(h, {
            key: `creator-${model.creator.n}`,
            props: {
              open: model.creator.open,
              kind: model.creator.kind,
              preset: model.creator.preset,
              lastKind: model.creator.last,
              projects: world.projects,
              projectsLoaded: world.projectsLoaded !== false,
              machines: [
                {
                  name: world.core,
                  label: `${world.core || "this machine"} (this machine)`,
                  ready: true,
                },
                ...world.machines.map((machine) => ({
                  name: machine.name,
                  label: machine.name,
                  ready: machine.state === "connected",
                })),
              ],
              profiles: world.models?.profiles ?? {},
              providers: world.providers,
              opened: model.creator.opened,
              refused: model.creator.problem,
              busy: model.creator.busy,
              made: model.creator.made,
            },
            onEmit: {
              ChoseKind: ({ kind }) => AppMessage.ChoseCreatorKind({ kind }),
              Changed: ({ change }) => AppMessage.ChangedCreatorPicks({ change }),
              Closed: () => AppMessage.ClosedCreator(),
              Created: (created) => AppMessage.CreatedAgent(created),
            },
          }),
        (model.sheet !== null || place.kind === "task") &&
          TaskSheet(h, {
            key: `sheet:${model.sheet ?? (place.kind === "task" ? place.id : "")}`,
            props: {
              id: model.sheet ?? (place.kind === "task" ? place.id : ""),
              plan: model.plan,
              now: model.now,
              bots: world.bots.map((bot) => bot.name),
            },
            onEmit: {
              Closed: () => AppMessage.ClosedTask(),
              ChangedTask: ({ id, change }) => AppMessage.ChangedTask({ id, change }),
              OpenedTask: ({ id }) => AppMessage.OpenedTask({ id }),
            },
          }),
        TaskDialogView(h, model),
        model.capture.open &&
          Capture(h, {
            key: `capture:${model.capture.n}`,
            props: {
              plan: model.plan,
              context: captureContext(model),
              text: model.capture.text,
              projects: model.world.projects,
              scheme: activeTheme(model).scheme,
            },
            onEmit: {
              Closed: () => AppMessage.ClosedCapture(),
              Added: () => AppMessage.ChangedPlanRevision({ revision: -1 }),
              StartedAgent: ({ address, title }) =>
                AppMessage.Started({ address, title, open: false }),
            },
          }),
        model.palette &&
          Palette(h, {
            key: "palette",
            props: {
              items: paletteItems(held),
              loading: !world.fleetLoaded,
              newTask: model.planState !== "absent",
            },
            onEmit: {
              Chose: ({ id }) => AppMessage.ChosePalette({ id }),
              Dismissed: () => AppMessage.DismissedPalette(),
            },
          }),
        Modal(h, {
          key: "chat-image",
          open: model.chatImage !== null,
          onClose: AppMessage.ClosedChatImage(),
          popupClass: "chat-image-full relative w-auto max-w-[min(96vw,1600px)] p-2",
          content: (dialog) =>
            model.chatImage === null
              ? []
              : [
                  dialog.title(h.h2.class("sr-only")).children("Image"),
                  h.img
                    .class("block max-h-[88dvh] max-w-full object-contain")
                    .attr("src", model.chatImage)
                    .attr("alt", "Image from the chat"),
                  dialog
                    .close(
                      h.button.class(
                        "chat-image-close absolute top-2 right-2 rounded-input bg-surface-deep/80 px-2 py-1 text-12 text-strong",
                      ),
                    )
                    .children("Close"),
                ],
        }),
        Modal(h, {
          key: "rename",
          open: renamingTitle !== undefined && model.renaming?.inline !== true,
          onClose: AppMessage.CancelledRename(),
          popupClass: "rename w-field p-6",
          content: (dialog) =>
            h.form
              .class("flex flex-col gap-4")
              .on("submit", AppMessage.SubmittedRename(), { preventDefault: true })
              .children(
                dialog
                  .title(h.h2.class("text-18 font-medium text-strong wrap-anywhere"))
                  .children(`Rename ${renamingTitle ?? ""}`),
                h.div.class("relative").children(
                  dialog
                    .initialFocus(
                      h.input.class(
                        "rename-input h-control w-full rounded-input border border-input bg-fill px-3 text-14 text-strong hover:border-input-hover",
                        "pr-9",
                      ),
                    )
                    .attr("type", "text")
                    .attr("aria-label", "Title")
                    .attr("maxlength", "80")
                    .attr("value", model.renaming?.draft ?? "")
                    // A shell's starts empty: its name now, faint, as the hint.
                    .attr("placeholder", renamingTitle ?? "")
                    .on("input", ({ value }) => AppMessage.TypedRename({ text: value })),
                  NameWithAi(h, renamingTitle ?? "it").on("click", AppMessage.NamedWithAi()),
                ),
                h.p
                  .class("text-12 text-muted")
                  .children("Leave it empty to show the title its program sets."),
                h.div
                  .class("flex flex-wrap gap-2")
                  .children(
                    h.button
                      .class("button button-primary", buttonClass("primary"))
                      .attr("type", "submit")
                      .children("Rename"),
                    dialog
                      .close(h.button.class("button", buttonClass("secondary")))
                      .children("Cancel"),
                  ),
              ),
        }),
        Modal(h, {
          key: "confirm",
          open: confirming !== undefined,
          onClose: AppMessage.CancelledConfirm(),
          popupClass: "confirm w-field p-6",
          content: (dialog) =>
            confirming === undefined
              ? []
              : [
                  dialog
                    .title(
                      h.h2.class("confirm-title text-18 font-medium text-strong wrap-anywhere"),
                    )
                    .children(`${endLabel(confirming)} ${titleOf(confirming)}?`),
                  confirmChanges > 0 &&
                    !confirmCheckout &&
                    h.p
                      .class("confirm-text mt-2 text-13 wrap-anywhere")
                      .children(
                        `Its folder has uncommitted changes in ${confirmChanges} ${confirmChanges === 1 ? "file" : "files"}. Closing only ends the terminal; the folder stays as it is.`,
                      ),
                  // Deleting a worktree agent deletes its folder: say so, and what is lost with it.
                  confirmCheckout &&
                    h.p
                      .class("confirm-text mt-2 text-13 wrap-anywhere")
                      .children(
                        "It ends for good, and its folder ",
                        h.span
                          .class("mono font-mono text-12")
                          .children(confirming.labels["throne.checkout"] ?? confirming.cwd ?? ""),
                        " is deleted.",
                        confirmChanges > 0
                          ? h.strong
                              .class("text-bad font-medium")
                              .children(
                                ` Its ${confirmChanges} uncommitted ${confirmChanges === 1 ? "change is" : "changes are"} lost.`,
                              )
                          : "",
                        " Commits not on main stay on its branch.",
                      ),
                  !confirmCheckout &&
                    confirmChanges === 0 &&
                    confirmKids.length === 0 &&
                    h.p
                      .class("confirm-text mt-2 text-13 wrap-anywhere")
                      .children(
                        confirmPlain
                          ? "Its terminal ends."
                          : "Its terminal ends and it does not go to Done; its conversation stays on disk.",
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
                      .children(
                        confirmKids.length > 0
                          ? `${endLabel(confirming)} all`
                          : confirmCheckout
                            ? "Delete with its folder"
                            : endLabel(confirming),
                      ),
                    confirmKids.length > 0 &&
                      h.button
                        .class("button", buttonClass("secondary"))
                        .attr("type", "button")
                        .on("click", AppMessage.ConfirmedCloseOnly({ id: idOf(confirming) }))
                        .children(
                          confirmPlain ? "Close this terminal only" : "Delete the agent only",
                        ),
                    dialog
                      .initialFocus(
                        dialog.close(h.button.class("button", buttonClass("secondary"))),
                      )
                      .children("Cancel"),
                  ),
                ],
        }),
        // One dialog for every Delete of a bot: its row's menu and its Settings' Delete bot….
        // What it says is what delete_bot does: throne stops it and forgets it, nothing else.
        Modal(h, {
          key: "delete-bot",
          open: deleting !== undefined,
          onClose: AppMessage.CancelledDeleteBot(),
          popupClass: "confirm delete-bot w-field p-6",
          content: (dialog) =>
            deleting === undefined || model.deletingBot === null
              ? []
              : [
                  dialog
                    .title(
                      h.h2.class("confirm-title text-18 font-medium text-strong wrap-anywhere"),
                    )
                    .children(`Delete ${deleting.name}?`),
                  h.p
                    .class("confirm-text mt-2 text-13 wrap-anywhere")
                    .children(
                      botState(world, deleting) !== "stopped" &&
                        h.span
                          .class("delete-running")
                          .children("It is running: deleting stops it first. "),
                      "throne forgets it. Its folder ",
                      h.span.class("mono font-mono text-12").children(deleting.folder),
                      ` on ${whereOf(deleting, world.core)} stays as it is, with its instructions, skills and fnox secrets; its chat inbox and conversation stay in throne's chat, and its sessions in Claude Code's history.`,
                    ),
                  model.deletingBot.error !== null &&
                    h.p
                      .class("confirm-error mt-2 text-13 text-bad wrap-anywhere")
                      .attr("role", "alert")
                      .children(`Could not delete ${deleting.name}: ${model.deletingBot.error}`),
                  h.div.class("confirm-actions mt-4 flex flex-wrap gap-2").children(
                    Button(h, {
                      kind: "danger",
                      label: model.deletingBot.busy ? "Deleting…" : "Delete",
                      pending: model.deletingBot.busy,
                      hook: "delete-bot-confirm",
                    }).on("click", AppMessage.ConfirmedDeleteBot({ name: deleting.name })),
                    dialog
                      .initialFocus(
                        dialog.close(h.button.class("button", buttonClass("secondary"))),
                      )
                      .disabled(model.deletingBot.busy)
                      .children("Cancel"),
                  ),
                ],
        }),
      )
  },
})

/** Whom a push can go to beside Duet and Claude projects: every bot, and the person's own agents. */
const pushTargets = (world: AppModel["world"]) => [
  ...world.bots.map((one) => ({ id: `bot:${one.name}`, label: one.name })),
  ...ownAgents(world)
    .filter((one) => !isTerminal(one))
    .map((one) => ({
      id: `agent:${one.address}`,
      label: `${rowTitleOf(one)} (${one.address})`,
    })),
]

/** The Library's index or one of its documents. */
const isLibrary = (place: { readonly kind: string }) =>
  place.kind === "docs" || place.kind === "doc"

/** Where a pane's page is: its agent's or its bot's route, while it is there. */
const libraryPageRoute = (model: AppModel, page: string): AppRoute | null => {
  if (hostOf(model.world, page) === undefined) return null
  return page.startsWith("bot:") ? botRoute(page.slice(4)) : agentRoute(page)
}

/** The agents and bots whose pages are there, each with the pages its tabs show, for the Library. */
const libraryOwners = (model: AppModel): ReadonlyArray<LibraryOwner> => {
  const pages = new Set([
    ...Object.keys(model.panes),
    ...model.world.terminals.filter((one) => one.live).map(pageOf),
  ])
  return [...pages].flatMap((page) => {
    const route = libraryPageRoute(model, page)
    const host = hostOf(model.world, page)
    if (route === null || host === undefined) return []
    const open = paneTabs(model, page).flatMap((tab) => {
      const id = pageIdOf(tab)
      return id === null ? [] : [id]
    })
    return [
      {
        page,
        owner: page.startsWith("bot:") ? page.slice(4) : titleOf(host),
        href: href(route),
        open,
      },
    ]
  })
}

/**
 * The panes throne keeps, read as the page loads, each merged under what this
 * page changed before the read came: its own changes stay as made.
 */
const keptPanes = (
  kept: Readonly<Record<string, PaneKept>>,
  here: Readonly<Record<string, Pane>>,
): Record<string, Pane> => {
  const read = (one: PaneKept): Pane => {
    const { file, ...rest } = one
    return file === undefined
      ? rest
      : { ...rest, file: { seq: 1, path: file.path, line: file.line ?? null } }
  }
  const pages = new Set([...Object.keys(kept), ...Object.keys(here)])
  return Object.fromEntries(
    [...pages].map((page) => [
      page,
      { ...(kept[page] === undefined ? {} : read(kept[page])), ...here[page] },
    ]),
  )
}

/**
 * Recover opens missed while the Files stream was down, not another device's
 * layout or tab switches. Closing a tab keeps its page metadata locally, so
 * a poll in flight cannot bring it back unless the agent opened it again.
 */
const catchUpPages = (model: AppModel, kept: Readonly<Record<string, PaneKept>> | undefined) => {
  let next = model
  for (const page in kept) {
    const pane = kept[page]!
    if (!pane.pages) continue
    const known = model.panes[page]?.pages
    let latest: string | undefined
    for (const id in pane.pages) {
      const opened = pane.pages[id]!
      if (opened.openedAt === undefined || opened.openedAt <= (known?.[id]?.openedAt ?? -1))
        continue
      const tab = pageTab(id)
      if (latest === undefined || opened.openedAt >= pane.pages[latest]!.openedAt!) latest = id
      next = showTab(next, page, tab, {
        pages: { ...next.panes[page]?.pages, [id]: opened },
      }).next
    }
    if (latest !== undefined && next.panes[page]?.selected !== pageTab(latest))
      next = withPane(next, page, { selected: pageTab(latest) })
  }
  return next.panes
}

/** What a rename starts from: a shell's nothing (its name is the hint), an agent's its title. */
const renameDraft = (terminal: Terminal): string => (isTerminal(terminal) ? "" : titleOf(terminal))

/** What a rename names: an agent by its id, or a child terminal (`child:` and its address). */
const renameTarget = (world: AppModel["world"], id: string): Terminal | undefined =>
  id.startsWith("child:")
    ? world.terminals.find((one) => one.live && one.address === id.slice("child:".length))
    : agentById(world, id)

const without = (marks: Readonly<Record<string, number>>, terminal: string, turn: number) =>
  marks[terminal] === turn
    ? Object.fromEntries(Object.entries(marks).filter(([address]) => address !== terminal))
    : marks

/** Whether any ask the shell holds is still open: kept for tests and the palette. */
export const openAskCount = (model: AppModel): number => openAsks(shownWorld(model).asks).length
