// Settings as actions: the appearance, Claude Code's usage, the project
// list, the admin's Web Push devices, Access (the Cloudflare connection,
// admins, session length, each bot's application) and a bot's people. Each
// is an `/api` route and an MCP tool of the same name (`actions.ts`).
import { keepLibraryPage, moveLibraryPage } from "./library.ts"
import { join } from "node:path"
import type { ClaudeTheme } from "./claude-theme.ts"
import { textProblem } from "./text.ts"
import { shownDir, ThemeStore } from "./themes.ts"
import { themeJsonSchema } from "@throne/protocol"
import type { Db } from "@throne/chat-server/pg"
import { Schema } from "effect"
import { revokePageToken } from "./page-assets.ts"
import type { PageEventsConfig } from "./page-event-types.ts"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { type Access, AccessError } from "./cloudflare.ts"
import { ProjectError, type Projects } from "./projects.ts"
import { type AdminPush, PushError } from "./push.ts"
import type { Usage, UsageProvider } from "./usage.ts"
import { readHostStats } from "./host-stats.ts"
import { keyReference } from "./naming.ts"
import { resolveRef } from "./secrets.ts"
import { type Credits, readCredits } from "./sdk/credits.ts"
import { readClaudeApi, writeClaudeApi } from "./sdk/settings.ts"

export interface SettingsDeps {
  readonly forgetPage?: ForgetPage
  readonly store: Db
  readonly usage: Usage
  readonly projectList: Projects
  /** Undefined while chat is not there, which holds the push system. */
  readonly push?: AdminPush | undefined
  readonly access: Access
  /** The person's own themes, as files; ~/.config/throne/themes unless given. */
  readonly themes?: ThemeStore
  /** Claude Code's theme, kept in line with the appearance (claude-theme.ts). */
  readonly claudeTheme?: ClaudeTheme | undefined
}

const S = Schema
const optional = Schema.optionalKey

/** The appearance a throne that was never told one starts with: the UI's own default. */
export const defaultAppearance = {
  mode: "system",
  light: "ocai",
  dark: "execution-associates",
  prefs: {},
} as const

const Appearance = S.Struct({
  mode: S.Literals(["system", "light", "dark"]),
  light: S.String,
  dark: S.String,
  prefs: S.Record(
    S.String,
    S.Struct({
      texture: S.String,
      backdrop: S.String,
      dim: S.Number,
      /** How opaque the surfaces are over a backdrop across the whole window, 0 to 1. */
      surface: S.optional(S.Number),
    }),
  ),
  /** The backdrop under the whole window (the rail, bars and work areas see-through), or only at its edges. */
  whole: S.optional(S.Boolean),
  /** The backdrop moves, where it has a loop; absent is on. */
  motion: S.optional(S.Boolean),
  /** What floats over the page (dialogs, menus, tips, notices) drawn as liquid glass; absent is on. */
  glass: S.optional(S.Boolean),
  /** Chat and terminal text (text.ts): fonts, sizes, weights, spacing; checked in the run. */
  text: S.optional(S.Unknown),
  /**
   * Claude Code's theme (claude-theme.ts): follow (absent) keeps every session
   * on throne's scheme as it changes; launch sets it as each session starts.
   */
  claude: S.optional(S.Literals(["follow", "launch"])),
  /** How a chat's reply box sends: Enter (absent; Shift+Enter is a new line) or ⌘/Ctrl+Enter. */
  send: S.optional(S.Literals(["mod-enter", "enter"])),
  /** The person's keys for throne's shortcuts (the UI's domain/shortcuts.ts); "" is none. */
  keys: S.optional(S.Record(S.String, S.String)),
  /** Codex's usage windows in the footer beside Claude Code's: off when absent. */
  codexUsage: S.optional(S.Boolean),
})

/** A theme of the person's own: the UI's ThemeDef, kept as the UI sent it. */
const Theme = S.Record(S.String, S.Unknown)

const appearanceKey = "appearance"

/**
 * The appearance as the database keeps it. Themes once lived beside it there; they
 * are files now, and the first read moves any that are left (each written
 * before the row lets it go).
 */
const readStoredAppearance = async (store: Db, themes: ThemeStore): Promise<unknown> => {
  const row = await store.get<{ value: string }>(
    "SELECT value FROM kv WHERE key = ?",
    appearanceKey,
  )
  if (!row) return defaultAppearance
  let stored: { appearance?: unknown; themes?: unknown }
  try {
    stored = JSON.parse(row.value) as typeof stored
  } catch {
    return defaultAppearance
  }
  const left = Array.isArray(stored.themes) ? (stored.themes as Array<Record<string, unknown>>) : []
  if (left.length > 0) {
    const refused = themes.saveFromPage(left)
    if (refused.length === 0)
      await store.run(
        "UPDATE kv SET value = ? WHERE key = ?",
        JSON.stringify({ appearance: stored.appearance ?? defaultAppearance }),
        appearanceKey,
      )
  }
  return stored.appearance ?? defaultAppearance
}

/** What the UI keeps of its own across restarts, tabs and devices. */
export interface UiState {
  /** Folded sidebar sections and groups, by their key: only the folded are kept. */
  readonly folded: Readonly<Record<string, boolean>>
  readonly agentOrder?: "priority" | "grouped"
  /**
   * Each agent shown as its Chat or its Terminal, by its stable id: kept so a
   * reload or a return to it opens it the same way. Oldest first, at most 500.
   */
  readonly agentView?: Readonly<Record<string, "chat" | "terminal">>
  /** What an agent opens on until it is switched (Settings › Agents); the Terminal when not set. */
  readonly newAgentView?: "chat" | "terminal"
  /**
   * Each page's one pane, by an agent's stable id or `bot:<name>`: which way its
   * side area sits, the agent's share, the side area's tabs and the one shown,
   * and the file its Files show. Oldest first, at most 500.
   */
  readonly panes?: Readonly<Record<string, PaneKept>>
  /**
   * The new-agent dialog's prompt, typed but not yet sent: kept so closing the
   * dialog, a reload or another device picks it up where it was. Absent when empty.
   */
  readonly draft?: string
}

/** One page's pane as kept. */
export interface PaneKept {
  /** Where the side area sits; absent: as the window's width decides. */
  readonly orientation?: "beside" | "below"
  /** The agent's share of the pane, 0.3 to 0.8. */
  readonly size?: number
  /** The side area's tabs in order: files, `t:<address>` for a terminal, or `p:<id>` for a page. */
  readonly tabs?: ReadonlyArray<string>
  /** The tab shown; absent: the last. */
  readonly selected?: string
  /**
   * The side area put away (true, its tabs kept and its terminals running) or
   * shown (false), as last chosen; absent: shown while it holds more than its Files.
   */
  readonly hidden?: boolean
  /** What its Files show: what changed in the folder; absent: its tree. */
  readonly filesView?: "changes"
  /** The pages an agent opened (open_page), by id, each a `p:<id>` tab. */
  readonly pages?: Readonly<Record<string, PaneKeptPage>>
  /** The file open in its Files (at a line, when one was asked for); absent while the tree shows. */
  readonly file?: { readonly path: string; readonly line?: number }
}

/**
 * A page an agent opened beside itself, and its tab's title: an HTML file on a
 * machine, or an https address (a dev server, say) the person's browser loads.
 */
export type PaneKeptPage = {
  readonly address?: string
  readonly events?: PageEventsConfig
  /** When an agent last opened it (ms), for the Library's order. */
  readonly openedAt?: number
} & (
  | {
      readonly path: string
      readonly folder?: boolean
      readonly nonce?: string
      /** The machine the file is on; absent: this one. */
      readonly host?: string
      readonly title: string
    }
  | { readonly url: string; readonly title: string }
)

/** An address a page may show: https only, as throne's own page is. */
export const pageUrlOk = (url: string): boolean => {
  if (url.length > 2048) return false
  try {
    return new URL(url).protocol === "https:"
  } catch {
    return false
  }
}

export const paneShare = { min: 0.3, max: 0.8 } as const
const tabsLimit = 32
const pageId = /^[a-z0-9]{1,32}$/
const isTab = (tab: unknown): tab is string =>
  tab === "files" ||
  tab === "asks" ||
  (typeof tab === "string" && (/^t:.{1,256}$/.test(tab) || /^p:[a-z0-9]{1,32}$/.test(tab)))
/** An older throne's Changes tab is the Files tab, showing what changed. */
const tabOf = (tab: unknown): unknown => (tab === "changes" ? "files" : tab)

/** A pane's pages as kept: only those its tabs still hold, each with a path and a title. */
const keptPages = (
  raw: unknown,
  tabs: ReadonlyArray<string>,
): Readonly<Record<string, PaneKeptPage>> => {
  if (typeof raw !== "object" || raw === null) return {}
  return Object.fromEntries(
    Object.entries(raw).flatMap(([id, one]): Array<[string, PaneKeptPage]> => {
      if (!pageId.test(id) || !tabs.includes(`p:${id}`)) return []
      if (typeof one !== "object" || one === null) return []
      const o = one as Record<string, unknown>
      const title = typeof o.title === "string" && o.title !== "" ? o.title.slice(0, 120) : "Page"
      // Only open_page writes these fields. UI patches change the tab list.
      const details = {
        title,
        ...(typeof o.address === "string" ? { address: o.address } : {}),
        ...(typeof o.openedAt === "number" && Number.isFinite(o.openedAt)
          ? { openedAt: o.openedAt }
          : {}),
        ...(o.events && typeof o.events === "object"
          ? { events: o.events as PageEventsConfig }
          : {}),
      }
      if (typeof o.url === "string")
        return pageUrlOk(o.url) ? [[id, { url: o.url, ...details }]] : []
      if (typeof o.path !== "string" || !o.path.startsWith("/") || o.path.length > pathLimit)
        return []
      const host = typeof o.host === "string" && o.host !== "" ? { host: o.host } : {}
      return [
        [
          id,
          {
            path: o.path,
            ...host,
            ...details,
            ...(o.folder === true ? { folder: true } : {}),
            ...(typeof o.nonce === "string" ? { nonce: o.nonce } : {}),
          },
        ],
      ]
    }),
  )
}

/** One page's pane as kept: only fields that make sense. */
const keptPane = (raw: unknown): PaneKept | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined
  const o = raw as Record<string, unknown>
  const file = o.file as { path?: unknown; line?: unknown } | null | undefined
  const tabs = Array.isArray(o.tabs)
    ? [...new Set(o.tabs.map(tabOf).filter(isTab))].slice(0, tabsLimit)
    : []
  const selected = tabOf(o.selected)
  const changesShown =
    o.filesView === "changes" || (o.selected === "changes" && o.filesView === undefined)
  const kept: PaneKept = {
    ...(o.orientation === "beside" || o.orientation === "below"
      ? { orientation: o.orientation }
      : {}),
    ...(typeof o.size === "number" && Number.isFinite(o.size)
      ? {
          size: Math.round(Math.min(paneShare.max, Math.max(paneShare.min, o.size)) * 1000) / 1000,
        }
      : {}),
    ...(tabs.length > 0 ? { tabs } : {}),
    ...(isTab(selected) ? { selected } : {}),
    ...(changesShown ? { filesView: "changes" as const } : {}),
    ...(typeof o.hidden === "boolean" ? { hidden: o.hidden } : {}),
    ...(() => {
      const pages = keptPages(o.pages, tabs)
      return Object.keys(pages).length > 0 ? { pages } : {}
    })(),
    ...(typeof file === "object" &&
    file !== null &&
    typeof file.path === "string" &&
    file.path !== "" &&
    file.path.length <= pathLimit
      ? {
          file: {
            path: file.path,
            ...(typeof file.line === "number" && Number.isFinite(file.line) && file.line > 0
              ? { line: Math.floor(file.line) }
              : {}),
          },
        }
      : {}),
  }
  return Object.keys(kept).length > 0 ? kept : undefined
}

/**
 * A page's right sidebar as an older throne kept it, as its pane: an open
 * sidebar is its tab in the side area, with the file its Files showed.
 */
const paneOfSidebar = (raw: unknown): PaneKept | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined
  const o = raw as Record<string, unknown>
  const tab = o.tab === "changes" ? "changes" : "files"
  return keptPane({
    ...(o.open === true ? { tabs: [tab], selected: tab } : {}),
    file: o.file,
  })
}

const keptPanes = (
  raw: unknown,
  keep: (one: unknown) => PaneKept | undefined = keptPane,
): ReadonlyArray<readonly [string, PaneKept]> =>
  typeof raw !== "object" || raw === null
    ? []
    : Object.entries(raw).flatMap(([page, one]) => {
        const kept = keep(one)
        return kept ? [[page, kept] as const] : []
      })

/** How many pages' panes are kept; the least recently set go first. */
export const panesLimit = 500
const pathLimit = 4096

/** The longest draft prompt kept, in characters. */
export const draftLimit = 64 * 1024

/** How many agents' views are kept; the least recently set go first. */
export const agentViewLimit = 500

const uiStateKey = "ui_state"

/** Publishing survives closing the tab. The saved source also identifies the event recipient. */
export async function sharedPage(store: Db, page: string, id: string) {
  const row = await store.get<{ source: string | null }>(
    "SELECT source FROM shares WHERE page<>'@docs' AND page=? AND page_id=? AND status<>'deleting'",
    page,
    id,
  )
  return row?.source ? (JSON.parse(row.source) as PaneKeptPage) : undefined
}
export const readUiState = async (store: Db): Promise<UiState> => {
  const row = await store.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", uiStateKey)
  if (!row) return { folded: {} }
  try {
    const parsed = JSON.parse(row.value) as Partial<UiState> & { readonly sidebars?: unknown }
    // Kept by an older throne as right sidebars: read as panes until the next change writes them.
    const panes =
      parsed.panes === undefined
        ? keptPanes(parsed.sidebars, paneOfSidebar)
        : keptPanes(parsed.panes)
    return {
      folded: typeof parsed.folded === "object" && parsed.folded !== null ? parsed.folded : {},
      ...(parsed.agentOrder === "priority" || parsed.agentOrder === "grouped"
        ? { agentOrder: parsed.agentOrder }
        : {}),
      ...(typeof parsed.agentView === "object" && parsed.agentView !== null
        ? {
            agentView: Object.fromEntries(
              Object.entries(parsed.agentView).filter(
                ([, view]) => view === "chat" || view === "terminal",
              ),
            ),
          }
        : {}),
      ...(parsed.newAgentView === "chat" || parsed.newAgentView === "terminal"
        ? { newAgentView: parsed.newAgentView }
        : {}),
      ...(panes.length > 0 ? { panes: Object.fromEntries(panes) } : {}),
      ...(typeof parsed.draft === "string" && parsed.draft !== "" ? { draft: parsed.draft } : {}),
    }
  } catch {
    return { folded: {} }
  }
}
const writeUiState = async (store: Db, next: UiState): Promise<void> => {
  const value = JSON.stringify(next)
  if (value.length > 64 * 1024 + draftLimit * 2)
    throw new ActionError("the UI's state is too large to keep")
  await store.run(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    uiStateKey,
    value,
  )
}

export async function movePageTab(
  store: Db,
  from: string,
  page: string,
  id: string,
  address: string,
) {
  const now = await readUiState(store),
    pane = now.panes?.[from],
    opened = pane?.pages?.[id]
  if (!pane || !opened) return
  const pages = { ...pane.pages }
  delete pages[id]
  const tabs = (pane.tabs ?? []).filter((t) => t !== `p:${id}`)
  const { selected, ...rest } = pane
  await writeUiState(store, {
    ...now,
    panes: {
      ...now.panes,
      [from]: {
        ...rest,
        pages,
        tabs,
        ...(selected && tabs.includes(selected) ? { selected } : {}),
      },
    },
  })
  revokePageToken(store, from, id)
  await moveLibraryPage(store, from, page, id)
  await keepOpenedPage(store, page, id, { ...opened, address })
}

type ForgetPage = (page: string, id?: string, ownerRef?: string) => Promise<void>

// Closing a tab and evicting one at the pane limit both retire its event queue.
async function forgetClosed(store: Db, before: UiState, after: UiState, forget?: ForgetPage) {
  const work: Promise<void>[] = []
  for (const [page, pane] of Object.entries(before.panes ?? {})) {
    if (!pane.pages) continue
    const left = after.panes?.[page]?.pages
    if (!left && forget) work.push(forget(page))
    for (const id of Object.keys(pane.pages)) {
      if (left && Object.hasOwn(left, id)) continue
      revokePageToken(store, page, id)
      if (left && forget) work.push(forget(page, id))
    }
  }
  await Promise.all(work)
}

export function setPageDelivery(
  store: Db,
  page: string,
  id: string,
  deliver: NonNullable<PageEventsConfig["deliver"]>,
) {
  return store.tx(async () => {
    const now = await readUiState(store)
    const pane = now.panes?.[page]
    const opened = pane?.pages?.[id]
    if (!opened || !Object.hasOwn(pane!.pages!, id)) throw new ActionError("no such page", 404)
    const pages = { ...pane?.pages, [id]: { ...opened, events: { ...opened.events, deliver } } }
    await writeUiState(store, { ...now, panes: { ...now.panes, [page]: { ...pane, pages } } })
  })
}

/**
 * A page an agent opened (open_page), kept in its page's pane: its tab added
 * (or the same file's again), shown, and the side area brought back if it was
 * put away. Kept whether or not anyone is looking, so it is there when they do.
 */
export const keepOpenedPage = (
  store: Db,
  page: string,
  id: string,
  opened: PaneKeptPage,
  forget?: ForgetPage,
  /** Who opened it, by title, for the Library. */
  owner?: string,
): Promise<number> =>
  store.tx(async () => {
    const now = await readUiState(store)
    const panes = new Map(Object.entries(now.panes ?? {}))
    const had = panes.get(page) ?? {}
    panes.delete(page)
    const tab = `p:${id}`
    const stamped = { openedAt: Date.now(), ...opened }
    await keepLibraryPage(store, page, id, stamped, owner)
    const tabs = had.tabs?.includes(tab) ? had.tabs : [...(had.tabs ?? []), tab]
    const { hidden: _, ...rest } = had
    const merged = keptPane({
      ...rest,
      tabs: tabs.slice(-tabsLimit),
      selected: tab,
      // A move between panes keeps its time; an open is stamped now.
      pages: { ...had.pages, [id]: stamped },
    })
    if (merged) panes.set(page, merged)
    const next = { ...now, panes: Object.fromEntries([...panes].slice(-panesLimit)) }
    await writeUiState(store, next)
    await forgetClosed(store, now, next, forget)
    return stamped.openedAt
  })

const themesLimit = 64
const storedLimit = 512 * 1024

/** Turns a module's own refusal into the action's. */
let cachedCredits: { readonly at: number; readonly credits: Credits } | undefined

/** As a usage entry: the share of the grant spent, with the dollars beside it. */
const creditsProvider = (credits: Credits): UsageProvider => {
  const since = Date.parse(credits.since)
  const renews = Date.parse(credits.renews)
  const windowMs = renews - since
  return {
    name: "API",
    plan: "credits",
    limits: [
      {
        label: "credits",
        percent:
          credits.grantUsd > 0 ? Math.min(100, (credits.spentUsd / credits.grantUsd) * 100) : 0,
        resetsAt: credits.renews,
        elapsedPct: Math.min(100, Math.max(0, ((Date.now() - since) / windowMs) * 100)),
        windowMs,
        amount: {
          remainingUsd: credits.remainingUsd,
          grantUsd: credits.grantUsd,
          source: credits.source,
          ...(credits.error ? { error: credits.error } : {}),
        },
      },
    ],
  }
}

const refusing = async <A>(run: () => A | Promise<A>): Promise<A> => {
  try {
    return await run()
  } catch (error) {
    if (error instanceof AccessError || error instanceof PushError) {
      throw new ActionError(error.message, error.status)
    }
    if (error instanceof ProjectError) throw new ActionError(error.message)
    throw error
  }
}

export function settingsActions(deps: SettingsDeps): ReadonlyArray<ThroneAction> {
  const themeStore = deps.themes ?? new ThemeStore()
  const { store, access } = deps
  /** The credits, when the Claude API is set up at all; read at most every five minutes. */
  const creditsNow = async (): Promise<Credits | undefined> => {
    const settings = await readClaudeApi(deps.store)
    if (!settings.key && !settings.adminKey) return undefined
    if (cachedCredits && Date.now() - cachedCredits.at < 5 * 60_000) return cachedCredits.credits
    const credits = await readCredits(settings, resolveRef)
    cachedCredits = { at: Date.now(), credits }
    return credits
  }
  const push = (): AdminPush => {
    if (!deps.push) throw new ActionError("Web Push needs chat, which is not running", 503)
    return deps.push
  }

  return [
    // ---- appearance ---------------------------------------------------------------
    action({
      name: "get_theme_schema",
      description:
        "The JSON Schema (draft 2020-12) a throne theme conforms to, with an example: the interface's colour roles, the terminals' 16 ANSI colours, and optional faces and grain, each field described. Write a theme to it, then import it in Settings › Appearance or save it with set_appearance.",
      method: "GET",
      path: "theme/schema.json",
      run: () => themeJsonSchema(),
    }),
    action({
      name: "get_appearance",
      description:
        "The UI's appearance, kept by throne for every browser: the mode (system, light, dark), the theme for each scheme, each theme's texture, backdrop and dim; and the person's own themes, read from their files in ~/.config/throne/themes (themesDir), with what is wrong with any file that is not a theme (themeProblems).",
      method: "GET",
      path: "appearance",
      run: async () => {
        const appearance = await readStoredAppearance(store, themeStore)
        const listing = themeStore.list()
        return {
          appearance,
          themes: listing.themes,
          themesDir: shownDir(listing.dir),
          themeProblems: listing.problems,
        }
      },
    }),
    action({
      name: "update_appearance",
      description:
        "Replace the UI's appearance whole: the mode, the light and dark themes, each theme's preferences. The person's own themes it carries are written to their files in ~/.config/throne/themes when they differ from what throne served; none is deleted here (delete_theme does that).",
      method: "PUT",
      path: "appearance",
      input: S.Struct({ appearance: Appearance, themes: S.Array(Theme) }),
      run: async ({ appearance, themes }) => {
        if (themes.length > themesLimit) throw new ActionError(`at most ${themesLimit} themes`)
        const wrong = textProblem(appearance.text)
        if (wrong) throw new ActionError(wrong)
        const ids = new Set<string>()
        for (const theme of themes) {
          const id = theme.id
          if (
            typeof id !== "string" ||
            !/^[A-Za-z0-9_-]{1,64}$/.test(id) ||
            typeof theme.name !== "string"
          ) {
            throw new ActionError("a theme has an id (letters, digits, _ and -) and a name")
          }
          if (ids.has(id)) throw new ActionError(`two themes are ${id}`)
          ids.add(id)
        }
        const value = JSON.stringify({ appearance })
        if (value.length > storedLimit) throw new ActionError("the appearance is too large to keep")
        // Themes still in the row (a throne before files) move first, so this write keeps none.
        await readStoredAppearance(store, themeStore)
        await store.run(
          "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          appearanceKey,
          value,
        )
        const refused = themeStore.saveFromPage(themes)
        void deps.claudeTheme?.sync()
        if (refused.length > 0) throw new ActionError(`not saved: ${refused.join(" · ")}`)
        return { appearance, themes: themeStore.list().themes }
      },
    }),
    action({
      name: "report_scheme",
      description:
        "Tell throne which scheme (light or dark) a screen shows now. In Settings › Appearance's follow mode, Claude Code's theme (~/.claude/themes/throne.json) follows the last one reported, repainting every running session; with screen, the omp agents that screen launched follow it too.",
      method: "POST",
      path: "appearance/scheme",
      input: S.Struct({ scheme: S.Literals(["light", "dark"]), screen: optional(S.String) }),
      run: async ({ scheme, screen }) => {
        await deps.claudeTheme?.report(scheme)
        if (screen) await deps.claudeTheme?.reportScreen(screen, scheme)
        return { scheme: (await deps.claudeTheme?.scheme()) ?? scheme }
      },
    }),
    action({
      name: "list_themes",
      description:
        "The person's own themes: every theme file in ~/.config/throne/themes (each a throne theme, see get_theme_schema), and what is wrong with any file there that is not one. Throne's own two (execution-associates, ocai) are built in and not listed. You may also write a theme there yourself as <id>.json matching the schema; throne reads the folder as it changes.",
      method: "GET",
      path: "themes",
      run: () => {
        const listing = themeStore.list()
        return {
          dir: shownDir(listing.dir),
          themes: listing.themes,
          problems: listing.problems,
        }
      },
    }),
    action({
      name: "get_theme",
      description: "One of the person's own themes, by its id, as its file has it.",
      method: "GET",
      path: "themes/:id",
      input: S.Struct({ id: S.String }),
      run: ({ id }) => {
        const theme = themeStore.get(id)
        if (!theme) throw new ActionError(`no theme ${id}`)
        return { theme }
      },
    }),
    action({
      name: "get_theme_brief",
      description:
        "The brief for an agent designing one of the person's own themes beside throne's theme editor: the file it edits, the schema, the contrast it keeps and how to work with the person. The theme editor's agent reads it first.",
      method: "GET",
      path: "themes/:id/brief",
      input: S.Struct({ id: S.String }),
      run: ({ id }) => {
        const listing = themeStore.list()
        const found = listing.themes.find((one) => one.id === id)
        if (!found) throw new ActionError(`no theme ${id}`)
        return { brief: themeAgentBrief(found, join(listing.dir, found.file)) }
      },
    }),
    action({
      name: "save_theme",
      description:
        "Create or replace one of the person's own themes: a throne theme (get_theme_schema), written to ~/.config/throne/themes/<id>.json. Refused with every problem at once when it does not match the schema. Writing that file directly does the same.",
      method: "PUT",
      path: "themes/:id",
      input: S.Struct({ id: S.String, theme: S.Unknown }),
      run: ({ id, theme }) => {
        if (typeof theme !== "object" || theme === null || (theme as { id?: unknown }).id !== id)
          throw new ActionError("the theme's id is the one in the path")
        const saved = themeStore.save(theme)
        if (!saved.ok) throw new ActionError(saved.problems.join(" · "))
        // Claude Code's colours come from the theme in use, which this may be.
        void deps.claudeTheme?.sync()
        return { theme: saved.theme }
      },
    }),
    action({
      name: "delete_theme",
      description:
        "Delete one of the person's own themes: its file in ~/.config/throne/themes goes. A scheme that used it falls back to throne's own.",
      method: "DELETE",
      path: "themes/:id",
      input: S.Struct({ id: S.String }),
      run: ({ id }) => {
        if (!themeStore.remove(id)) throw new ActionError(`no theme ${id}`)
        void deps.claudeTheme?.sync()
        return { ok: true }
      },
    }),

    // ---- usage ---------------------------------------------------------------------
    action({
      name: "get_usage",
      description:
        "Claude Code's usage windows on this machine's sign-in: the 5-hour block, the 7-day window and a model's weekly limit, each with its percent used, when it resets and how far through it is. With Codex usage on (Settings › Appearance › Footer), Codex's 5-hour and weekly windows on this machine's ChatGPT login too. `host` is the CPU, RAM and disk this machine has in use, as percents.",
      method: "GET",
      path: "usage",
      run: async () => {
        const appearance = (await readStoredAppearance(store, themeStore)) as {
          codexUsage?: unknown
        }
        const [providers, codex, credits, host] = await Promise.all([
          deps.usage.read(),
          appearance.codexUsage === true ? deps.usage.readCodex() : undefined,
          creditsNow(),
          readHostStats().catch(() => undefined),
        ])
        return {
          ...(host ? { host } : {}),
          providers: [
            ...providers,
            ...(codex ? [codex] : []),
            ...(credits ? [creditsProvider(credits)] : []),
          ],
        }
      },
    }),

    // ---- projects ------------------------------------------------------------------
    action({
      name: "get_project_roots",
      description:
        "The folders throne looks in for git repositories, which the new-agent dialog offers (each repository one or two levels down).",
      method: "GET",
      path: "projects/roots",
      run: async () => ({ roots: await deps.projectList.roots() }),
    }),
    action({
      name: "set_project_roots",
      description:
        "Replace the folders throne looks in for git repositories, one each: ~ is the home folder, and each must then be absolute. The folders themselves are not touched. Returns the folders.",
      method: "PUT",
      path: "projects/roots",
      input: S.Struct({ roots: S.Array(S.String) }),
      run: ({ roots }) => refusing(async () => ({ roots: await deps.projectList.setRoots(roots) })),
    }),

    // ---- the Claude API: agents on its monthly credits --------------------------------
    action({
      name: "get_claude_api",
      description:
        "The Claude API settings for agents on the Agent SDK (billed to the plan's monthly API credits): the API key's reference, the Admin API key's reference (reads the organization's spend for the credits shown in the footer), the monthly grant in dollars and the day it renews. References only: never a key.",
      method: "GET",
      path: "claude-api",
      run: () => readClaudeApi(deps.store),
    }),
    action({
      name: "set_claude_api",
      description:
        'Change the Claude API settings; what is not given stays. key and adminKey are references (op://vault/item/field or env:NAME) to keys of the Console organization linked to the plan; "" clears one. grantUsd is the monthly grant (Ultra 200, Max 100); cycleDay the day of the month it renews (1 to 28).',
      method: "PUT",
      path: "claude-api",
      input: S.Struct({
        key: optional(S.String),
        adminKey: optional(S.String),
        grantUsd: optional(S.Number),
        cycleDay: optional(S.Number),
      }),
      run: async ({ key, adminKey, grantUsd, cycleDay }) => {
        const current = await readClaudeApi(deps.store)
        const ref = (value: string | undefined, kept: string, what: string) => {
          if (value === undefined) return kept
          if (value.trim() === "") return ""
          const made = keyReference(value)
          if (!made)
            throw new ActionError(`${what} is a reference: op://vault/item/field or env:NAME`)
          return made
        }
        if (grantUsd !== undefined && !(grantUsd >= 0 && grantUsd <= 100_000))
          throw new ActionError("grantUsd is a dollar amount")
        if (
          cycleDay !== undefined &&
          !(Number.isInteger(cycleDay) && cycleDay >= 1 && cycleDay <= 28)
        )
          throw new ActionError("cycleDay is a day of the month, 1 to 28")
        cachedCredits = undefined
        return await writeClaudeApi(deps.store, {
          key: ref(key, current.key, "key"),
          adminKey: ref(adminKey, current.adminKey, "adminKey"),
          grantUsd: grantUsd ?? current.grantUsd,
          cycleDay: cycleDay ?? current.cycleDay,
        })
      },
    }),
    action({
      name: "get_credits",
      description:
        "The plan's monthly API credits this cycle: the grant, what was spent, what remains (computed: no Anthropic API gives the balance), when it renews, and whose spend it is (the organization's through the Admin API, or throne's own agents only).",
      method: "GET",
      path: "credits",
      run: async () => ({ credits: (await creditsNow()) ?? null }),
    }),

    // ---- the UI's own state ---------------------------------------------------------
    action({
      name: "get_ui_state",
      description:
        "What the UI keeps across restarts, browser tabs and devices: which sidebar sections and groups are folded (folded, by section), how the agents are listed (agentOrder: priority or grouped), whether each agent shows its Chat or its Terminal (agentView, by agent id), what an agent opens on until it is switched (newAgentView: chat or terminal, the Chat when absent; Settings › Agents), each page's pane (panes, by agent id or bot:<name>: orientation beside or below, absent as the window's width decides; size, the agent's share 0.3-0.8; tabs, the side area's tabs in order, files, t:<terminal address> or p:<page id>; selected, the tab shown; hidden, the side area put away (true, its tabs kept) or shown (false) as last chosen, absent shown while it holds more than its Files; filesView, changes when its Files show what changed; pages, the pages its agent opened (open_page) by id; file, the one its Files show; a page that kept nothing shows the agent alone), and the new-agent dialog's prompt typed but not yet sent (draft).",
      method: "GET",
      path: "ui-state",
      run: () => readUiState(store),
    }),
    action({
      name: "update_ui_state",
      description:
        "Change the UI's kept state: each folded entry replaces that section's (false unfolds it), agentOrder replaces the order, each agentView entry sets that agent's view (chat or terminal; null forgets it; the 500 most recently set are kept), newAgentView sets what an agent opens on until it is switched (chat or terminal), each panes entry sets fields of one page's pane (by agent id or bot:<name>: orientation, size, tabs, selected, hidden, filesView (tree or changes), file as {path, line}; a null field forgets it, a null entry forgets the page; the 500 most recently set are kept), draft replaces the new-agent dialog's unsent prompt (null or empty clears it; at most 65536 characters); what is not given stays. Returns the whole state.",
      method: "PATCH",
      path: "ui-state",
      input: S.Struct({
        folded: optional(S.Record(S.String, S.Boolean)),
        agentOrder: optional(S.Literals(["priority", "grouped"])),
        agentView: optional(S.Record(S.String, S.NullOr(S.Literals(["chat", "terminal"])))),
        newAgentView: optional(S.Literals(["chat", "terminal"])),
        panes: optional(
          S.Record(
            S.String,
            S.NullOr(
              S.Struct({
                orientation: optional(S.NullOr(S.Literals(["beside", "below"]))),
                size: optional(S.NullOr(S.Number)),
                tabs: optional(S.NullOr(S.Array(S.String))),
                selected: optional(S.NullOr(S.String)),
                hidden: optional(S.NullOr(S.Boolean)),
                filesView: optional(S.NullOr(S.Literals(["tree", "changes"]))),
                file: optional(
                  S.NullOr(S.Struct({ path: S.String, line: optional(S.NullOr(S.Number)) })),
                ),
              }),
            ),
          ),
        ),
        draft: optional(S.NullOr(S.String)),
      }),
      run: ({ folded, agentOrder, agentView, newAgentView, panes, draft }) => {
        if (typeof draft === "string" && draft.length > draftLimit)
          throw new ActionError("the draft prompt is too long to keep")
        return store.tx(async () => {
          const now = await readUiState(store)
          // Set ones move to the end, so the oldest is the first to go past the limit.
          const views = new Map(Object.entries(now.agentView ?? {}))
          for (const [id, view] of Object.entries(agentView ?? {})) {
            views.delete(id)
            if (view !== null) views.set(id, view)
          }
          const kept = [...views].slice(-agentViewLimit)
          // A page's fields merge into what it had; a null field forgets it, a null entry forgets the page.
          const pages = new Map(Object.entries(now.panes ?? {}))
          for (const [page, change] of Object.entries(panes ?? {})) {
            const had = pages.get(page)
            pages.delete(page)
            if (change === null) continue
            const merged = keptPane(
              Object.fromEntries(
                Object.entries({ ...had, ...change }).filter(([, value]) => value !== null),
              ),
            )
            if (merged) pages.set(page, merged)
          }
          const keptPages = [...pages].slice(-panesLimit)
          const next: UiState = {
            folded: Object.fromEntries(
              Object.entries({ ...now.folded, ...folded }).filter(([, on]) => on),
            ),
            ...((agentOrder ?? now.agentOrder) ? { agentOrder: agentOrder ?? now.agentOrder } : {}),
            ...(kept.length > 0 ? { agentView: Object.fromEntries(kept) } : {}),
            ...((newAgentView ?? now.newAgentView)
              ? { newAgentView: newAgentView ?? now.newAgentView }
              : {}),
            ...(keptPages.length > 0 ? { panes: Object.fromEntries(keptPages) } : {}),
            ...(draft === undefined
              ? now.draft
                ? { draft: now.draft }
                : {}
              : draft
                ? { draft }
                : {}),
          }
          await writeUiState(store, next)
          await forgetClosed(store, now, next, deps.forgetPage)
          return next
        })
      },
    }),

    // ---- notifications ------------------------------------------------------------
    action({
      name: "get_push",
      description:
        "The admin's Web Push: this throne's public key, and each device that takes notifications with the kinds it chose (agent_question, agent_permission, bot_ask, bot_down, bot_recovered, agent_notify). Only what is in the Inbox is pushed, and it is closed on the device when it leaves.",
      method: "GET",
      path: "push",
      run: async () => {
        const one = push()
        const key = await one.publicKey()
        return { key: key !== "", public_key: key, devices: await one.devices() }
      },
    }),
    action({
      name: "add_push_device",
      description:
        "Add a browser that takes the admin's notifications, from its Web Push subscription (endpoint and keys). It starts with questions, permissions and bot asks, not finished work.",
      method: "POST",
      path: "push/devices",
      input: S.Struct({
        endpoint: S.String,
        keys: S.Struct({ p256dh: S.String, auth: S.String }),
        name: optional(S.String),
      }),
      run: (args) => refusing(async () => ({ device: await push().add(args) })),
    }),
    action({
      name: "add_push_iphone",
      description:
        "Add throne's iPhone app on a phone as a device that takes the admin's notifications, from its APNs device token. The app calls this itself each time it opens a throne; origin is that throne's address, which a tap on a notification opens.",
      method: "POST",
      path: "push/apns",
      input: S.Struct({
        token: S.String,
        environment: S.Literals(["production", "development"]),
        origin: S.String,
        name: optional(S.String),
      }),
      run: (args) => refusing(async () => ({ device: await push().addApns(args) })),
    }),
    action({
      name: "set_push_kinds",
      description:
        "Choose which kinds of notification a device takes, as the whole map: agent_question, agent_permission, bot_ask, bot_down, bot_recovered, agent_notify. A kind left out is off.",
      method: "PUT",
      path: "push/devices/:id",
      input: S.Struct({ id: S.String, kinds: S.Record(S.String, S.Boolean) }),
      run: ({ id, kinds }) => refusing(async () => ({ device: await push().setKinds(id, kinds) })),
    }),
    action({
      name: "test_push_device",
      description: "Send one device a test notification. Answers how many took it.",
      method: "POST",
      path: "push/devices/:id/test",
      input: S.Struct({ id: S.String }),
      run: ({ id }) => refusing(async () => ({ sent: await push().test(id) })),
    }),
    action({
      name: "remove_push_device",
      description: "Forget a device: it takes no more notifications.",
      method: "DELETE",
      path: "push/devices/:id",
      input: S.Struct({ id: S.String }),
      run: ({ id }) =>
        refusing(async () => {
          await push().remove(id)
          return { ok: true }
        }),
    }),

    // ---- access ------------------------------------------------------------------------
    action({
      name: "get_access",
      description:
        "Throne's front door in Cloudflare Access: whether its API token works, the team, the public hostname, the admins, how long a bot's client stays signed in, and each bot's application with whether it drifted from what throne would set.",
      method: "GET",
      path: "access",
      run: () => refusing(() => access.state()),
    }),
    action({
      name: "reconnect_access",
      description: "Check throne's Cloudflare API token again.",
      method: "POST",
      path: "access/reconnect",
      run: () => refusing(() => access.reconnect()),
    }),
    action({
      name: "update_access",
      description:
        "Set how long a bot's people stay signed in, in hours (1-720; two weeks, 336, unless set); every bot's application follows.",
      method: "PUT",
      path: "access",
      input: S.Struct({ sessionHours: S.Number }),
      run: ({ sessionHours }) =>
        refusing(async () => ({ sessionHours: await access.setSessionHours(sessionHours) })),
    }),
    action({
      name: "fix_bot_access",
      description:
        "Make a bot's Cloudflare Access application at <hostname>/b/<bot>, or set it back in step: its session length and one policy admitting its people and the admins.",
      method: "POST",
      path: "access/bots/:name/fix",
      input: S.Struct({ name: S.String }),
      run: ({ name }) => refusing(() => access.fix(name)),
    }),

    // ---- a bot's people ------------------------------------------------------------
    action({
      name: "list_bot_people",
      description:
        "Who may use a bot besides the admins, where they open it, and its Access application with whether it drifted.",
      method: "GET",
      path: "bots/:name/people",
      input: S.Struct({ name: S.String }),
      run: ({ name }) =>
        refusing(async () => ({
          people: await access.people(name),
          url: access.urlOf(name),
          access: await access.botAccess(name),
        })),
    }),
    action({
      name: "invite_bot_person",
      description:
        "Invite someone to a bot by email: throne adds them to the bot's Access application, so they can sign in at its page.",
      method: "POST",
      path: "bots/:name/people",
      input: S.Struct({ name: S.String, email: S.String }),
      run: ({ name, email }) =>
        refusing(async () => ({ people: await access.invite(name, email) })),
    }),
    action({
      name: "remove_bot_person",
      description:
        "Remove someone from a bot: its Access application stops admitting them at once.",
      method: "DELETE",
      path: "bots/:name/people/:email",
      input: S.Struct({ name: S.String, email: S.String }),
      run: ({ name, email }) =>
        refusing(async () => ({ people: await access.uninvite(name, email) })),
    }),
    action({
      name: "fix_bot_people",
      description: "Set a bot's Access application back in step with its people.",
      method: "POST",
      path: "bots/:name/people/fix",
      input: S.Struct({ name: S.String }),
      run: ({ name }) => refusing(() => access.fix(name)),
    }),
  ]
}

/**
 * What the agent beside the theme editor works by: the file it edits (the one
 * the editor reads, live), the schema, the contrast it keeps, and how to work
 * with the person, who edits the same file and reads this chat in the editor.
 */
export const themeAgentBrief = (
  theme: { readonly id: string; readonly name: string; readonly scheme: string },
  file: string,
): string =>
  [
    `You are designing a throne theme, "${theme.name}" (id ${theme.id}, a ${theme.scheme} theme), together with the person, who has it open in throne's theme editor with this chat beside it.`,
    "",
    `The theme is one JSON file: ${file}. Throne watches its folder: every time you write the file, the person's editor and its preview of throne, a terminal and Claude Code repaint with it at once, and their History gets a step they can undo. The person edits the same file from the editor, so read it again before every change, and change only what you were asked to.`,
    "",
    "Rules:",
    "- Talk with the person here, in this chat: they read it in the editor. Ask your questions as plain text in your reply. Do not use ask_user, the throne Inbox or AskUserQuestion for this work.",
    "- Write the whole file each time, valid JSON that meets the schema at $THRONE_URL/api/theme/schema.json (fetch it once; every field is described there). Keep the id, and keep the scheme unless asked.",
    "- Write it in one step: to a temporary file in the same folder whose name starts with a dot, then mv it over the theme, so the editor never reads half a file.",
    "- Keep it readable: ui.text at 7:1 or more on ui.panelBg, ui.subtext0 at 4.5:1 or more, ui.accent, ui.red, ui.yellow and ui.teal at 4.5:1 or more. Check with a few lines of code before you write.",
    "- Besides colours you can set shape (corners, lines, shadow, focusRing, density), fonts, terminal (cursor, selection, text) and claude (Claude Code's own colours): see the schema.",
    "- The person may name a field as @ui.accent, @ansi.brightBlack, @shape.controls or @claude.planMode: that is its path in the file.",
    "- After each change, say in a line or two what you changed and why. Do not touch any other file in that folder.",
    "",
    "Now read the file, then say in two lines what the theme is like now and ask what the person wants it to become.",
  ].join("\n")
