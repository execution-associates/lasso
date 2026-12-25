// Every row of Settings, section by section: the one list the sections, the
// search in the header and the command palette are drawn from. `words` are the
// fields inside a row, by their labels, so searching for a field finds its row.
import type { SettingsSection } from "../routes.ts"

export interface SettingsRow {
  readonly section: SettingsSection
  readonly id: string
  readonly title: string
  readonly words: ReadonlyArray<string>
  /** Too big to open in place: it has a page of its own under its section. */
  readonly page?: true
}

export const settingsSections: ReadonlyArray<{
  readonly id: SettingsSection
  readonly label: string
}> = [
  { id: "appearance", label: "Appearance" },
  { id: "agents", label: "Agents" },
  { id: "models", label: "Models" },
  { id: "notifications", label: "Notifications" },
  { id: "connections", label: "Connections" },
  { id: "server", label: "Server" },
]

const row = (
  section: SettingsSection,
  id: string,
  title: string,
  words: ReadonlyArray<string>,
): SettingsRow => ({ section, id, title, words })
const page = (
  section: SettingsSection,
  id: string,
  title: string,
  words: ReadonlyArray<string>,
): SettingsRow => ({ section, id, title, words, page: true })

const text = ["Font", "Size", "Weight", "Line height", "Letter spacing"]

export const settingsRows: ReadonlyArray<SettingsRow> = [
  row("appearance", "mode", "Mode", ["System, Light, Dark"]),
  page("appearance", "themes", "Themes", [
    "Light theme",
    "Dark theme",
    "New theme",
    "Import a theme",
    "Theme schema",
  ]),
  row("appearance", "background", "Background", [
    "Texture",
    "Backdrop",
    "Moving backdrop",
    "Liquid glass",
    "Surface opacity",
    "Dimming",
  ]),
  row("appearance", "chat-text", "Chat text", [...text, "Line length"]),
  row("appearance", "terminal-text", "Terminal text", [...text, "Bold weight"]),
  row("appearance", "send", "Send with", ["Enter or ⌘/Ctrl+Enter"]),
  row("appearance", "shortcuts", "Keyboard shortcuts", ["Change, Remove, Reset"]),
  row("appearance", "claude-theme", "Claude Code theme", ["Follow throne, Set at launch"]),
  row("appearance", "codex-usage", "Show Codex usage", ["Footer"]),

  row("agents", "new", "New agents", ["Default machine", "Default view"]),
  row("agents", "repos", "Repo folders", ["Git repos directories"]),
  row("agents", "naming", "Naming", [
    "Auto-title new agents and terminals",
    "Endpoint",
    "API key",
    "Naming model",
  ]),
  row("agents", "profiles", "Profiles", ["Auth token", "Main model", "More variables"]),
  row("agents", "subagents", "Subagents", ["Effort"]),
  row("agents", "updates", "Claude Code updates", ["Time of day", "Timezone"]),
  row("agents", "advanced", "Advanced", [
    "Start in a login shell",
    "Mod folder",
    "Administrator in chat",
  ]),

  row("models", "providers", "Providers", ["Add a provider"]),
  row("models", "claude-api", "Claude API", [
    "API key",
    "Admin API key",
    "Monthly grant",
    "Renews on day",
  ]),
  row("models", "decisions", "Decision models", [
    "Jev, Clef, Gemini Decision",
    "Add a decision model",
  ]),
  row("models", "fallbacks", "Fallbacks", ["Retries first", "Rest", "Afterwards"]),

  row("notifications", "devices", "Devices", ["Turn on for this browser", "Push key"]),
  row("notifications", "bots", "Bot alerts", [
    "Alert when a bot goes down or stops listening",
    "Push to your devices",
    "Push when a bot recovers too",
    "Default channels",
    "Down after (minutes)",
    "Up after (minutes)",
    "Remind every (minutes)",
    "Reminders at most",
    "Handle within (minutes)",
    "Link base",
    "Recent alerts",
  ]),
  row("notifications", "channels", "Alert channels", ["Webhook, Slack, Discord, heartbeat"]),
  row("notifications", "plan", "Plan briefs", [
    "Weekday brief",
    "Friday project updates",
    "Plan time zone",
  ]),
  row("notifications", "typing", "Typing into terminals", [
    "Type answers into terminals",
    "Type page events into terminals",
    "Page event quiet time (seconds)",
  ]),
  row("notifications", "advanced", "Advanced", [
    "Push contact",
    "APNs key",
    "APNs key id",
    "APNs team",
    "iPhone app bundle id",
    "Ask event log",
  ]),

  page("connections", "gateway", "MCP gateway", [
    "Servers",
    "Access for bots and agents",
    "Skills",
    "Connect a client",
  ]),
  page("connections", "secrets", "Secrets", ["Keys for agents, bots and jobs"]),
  row("connections", "vaults", "Linked vaults", ["1Password"]),
  row("connections", "calendar", "Calendar", ["CalDAV address", "Login"]),
  row("connections", "cloudflare", "Cloudflare", [
    "Sharing token",
    "Cloudflare API token",
    "Cloudflare account",
  ]),
  row("connections", "shares", "Shared Pages and Docs", ["Unshare"]),

  row("server", "machines", "Machines", ["Add a machine", "ssh target"]),
  row("server", "remote", "Remote access", ["Public host name", "Set up with Cloudflare"]),
  row("server", "admins", "Admins", ["Who reaches everything"]),
  row("server", "process", "This process", ["Port", "Listeners"]),
  row("server", "advanced", "Advanced", [
    "Access team",
    "Application audiences",
    "Access listener port",
    "Service tokens",
    "Host names",
  ]),
  page("server", "log", "Log", [
    "Pushes, Messages, Tool calls",
    "MCP servers kept",
    "Kept out",
    "Tools kept by name only",
    "Bots that search all of it",
  ]),
  row("server", "export", "Export to Duet", ["Export Plan and the Library"]),
]

/** A row by its section and id. */
export const settingsRowOf = (section: SettingsSection, id: string): SettingsRow | undefined =>
  settingsRows.find((one) => one.section === section && one.id === id)

export const sectionLabel = (section: SettingsSection): string =>
  settingsSections.find((one) => one.id === section)?.label ?? section

export interface FoundSetting {
  readonly row: SettingsRow
  /** The field inside the row that matched, by its label; null for the row itself. */
  readonly field: string | null
}

/**
 * What a search finds: rows whose section and title hold every word, then the
 * fields that do. A row called Advanced is found by its fields alone.
 */
export const findSettings = (query: string): ReadonlyArray<FoundSetting> => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const holds = (value: string) => words.every((word) => value.toLowerCase().includes(word))
  const rows = settingsRows
    .filter((one) =>
      one.id === "advanced" ? holds(one.title) : holds(`${sectionLabel(one.section)} ${one.title}`),
    )
    .map((one) => ({ row: one, field: null }))
  const fields = settingsRows.flatMap((one) =>
    one.words.filter(holds).map((field) => ({ row: one, field })),
  )
  return [...rows, ...fields]
}
