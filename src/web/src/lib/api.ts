// Typed wrappers around lasso's Go HTTP API. Every endpoint the original
// index.html called via fetch() lives here, so components never build URLs by
// hand. Paths are same-origin (the Go server, or Vite's dev proxy onto it).
//
// Every request goes through hostFetch, which attaches THIS tab's host
// (lib/host.ts). That is what lets two tabs sit on two machines: the server
// holds no active host any more, so a handler learns which one to run against
// from the request itself.

import { clientID } from "./client-id"
import { hostFetch } from "./host"
import { trackAgentCreated, trackFeature } from "./telemetry"

export interface ActiveState {
  cwd?: string
  pane_id?: string
  panes_rev?: number
  theme_rev?: number
  // The host this stream is for ("local" or an ssh-config alias) and its URL
  // path segment, which addresses that host's terminals at /terminal/<slug>/.
  // The slug is served rather than derived here because the server disambiguates
  // aliases that sanitize to the same string.
  host?: string
  host_slug?: string
  // Bumps whenever the persisted UI prefs change (any tab saving /api/ui-state)
  // so every open tab refetches and converges.
  ui_state_rev?: number
  // Which client_id may resize this host's shared terminal right now; "" means
  // the claim is free and the next tab whose human acts takes it. See
  // lib/term-claim.ts.
  term_owner?: string
  // The host `cwd` lives on — normally the active host, but the focused pane
  // may be an ssh window onto another host's herdr, in which case this is that
  // host and file/diff requests must address it explicitly.
  cwd_host?: string
  // Bumps on every plugin state change (discovered, enabled, disabled, trusted,
  // its MCP child starting or dying) so every open tab refetches /api/plugins.
  // Server-level, like ui_state_rev: absent on an older server.
  plugins_rev?: number
  // Bumps on every change to any chat's "Up next" queue, so every open tab
  // re-reads the chat it shows. Server-level; absent on an older server.
  chat_queue_rev?: number
}

// One ssh-config host as a herdr target. Selectable in the footer switcher only
// when reachable && running && compatible; otherwise greyed out with `err`.
// A host row whose probe hasn't produced a verdict. Absent `state` means the
// probe completed and reachable/running/compatible are authoritative;
// "probing" means one is still in flight and "timeout" means it ran out of
// budget. Neither says the host is down — rendering them as failures is how a
// healthy-but-slow machine used to get dropped from the switcher.
export type HostState = "probing" | "timeout"

// One browser attached to this lasso, from /api/clients.
export interface ClientRow {
  id: string
  host: string
  user_agent?: string
  addr?: string
  // >1 only while a tab is moving host and briefly holds two SSE streams.
  streams: number
  connected_at: string
  owns_terminal: boolean
  self?: boolean
}

// Per-host outcome of a manual "Sync now". A host that is unreachable or still
// probing is not attempted at all, so it appears in no row — the button reports
// what it tried, not what it skipped.
// The acknowledgement of a manual "Sync now". The push itself runs on the server
// (fourteen hosts measured 40s, too long to hold a request open), so this only
// says it STARTED and how many hosts it is going to; the outcome arrives as a
// notice toast when the fanout finishes.
export interface ThemeSyncStarted {
  started: boolean
  theme: string
  hosts: number
}

export interface ClientsPayload {
  clients: ClientRow[]
  // Streams from a client too old to send a client_id. They can't be told apart,
  // so they're counted rather than listed.
  unidentified: number
}

export interface HostInfo {
  alias: string
  // Effective ssh HostName / User the alias resolves to. hostname lets the UI
  // group aliases that point at one physical box (and fold loopback aliases
  // under the local host); user distinguishes multiple accounts on that box.
  hostname: string
  user: string
  reachable: boolean
  running: boolean
  version: string
  protocol: number
  socket: string
  compatible: boolean
  err?: string
  state?: HostState
  // RFC3339 timestamp of the last COMPLETED probe; absent until one finishes.
  checked_at?: string
  // The host has a NEWER herdr installed than the server it is running (herdr's
  // own server_binary_stale). `version` is the RUNNING server's, so without this
  // such a host is indistinguishable from one that is simply behind — and the
  // two need opposite things: an update, or a restart of that host's herdr.
  // Only a restart fixes it, since herdr's updater short-circuits on "already
  // up to date" and never offers the swap again.
  stale?: boolean
}

export interface HostsPayload {
  active: string
  local: { version: string; protocol: number; hostname: string; user: string }
  hosts: HostInfo[]
  // True while at least one host is still being probed — the cue to poll again
  // shortly, since the list is a partial answer that will fill in.
  probing: boolean
}

// One usage quota window (5-hour block, weekly rolling, …). `percent` is 0–100.
// `resetsAt` is RFC3339 (the frontend formats it relative to now so countdowns
// stay live between polls). `countdown` marks short windows shown as "18m left"
// vs a reset date. `elapsedPct` is 0–100 for how far through the window we are
// (the pace notch on the usage bar), or -1 if the window length is unknown.
export interface UsageLimit {
  label: string
  percent: number
  resetsAt?: string
  countdown?: boolean
  elapsedPct: number
}

export interface UsageProvider {
  name: string
  plan?: string
  limits: UsageLimit[]
  err?: string
}

export interface UsagePayload {
  providers: UsageProvider[]
  updatedAt: string
}

// Providers the backend knows how to meter. Kept here so the footer, the Usage
// tab and the Settings controls share the persisted provider names exactly —
// the same strings `usageFetchers` (usage.go) matches `usage_hidden` against.
export const USAGE_PROVIDER_NAMES = [
  "Claude Code",
  "Kimi Code",
  "Codex",
  "Z.ai",
] as const

// Normalize persisted order without hiding providers introduced by a newer
// build. Unknown and duplicate names are dropped; known missing names append in
// backend order.
export function completeUsageProviderOrder(
  saved: readonly string[] | undefined
): string[] {
  const known: readonly string[] = USAGE_PROVIDER_NAMES
  const completed = (saved ?? []).filter(
    (name, index, order) =>
      known.includes(name) && order.indexOf(name) === index
  )
  for (const name of known) {
    if (!completed.includes(name)) completed.push(name)
  }
  return completed
}

export interface Pane {
  pane_id: string
  workspace_id?: string
  workspace_label?: string
  tab_id?: string
  tab_label?: string
  cwd?: string
  focused?: boolean
  agent?: string
  agent_status?: string
}

// One pane as the FLEET aggregation reports it (/api/all-panes): the same pane
// enrichment as above, plus the machine it lives on. Pane ids are unique only
// within a host, so anything holding one across this list holds `host` with it.
export interface HostPane {
  host: string
  host_label: string
  pane_id: string
  workspace_id?: string
  workspace_label?: string
  pane_label?: string
  tab_id?: string
  tab_label?: string
  // The pane's title with the agent's state glyphs stripped — what it is working
  // on, and the only name left when nothing along the way was ever labelled.
  terminal_title?: string
  cwd?: string
  // The git repo the pane works in, by directory name: from lasso's record of
  // the agent, else read off the cwd (a lasso worktree, or a repos_root
  // checkout). Absent when neither names one.
  repo?: string
  // herdr's own grouping of the pane's workspace (worktree.repo_key): every
  // checkout of one repo shares the key, and repo_label is the heading herdr's
  // sidebar gives that group. Absent outside a git checkout or on an older
  // lasso.
  repo_key?: string
  repo_label?: string
  agent?: string
  agent_status?: string
  // Whether an agent is running here. `agent` names the harness when herdr's
  // detection found one; these two are not the same question.
  has_agent?: boolean
  focused?: boolean
  // When the agent's transcript was last written, unix milliseconds. Absent
  // when the pane has no transcript lasso can read.
  transcript_at?: number
  // herdr's custom agent label (agent.list's name), when one was set.
  agent_label?: string
  // Set only on a past agent's row (/api/agent-history), whose pane is gone.
  closed?: boolean
}

export interface PanesPayload {
  panes?: HostPane[]
  // host → why it could not be listed. A host here has no last-good panes to
  // fall back on, which is what makes its absence from `panes` explicable.
  errors?: Record<string, string>
}
export interface Workspace {
  workspace_id: string
  label: string
  number: number
  tab_count: number
  focused: boolean
}

// One row of an agent session rendered as conversation (see src/chatview.go).
// The server has already decided what a row SAYS — subject, truncation, diff
// excerpt — so the renderer never reads a tool's raw arguments: their shapes
// differ per harness and per tool, and a raw read is how a card ends up showing
// a wall of JSON.
export interface ChatTool {
  call_id: string
  name: string
  // The card heading ("Bash", "Edit").
  title: string
  // Icon and colour family: shell | eval | read | write | edit | search | web |
  // todo | task | image | generic.
  family: string
  // Collapse key. Consecutive calls sharing one become a single card; absent
  // means the call always renders on its own.
  group?: string
  subject?: string
  // The shell line, shown only in the expanded body — subject prefers the
  // model's own written intent where there is one.
  command?: string
  state: "running" | "completed" | "error"
  result_line?: string
  output?: string
  diff?: ChatDiffLine[]
  error?: string
  images?: number
  duration_ms?: number
  // A question the agent stopped to ask — omp's `ask`, claude's
  // AskUserQuestion — with the choices it offered. Absent on every other call,
  // and on an ask whose payload lasso could not read (that one stays a plain
  // tool row rather than an empty form).
  ask?: ChatAsk
  // Files the agent showed the human (Claude Code's SendUserFile), each
  // classified by extension so a viewer is picked before anything is fetched.
  files?: ChatFile[]
  // The plan Claude Code's ExitPlanMode put up for approval. While its dialog
  // is on the pane's screen the same tool also carries `ask`, with the
  // dialog's own choices read off that screen.
  plan?: ChatPlan
}

export interface ChatPlan {
  // Markdown, as the agent wrote it.
  text: string
  // The plan file on the pane's host (~/.claude/plans/…).
  path?: string
  // What the human asked to change, once the plan was sent back with some.
  feedback?: string
}

export interface ChatFile {
  path: string
  kind: "image" | "audio" | "video" | "file"
  caption?: string
}

// A question an agent is waiting on. The options are the content: a chat that
// renders only the question's first line sends the reader to the terminal to
// find out what they are being asked.
export interface ChatAsk {
  questions: ChatAskQuestion[]
}

export interface ChatAskQuestion {
  header?: string
  question: string
  options: ChatAskOption[]
  // Several options may be picked at once.
  multi?: boolean
  // The option the agent proposes; absent when it named none. An index, and 0
  // is a real recommendation.
  recommended?: number
  // What was picked, by label, once the ask has been answered.
  selected?: string[]
  // A free-text answer typed into the dialog's "Other".
  custom?: string
  // The dialog's own name for its free-text row, when it has one (a plan
  // approval's "Tell Claude what to change"); the text field takes it as its
  // label, and an answer sends it back as `other`.
  other?: string
}

export interface ChatAskOption {
  label: string
  description?: string
  // The detail behind a pick (a diff, a command), shown once one is made.
  preview?: string
}

export interface ChatDiffLine {
  kind: "add" | "del" | "context"
  text: string
}

export interface ChatItem {
  // "incoming" is a message a Claude Code channel delivered (mail, a text, a
  // scheduled loop), returned only when the reader asks for them (api.chat's
  // `incoming`): its text is the `<channel …>` envelope.
  kind: "user" | "agent" | "tool" | "marker" | "incoming"
  id: string
  // The channel server an incoming row came from ("gmail-channel").
  source?: string
  at?: string
  text?: string
  // Agent prose the model wrote to itself; folded behind a disclosure.
  thinking?: boolean
  marker?: "interrupted" | "error"
  // How many identical markers a run collapsed into.
  count?: number
  tool?: ChatTool
}

export interface ChatPayload {
  pane_id: string
  agent: string
  // The machine these rows were read from — the host a submission must be
  // addressed back to, not whichever host this tab is on when it clicks send.
  host: string
  title?: string
  model?: string
  // The directory the session works in, so a relative image in an agent's prose
  // resolves against the folder it meant.
  cwd?: string
  // The transcript these rows came from. A client accumulating pages uses it to
  // notice the pane has started a DIFFERENT session and start over, rather than
  // splicing two conversations into one list.
  path?: string
  // Where this window begins in that transcript; fetch the page above it with
  // api.chat(pane, start_offset).
  start_offset: number
  items: ChatItem[]
  // The newest turn's prompt size. A count and not a percentage: the window is
  // the model's, and lasso does not guess it.
  tokens?: number
  running?: boolean
  // Older rows exist beyond the read window.
  more?: boolean
  // Why items is empty, when it is.
  note?: string
  // That emptiness is a pane still coming up — a live agent whose session or
  // log has not landed yet — so the view shows progress rather than a verdict.
  starting?: boolean
  // The host the rows were read from: `host` for an ordinary pane, another
  // machine when the pane's own host does not have the log. Files the
  // transcript refers to are there; the pane itself is still on `host`.
  served_by?: string
  // Why items is empty, for a program: `not_found` names a session whose log
  // no host asked has yet, with the hosts checked and the ones that did not
  // answer in time.
  // What an omp bot is waiting on the human for: a question from its ask
  // tool, or an approval (a select of Approve/Deny). Answered with
  // api.bots.chatAnswer.
  pending_ui?: BotPendingUI[]
  // The pane's "Up next" queue, held and delivered by lasso (chatqueue.go).
  // Absent when nothing waits.
  queue?: ChatQueue
  unavailable?: {
    reason:
      | "no_session"
      | "starting"
      | "unsupported"
      | "not_found"
      | "machine_unreadable"
    checked?: string[]
    unanswered?: string[]
  }
}

// One message in a pane's "Up next" queue. `sending` is being typed now;
// `sent` went out and waits for its turn to show in the transcript (the
// conversation draws it as an echo until then, or until the transcript's
// newest user turn is no longer `after`); `failed` may have landed and is
// never resent by itself.
export interface ChatQueueItem {
  id: number
  text: string
  state: "queued" | "sending" | "sent" | "failed"
  created_at: number
  created_by?: string
  sent_at?: number
  after?: string
  detail?: string
}

// A pane's queue as every device sees it. `note` (with `tone`: "bad" nothing
// was typed, "warn" something may have been) says why lasso paused it; a
// paused queue with no note is a Stop's or a human's.
export interface ChatQueue {
  paused: boolean
  note?: string
  tone?: "bad" | "warn"
  items: ChatQueueItem[]
}

// What became of a submitted message. `uncertain` means bytes may have reached
// the pane without the harness confirming a submitted turn — the composer keeps
// the draft and says so rather than pretending either way, and nothing retries
// on its own.
export interface ChatSendResult {
  outcome: "confirmed" | "refused" | "uncertain"
  detail?: string
}

// One of a bot's conversations (botsessions.go): omp's own session files, or
// Claude Code's for the bot's folder.
export interface BotSession {
  id: string
  title?: string
  // The first message, for a conversation with no title.
  preview?: string
  updated_at: string
  messages?: number
  current?: boolean
}

// A question an omp bot is waiting on (an extension_ui_request).
export interface BotPendingUI {
  id: string
  method: "select" | "confirm" | "input" | "editor"
  title: string
  message?: string
  options?: string[]
  placeholder?: string
}

// What became of a Stop pressed in the chat: one Escape typed into the pane.
// `refused` means nothing was typed (the agent was not working); `uncertain`
// that the key went out and the pane did not show it settling.
export interface ChatStopResult {
  outcome: "sent" | "refused" | "uncertain"
  detail?: string
}

// What became of an ask answered from the chat. `refused` means nothing was
// typed — the dialog had already moved on, or the pane could not be read — and
// `detail` says which. There is no `uncertain` here: the keystrokes go out as
// one write, and the transcript is what says whether they landed.
export interface ChatAnswerResult {
  outcome: "sent" | "refused"
  detail?: string
}

// One theme's backdrop as the server stores it. Every field is optional:
// an absent one means the frontend's default for that theme (see
// lib/wallpaper.ts), which is what lets a patch set the dimming without
// saying anything about the picture.
export interface AtmospherePref {
  // Image URL to paint, or NO_BACKGROUND for an explicitly flat theme.
  background?: string
  // The wash between the picture and the glyphs, 0..1.
  scrim?: number
  // The palette-derived washes that give an imageless theme some depth.
  shading?: boolean
}

// What the chrome is painted from. "herdr" tracks herdr's own theme (the
// default), "system" follows the DEVICE's OS scheme, and "light"/"dark" pin
// one. Server-owned like the rest of UIState, so the choice — and the palette
// each scheme wears — is this lasso's, not one browser's; "system" is the only
// one whose ANSWER is per device, since the OS scheme is an observation rather
// than a preference.
export type AppearanceMode = "herdr" | "system" | "light" | "dark"

// What the sidebar's Browser tab shows: "live" is the shared headless Chromium
// lasso supervises (a CDP screencast humans and agents drive together), and
// "embed" is the plain iframe. A lasso with no Chromium shows embed whatever
// this says — the choice is kept for when one is installed.
export type BrowserMode = "live" | "embed"
export type Texture = "subtle" | "full" | "off"

// Persisted, global UI preferences (SQLite-backed): sidebar layout, the Files
// tab's click behavior, footer preferences, the appearance mode and its
// palettes, and the per-theme backdrop.
// The client reads the whole object and writes patches, so navigating away and
// back — or opening lasso elsewhere — restores the same view.
export interface UIState {
  sidebar_collapsed: boolean
  // The sidebar's open width (% of the panel group). Synced because the
  // sidebar's footprint sets the shared herdr pty's width. 0 = never set.
  sidebar_pct: number
  // Files tab folder-click behavior: true re-roots the tree into the folder,
  // false expands it in place. Defaults true (see getUIState in db.go).
  files_click_navigates: boolean
  // A link clicked in a terminal opens in the sidebar's Browser tab rather
  // than a new browser tab. Defaults true (see getUIState in db.go).
  terminal_links_in_sidebar: boolean
  // Providers NOT tracked: the server skips their fetch, and neither the
  // footer nor the Usage tab lists them. Empty = track everything.
  usage_hidden: string[]
  // Preferred provider order (footer left-to-right, Usage tab top-to-bottom);
  // providers absent here append automatically.
  usage_order: string[]
  // Footer-only: abbreviated provider names and metrics without pace bars.
  usage_compact: boolean
  // The backdrop each theme wears, keyed by the theme name the browser
  // resolved. Server-owned (not localStorage) so a still picked in one browser
  // paints in every other one on the same lasso, and merged per theme and per
  // field on the way in so two tabs dressing two themes don't collide.
  theme_atmosphere: Record<string, AtmospherePref>
  // Pictures handed to lasso by URL or upload, newest first. Shared by every
  // theme AND every browser; written through the remember/forget ops below.
  custom_backgrounds: string[]
  // What the chrome is painted from (see AppearanceMode). Never send "" — the
  // server answers 400 and drops the whole patch.
  appearance_mode: AppearanceMode
  // The theme lasso wears for each scheme, resolved through GET
  // /api/theme?name= — a read, so naming one re-themes every lasso tab without
  // writing herdr's config.toml or re-theming the fleet's TUIs and agents.
  // "" (the default) means the flat Nothing chrome and herdr's own palette in
  // the terminals. Only the scheme in force applies; the other is remembered.
  palette_light: string
  palette_dark: string
  // Which host the New dialog opens on, for both its tabs. "" (the default)
  // defers to creator_last_host, and failing that to the tab's own host.
  creator_default_host: string
  // The host the last create actually targeted — so reopening the creator lands
  // where the previous one did. Outranked by creator_default_host when set.
  creator_last_host: string
  // The agents grid's group-by-machine / group-by-repo toggles. Optional
  // because an older server never sends them.
  agents_group_host?: boolean
  agents_group_repo?: boolean
  // Whether the chat view's left agent list is open. Optional because an
  // older server never sends it.
  chat_sidebar?: boolean
  // The agents grid's pinned cards, oldest pin first, each a paneKey (host +
  // NUL + pane id). Pinned cards sit above the rest and ignore priority.
  // Read-only here: write it through the agent_pins ops (setAgentPinned).
  // Optional because an older server never sends it.
  pinned_agents?: string[]
  // Cards the human discarded, by key (a paneKey, or bot:<name>[#<ask id>]),
  // each with the moment it was discarded up to: a pane's transcript_at, a
  // bot's last_at in ms. A card returns once its own moment passes that.
  // Read-only here: write it through the card_dismiss ops. Optional because
  // an older server never sends it.
  dismissed_cards?: Record<string, number>
  // Where the Inbox's finished turns start counting (unix ms), the same on
  // every device. Server-owned: set once by lasso, never written by a client.
  // Optional because an older server never sends it.
  inbox_since?: number
  // How much character the palette chrome carries (lib/character.ts). Never
  // send "": the server answers 400, as it does for browser_mode.
  texture: Texture
  // What the Browser tab shows (see BrowserMode). Never send "" — the server
  // answers 400 and drops the whole patch, as it does for appearance_mode.
  browser_mode: BrowserMode
  // The right sidebar's tabs, in order, with the ones the human hid (see
  // lib/sidebar-tabs.ts). A whole value: one Settings screen reorders it, so
  // a write replaces it rather than merging. Empty = the default order with
  // nothing hidden. Optional because an older server never sends it.
  sidebar_tabs?: SidebarTabPref[]
  // The typeface for each typography slot, as a plugin font's global id
  // ("plugin:<name>:<font>"); an absent or "" slot is lasso's own default.
  // Merged PER SLOT on the server (and in the optimistic copy), so two devices
  // editing different slots cannot clobber each other. An id no enabled plugin
  // provides is kept and falls back to the default. Optional because an older
  // server never sends it.
  typography?: Typography
  // How the chat view sets its prose (lib/chat-text.ts): numeric fields plus
  // an optional plugin chat style ("preset") they sit on top of. Only explicit
  // choices are stored, merged PER FIELD on the server; an absent field is
  // the style's value, else lasso's default. Optional because an older server
  // never sends it.
  chat_text?: ChatText
  // The terminals' font size, weight, line height and letter spacing
  // (lib/terminal-text.ts), merged per field like chat_text; an absent field
  // is lasso's default. Optional because an older server never sends it.
  terminal_text?: TerminalText
  // The simple phone app's text (lib/phone-text.ts): the chat's fields a
  // phone has, held to the chat's ranges, merged per field like chat_text;
  // an absent field is the phone's default. Optional because an older server
  // never sends it.
  phone_text?: PhoneText
  // The first-run tour was finished or skipped on this lasso (any browser).
  // Optional because an older server never sends it, and absent must read as
  // done: an older lasso has no tour state to consult.
  onboarding_done?: boolean
}

// The places a typeface can be chosen for (see lib/typography.ts for where
// each one lands).
export type TypographySlot =
  | "sans"
  | "display"
  | "label"
  | "mono"
  | "terminal"
  | "chat"

export type Typography = Partial<Record<TypographySlot, string>>

// The chat view's numeric text settings, as ui_state.chat_text and a plugin
// chat style both carry them. Units: size px, width rem (the column cap),
// letter_spacing em, backing the reading panel's opacity 0-1.
export type ChatTextField =
  | "size"
  | "weight"
  | "line_height"
  | "letter_spacing"
  | "width"
  | "backing"

export type ChatTextValues = Partial<Record<ChatTextField, number>>

export interface ChatText extends ChatTextValues {
  // A plugin chat style's global id ("plugin:<name>:<style>").
  preset?: string
}

// A chat_text write: null (or "" for the preset) clears a field back to the
// style's value or lasso's default.
export type ChatTextPatch = Partial<Record<ChatTextField, number | null>> & {
  preset?: string
}

// The terminals' text settings (ui_state.terminal_text). Units: size and
// letter_spacing px (letter spacing whole pixels), line_height xterm's
// multiplier (>= 1).
export type TerminalTextField =
  | "size"
  | "weight"
  | "line_height"
  | "letter_spacing"

export type TerminalText = Partial<Record<TerminalTextField, number>>

// A terminal_text write: null clears a field back to the default.
export type TerminalTextPatch = Partial<
  Record<TerminalTextField, number | null>
>

// The simple phone app's text settings (ui_state.phone_text): the chat's
// units, without the column width or a plugin style.
export type PhoneTextField = Exclude<ChatTextField, "width">

export type PhoneText = Partial<Record<PhoneTextField, number>>

// A phone_text write: null clears a field back to the default.
export type PhoneTextPatch = Partial<Record<PhoneTextField, number | null>>

// One entry of ui_state.sidebar_tabs. `id` is a built-in tab ("files",
// "browser", …) or a plugin's `plugin:<name>:<tab>`; an id nothing currently
// provides is kept, not dropped, so a plugin disabled for a while comes back
// where it was.
export interface SidebarTabPref {
  id: string
  hidden: boolean
}

// A partial write to /api/ui-state: the preference fields to merge, plus the
// two gallery OPS. The ops are verbs rather than a list because a client
// sending the whole gallery out of a copy it fetched minutes ago would
// resurrect a picture another browser just forgot.
export interface UIStatePatch
  extends Omit<Partial<UIState>, "chat_text" | "terminal_text" | "phone_text"> {
  chat_text?: ChatTextPatch
  terminal_text?: TerminalTextPatch
  phone_text?: PhoneTextPatch
  remember_background?: string
  forget_background?: string
  // Pin ops on pinned_agents, per paneKey: true pins, false unpins.
  agent_pins?: Record<string, boolean>
  // Dismissal ops on dismissed_cards, per key: a value dismisses up to it,
  // null brings the card back.
  card_dismiss?: Record<string, number | null>
}

// What a POST /api/ui-state write sends beyond the preferences themselves: who
// is writing, and whether a human was behind it. Both feed the server's
// sidebar-layout claim (see uilock.go / lib/ui-state's patchUIState).
export interface UIStateWrite extends UIStatePatch {
  client_id: string
  user_intent: boolean
}

// The save response: the stored preferences, plus whether this client's write
// to the sidebar layout was REFUSED because another client owns it. When it
// was, the preferences in this body are the owner's — adopt them.
export interface UIStateResponse extends UIState {
  layout_denied?: boolean
}

export interface FileEntry {
  name: string
  dir: boolean
  size?: number
}

export interface DirListing {
  path: string
  parent?: string
  entries: FileEntry[]
}

// One changed file in the diff metadata. The line-by-line diff is fetched
// lazily per file (api.diffFile) when the user expands it.
export interface DiffFileMeta {
  path: string
  status: string
  staged?: boolean
  add: number
  del: number
}

export interface DiffPayload {
  branch?: string
  baseBranch?: string
  isBranchDiff?: boolean
  dirty?: number
  files: DiffFileMeta[]
  // False when the active pane's cwd is not a git repo (a plain directory, or a
  // scratch agent's workdir). Not an error — the diff view just has nothing to
  // show, so the backend answers 200 with this flag rather than a 502 the client
  // would retry forever.
  isRepo: boolean
}

export interface FileDiff {
  diff: string
  truncated: boolean
}

// Protocol-compatibility check for the Settings tab: the herdr socket protocol
// this lasso build targets vs. the protocol the installed herdr daemon reports
// over its socket. `err` is set (and herdr_protocol is 0) when the daemon can't
// be reached, so the tab shows "herdr unreachable" instead of a false mismatch.
export interface VersionInfo {
  lasso_protocol: number
  // This lasso build's own version (git revision from the Go VCS stamp, or
  // "dev"). Shown in the host switcher so a stale install is visible.
  lasso_version: string
  herdr_protocol: number
  herdr_version?: string
  compatible: boolean
  // Whether this install can self-update (a systemd-supervised git checkout).
  // False for dev/worktree runs, where the "Update lasso" action is hidden.
  updatable: boolean
  // Only meaningful when `updatable`: whether the running build is behind main.
  // "available" — a newer commit is waiting to be built (see commits_behind);
  // "current" — already on main's tip; "unknown" — can't tell, so the UI still
  // offers the button. Absent on non-updatable installs.
  update_state?: "available" | "current" | "unknown"
  commits_behind?: number
  // The newest published GitHub release tag — set only for a release-binary
  // install (not the supervised checkout). When newer than lasso_version, the
  // Settings tab shows an "update available" hint pointing at `lasso update`.
  latest_version?: string
  err?: string
}

// One selectable theme in /api/theme's list (the server's canonical order:
// dark schemes first, then light variants). The richer per-theme metadata —
// where it came from, its backgrounds, its swatches — is the catalog below.
export interface ThemeOption {
  name: string
  label: string
  light: boolean
}

export interface ThemePayload {
  name: string
  resolved: string
  customized: boolean
  css: string
  // xterm.js ITheme — shape is opaque to us; we hand it straight to the iframe.
  xterm: Record<string, unknown>
  themes: ThemeOption[]
  // True when lasso was launched with a -theme override, so writing herdr's
  // config restyles herdr but this lasso instance won't follow.
  forced: boolean
  // Whether lasso mirrors the theme into agent CLIs' theme files (opencode,
  // Claude Code, omp) — the "Sync agent themes" toggle.
  sync_agent_themes: boolean
  // Hosts ("local" or ssh aliases) lasso writes no theme to at all — neither
  // herdr's config.toml nor any agent theme file. Everything else syncs.
  theme_sync_off: string[]
}

// One entry of the full theme catalog (GET /api/omarchy-themes). Every
// selectable theme is in it, not just the Omarchy ones: lasso's own built-ins
// come back as source:"builtin" (or "brand" for the ones drawn from our own
// sites), the bundled Omarchy palettes as "official",
// and anything cloned from a community repo as "installed" — the only kind
// that can be removed again. `name` is the same canonical key /api/theme-set
// and /api/theme?name= take, so the catalog can drive every theme control.
export interface ThemeCatalogEntry {
  name: string
  label: string
  light: boolean
  // "plugin" is a theme an enabled plugin contributes (named in `plugin`).
  source: "builtin" | "brand" | "official" | "installed" | "plugin"
  installed: boolean
  // Root-relative URLs of the backgrounds that shipped with the theme, served
  // by lasso itself ("/omarchy/bg/<theme>/<file>"). Root-relative so the same
  // string resolves from a ttyd document at /terminal/<slug>/ too. A machine's
  // own copy of a file shadows the vendored one, so this is what THIS box has.
  backgrounds: string[]
  // The 320px previews, SAME LENGTH and SAME ORDER as `backgrounds`, so the
  // picker grid indexes them positionally. A thumb URL names the original file
  // even though its bytes are WebP. Absent on an older server, where the
  // full-size URL stands in.
  thumbs?: string[]
  // Hexes for the swatch, so the picker can show what a theme looks like
  // without resolving each one through /api/theme?name=.
  accent: string
  background: string
  // The git origin a theme was cloned from — only present for an installed one.
  url?: string
  // The plugin that contributes it — only present for source "plugin".
  plugin?: string
}

// httpError builds a concise Error from a non-OK response. lasso/herdr return
// short text or JSON errors, but a proxy in front of the app (e.g. the Cloudflare
// tunnel exposing lasso.knowsuchagency.ai) answers with a full HTML error page
// when the origin is down or briefly unreachable — during a host switch, a
// redeploy, etc. Dumping that raw HTML into the UI (the Diff tab, toasts) is just
// noise, so collapse HTML bodies (and empty ones) to the status line. A JSON
// error object is unwrapped to its message — the theme-install endpoint answers
// {"error":"…"}, and a toast reading `{"error":"…"}` is a worse message than the
// sentence inside it.
// ApiError carries the HTTP status alongside the message so callers can tell a
// gateway-style transient failure (502/503/504 — e.g. lasso restarting under
// `lasso update`) from a real rejection, and retry only the former.
export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

// A save refused because the file changed on disk after the buffer was read
// (POST /api/file-write with base_mtime answering 409). `mtime` is the disk's
// current one, or null when the server did not say.
export class FileConflictError extends ApiError {
  mtime: number | null
  constructor(message: string, mtime: number | null) {
    super(message, 409)
    this.name = "FileConflictError"
    this.mtime = mtime
  }
}

// X-Lasso-Mtime (unix ms) off a /api/file response, or null when it is
// missing or not a number.
function mtimeHeader(r: Response): number | null {
  const raw = r.headers.get("x-lasso-mtime")
  if (!raw) return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

// The part size a big pasted file is sent in (src/pasteupload.go
// pasteChunkBytes): under Cloudflare's 100 MB request-body cap.
const PASTE_CHUNK_BYTES = 50 * 1024 * 1024

async function httpError(r: Response): Promise<Error> {
  const body = (await r.text().catch(() => "")).trim()
  const isHTML =
    /^<(?:!doctype|html|head|body)\b/i.test(body) ||
    (r.headers.get("content-type") || "").includes("text/html")
  if (!body || isHTML) {
    return new ApiError(
      `HTTP ${r.status}${r.statusText ? ` ${r.statusText}` : ""}`,
      r.status
    )
  }
  const msg = jsonErrorMessage(r, body) ?? body
  return new ApiError(
    msg.length > 300 ? `${msg.slice(0, 300)}…` : msg,
    r.status
  )
}

// jsonErrorMessage pulls the human sentence out of a JSON error body, or
// returns null when the body isn't one — a plain-text 400 (which most of the
// API answers with) is already the message.
function jsonErrorMessage(r: Response, body: string): string | null {
  if (!(r.headers.get("content-type") || "").includes("json")) return null
  try {
    const v = JSON.parse(body) as { error?: unknown; message?: unknown }
    for (const k of ["error", "message"] as const) {
      if (typeof v[k] === "string" && v[k]) return v[k] as string
    }
  } catch {
    /* not JSON after all: fall back to the raw body */
  }
  return null
}

// ---------------------------------------------------------------------------
// Bots (botsapi.go): long-lived Claude Code sessions lasso launches and keeps
// running, each with its own folder, model, MCP servers and env.
// ---------------------------------------------------------------------------

export interface BotMCPServer {
  name: string
  type: "stdio" | "http" | "sse"
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  // Also a Claude Code channel: messages it delivers reach the bot unprompted.
  channel?: boolean
  // http/sse only: lasso signs the bot in with OAuth and hands claude the
  // token. The rest are for servers without dynamic client registration.
  oauth?: boolean
  oauth_client_id?: string
  oauth_redirect?: string
  oauth_scope?: string
}

// One server's sign-in, as lasso holds it (tokens stay on the bot's host).
export interface BotOAuthStatus {
  server: string
  issuer: string
  client_id: string
  scope: string
  // Unix seconds; 0 when the server gave no expiry.
  expires_at: number
  status: "connected" | "error" | ""
  error?: string
}

export type BotState = "stopped" | "starting" | "idle" | "working" | "blocked"

// omp: omp itself in a herdr pane, driven through lasso's bridge (its chat
// is /api/bots/<name>/chat). claude: Claude Code in a herdr pane.
export type BotRuntime = "omp" | "claude"

// The editable half of a bot: what POST creates and PUT saves.
export interface BotFields {
  runtime: BotRuntime
  dir: string
  model: string
  effort: string
  permission_mode: string
  mcp: BotMCPServer[]
  strict_mcp: boolean
  extra_args: string[]
  keep_running: boolean
  // Push a notification when the bot finishes a turn with a new message.
  notify: boolean
  // Claude bots: answer every permission prompt Yes (a PermissionRequest
  // hook on the launch line). Questions and plan approval still ask.
  auto_approve: boolean
  // Its liveness alerting (bothealth.go); null inherits every global default.
  alerts: BotAlerts | null
}

// ---------------------------------------------------------------------------
// Bot liveness alerts (bothealth.go, alertchannels.go, alertsapi.go)

// What the bot runner last saw. ok, starting and stopped are healthy; gone (no
// pane or process), shell (its pane fell back to a shell), deaf (up but not
// hearing its channel or failing a health check) and unknown (its host could
// not be read) are not.
export type BotHealthState =
  | "ok"
  | "starting"
  | "stopped"
  | "gone"
  | "shell"
  | "deaf"
  | "unknown"

export interface BotHealth {
  state: BotHealthState
  reason?: string
  since?: string
}

// A deliberate down: while held, the bot being gone pages nobody. `until`
// absent while held = until released.
export interface BotHold {
  held: boolean
  until?: string
  reason?: string
}

// An HTTP endpoint the bot depends on: down on anything but a 2xx, or, with
// json_field, unless that top-level field of the JSON answer is true.
export interface BotHealthCheck {
  name: string
  url: string
  json_field?: string
}

// A bot's own half of alerting. mode absent inherits the global channels,
// "off" sends nothing, "custom" sends to `channels`. A threshold left out
// inherits the global one. Durations are seconds.
export interface BotAlerts {
  mode?: "off" | "custom"
  channels?: number[]
  down_after?: number
  up_after?: number
  remind_every?: number
  handle_within?: number
  health_checks?: BotHealthCheck[]
}

// The global defaults. Durations are seconds; remind_every 0 = no reminders,
// else at least 300.
export interface AlertSettings {
  enabled: boolean
  channels: number[]
  down_after: number
  up_after: number
  remind_every: number
  remind_max: number
  handle_within: number
  // Where a message's link points (e.g. https://lasso.example.com); "" = none.
  link_base: string
}

export interface AlertField {
  key: string
  label: string
  // Write-only: never read back, only named in secrets_set.
  secret?: boolean
  required?: boolean
  help?: string
  default?: string
  options?: string[]
}

export interface AlertKind {
  id: string
  label: string
  help: string
  fields: AlertField[]
}

export interface AlertChannel {
  id: number
  name: string
  kind: string
  // The non-secret fields only.
  config: Record<string, string>
  enabled: boolean
  // The secret fields that hold a value.
  secrets_set: string[]
  // A short, secret-free hint of where it sends (a host, a chat, an address).
  target?: string
  last_test_at?: string
  last_error?: string
  created_at: string
  updated_at: string
}

// A channel as the form sends it. On an update, `config` replaces the whole
// set when given, and `secrets` names only the keys that change ("" clears
// one; a key left out keeps its value).
export interface AlertChannelInput {
  name?: string
  kind?: string
  enabled?: boolean
  config?: Record<string, string>
  secrets?: Record<string, string>
}

export interface BotAlertState {
  bot: string
  state: string
  reason?: string
  since?: string
  down: boolean
  down_since?: string
  down_reason?: string
  last_sent_at?: string
  reminders: number
}

export interface BotAlertRow {
  bot: string
  host: string
  health?: BotHealth
  alert: BotAlertState
  hold: BotHold
  mode: "inherit" | "off" | "custom"
}

export interface AlertDelivery {
  id: number
  at: string
  bot?: string
  channel_id: number
  channel_name: string
  channel_kind: string
  // down | recovered | reminder | test
  event: string
  status: "sent" | "failed"
  error?: string
  attempts: number
}

export interface AlertsOverview {
  settings: AlertSettings
  bots: BotAlertRow[]
  deliveries: AlertDelivery[]
}

export interface AlertTestResult {
  ok: boolean
  error: string
}

export interface BotView extends BotFields {
  id: number
  host: string
  name: string
  stopped: boolean
  last_session_id: string
  created_at: string
  updated_at: string
  state: BotState
  // The folder with ~ expanded on its host (the file viewer follows it).
  dir_path?: string
  pane_id?: string
  session_id?: string
  // What a blocked bot is waiting on, as herdr reports it.
  waiting_for?: string
  // The newest row of its conversation, for the list's preview line.
  last_text?: string
  last_kind?: "agent" | "user" | "incoming"
  last_at?: string
  error?: string
  // An omp bot's bridge: the lasso version that wrote it, and whether it
  // speaks another protocol than this lasso (restarted onto it once idle).
  host_version?: string
  host_outdated?: boolean
  // What an omp bot runs right now, as omp reports it, with the thinking
  // levels that model takes. Absent while it is not running. A claude bot's
  // is its newest turn's model in the transcript: id = name, no provider.
  live_model?: {
    id: string
    name: string
    provider: string
    context_window?: number
  }
  thinking?: string
  thinking_levels?: string[]
  // How full its context is: tokens of the newest turn, and for an omp bot
  // the model's window and the share used.
  context?: { tokens: number; window?: number; percent?: number }
  // Its picture (.lasso/avatar.<ext> plus a ?v= revision), or "": see
  // botAvatarURL. Set through avatarSet, never by a save.
  avatar_image: string
  // What an omp bot is waiting on the human for, as its chat would carry it.
  pending_ui?: BotPendingUI[]
  // The liveness the bot runner last saw, and a hold when there is one.
  health?: BotHealth
  hold?: BotHold
  // The stored hold: 0 = none, -1 = until released, else unix seconds. Set
  // only through api.bots.hold/release, never by a save.
  hold_until?: number
  hold_reason?: string
}

export interface BotDetail {
  bot: BotView
  // The folder with ~ expanded on the bot's host.
  dir_path: string
  // The generated launch script (.mise/tasks/bot), read-only.
  launch: string
  // Absolute path of the bot's CLAUDE.md on its host.
  claude_md: string
  // The MCP server lasso adds for the bot's own settings tools, or "".
  lasso_mcp: string
  // Whether the phone app can talk to the bot right now (client-api.md):
  // available, busy, starting, stopped, or unavailable with a reason.
  client?: { state: string; reason?: string }
}

// The people who use the phone app (clientapi_admin.go, /api/app-users).
export interface AppGrant {
  bot: string
  // The bot treats this person as its human.
  owner: boolean
  created_at: string
}

export interface AppDevice {
  id: string
  label: string
  platform: string
  paired_by: string
  created_at: string
  // "" until the device has made a request.
  last_seen_at: string
  revoked_at?: string
  // The device's push registration (never the token), null without one.
  push?: AppDevicePush | null
}

export interface AppDevicePush {
  provider: "apns" | "fcm"
  environment?: string
  app_id?: string
  last_ok_at?: string
  // The provider's reason code from the last refused push.
  last_error?: string
}

// Push to the phone apps (clientpush.go): the stored choices — references to
// the secrets, never their values — and each provider's state.
export type ClientPushState =
  | "unconfigured"
  | "unreadable"
  | "ready"
  | "failing"

export interface ClientPushConfig {
  apns: {
    team_id: string
    key_id: string
    topic: string
    key_ref: string
    default_topic: string
    state: ClientPushState
    reason?: string
  }
  fcm: {
    credentials_ref: string
    state: ClientPushState
    reason?: string
    project_id?: string
  }
}

export interface ClientPushPatch {
  apns?: Partial<Record<"team_id" | "key_id" | "topic" | "key_ref", string>>
  fcm?: Partial<Record<"credentials_ref", string>>
}

export interface AppUser {
  id: string
  name: string
  email: string
  disabled: boolean
  created_at: string
  updated_at: string
  grants: AppGrant[]
  devices: AppDevice[]
  // The owner's override of the stored-upload limits (null: the default
  // applies), what the person stores now against what they may, and the file
  // retention they chose within the owner's maximum (null: kept until they
  // delete them).
  quota_mb: number | null
  quota_files: number | null
  file_retention_days: number | null
  storage: {
    used_bytes: number
    used_files: number
    quota_bytes: number
    quota_files: number
  }
}

export interface AppPairing {
  id: string
  user_id: string
  minted_by: string
  created_at: string
  expires_at: string
  // Set once a phone has used the code.
  used_at?: string
  device_id?: string
}

// A freshly minted pairing: the one time its code is shown. A credential:
// keep it in component state only, never a query cache, storage or a log.
export interface AppPairingMint {
  pairing: AppPairing
  code: string
  link: string
  deep_link: string
}

// A delivery of a bot job: queued, in flight, delivered or dropped.
export interface BotJobEvent {
  id: number
  job: string
  kind: "schedule" | "webhook" | "run"
  // How many firings it covers (merged while the bot was busy).
  count: number
  status: "pending" | "claimed" | "delivered" | "dropped"
  reason?: string
  // The webhook caller's address.
  source?: string
  created_at: string
  fired_at: string
  done_at?: string
  // A watch's event: count is how many runs of its command it holds.
  watch?: boolean
  // A watch event that reports its command failing.
  run_status?: "error" | "timeout"
}

// A scheduled prompt and/or webhook lasso delivers into a bot's session.
export interface BotJob {
  id: number
  bot: string
  name: string
  message: string
  // 5-field cron, several joined with ";"; "" for no schedule.
  cron: string
  timezone: string
  enabled: boolean
  webhook: boolean
  webhook_key?: string
  // /hooks/bots/<bot>/<job>, on lasso's own origin.
  webhook_path?: string
  next_at: string
  last?: BotJobEvent
  // Firings waiting for the bot.
  queued: number
  created_at: string
  updated_at: string
  // A one-time run (UTC ISO) instead of a cron schedule; "" for none.
  once_at: string
  // A watch's shell command, run on each firing; only its output is
  // delivered. "" for an ordinary job.
  command: string
  // Seconds one run may take; 0 for the default (60).
  timeout: number
  // The watch's newest run, and its failures in a row.
  last_run_at: string
  last_run_result: "" | "quiet" | "output" | "error" | "timeout"
  last_run_exit: number
  last_run_ms: number
  last_run_note?: string
  fail_streak: number
  // This lasso is running the command now.
  running: boolean
}

export interface BotJobFields {
  name?: string
  message?: string
  cron?: string
  once_at?: string
  timezone?: string
  enabled?: boolean
  webhook?: boolean
  command?: string
  timeout?: number
}

// Run now's answer. Every job: pending (queued) or dropped (the bot is
// stopped). A watch also: quiet (printed nothing, nothing delivered), failed
// (exit/detail; event_id set when it was reported), running, busy.
export interface BotJobRunResult {
  event_id: number
  status: "pending" | "dropped" | "quiet" | "failed" | "running" | "busy"
  exit?: number
  detail?: string
}

export type BotTalkActivity = "plain" | "detailed"

// A bot's Talk: its OpenAI-compatible door at `path` (after lasso's origin),
// the Bearer key, and whether the bot takes messages now. state: ready;
// waiting (starting, messages wait); restart (its channel predates Talk);
// unavailable (reason says why).
export interface BotTalk {
  enabled: boolean
  path: string
  key?: string
  model: string
  activity: BotTalkActivity
  state: "ready" | "waiting" | "restart" | "unavailable"
  reason?: string
  last_at?: string
}

// A bot's Lasso channel: how messages reach it without being asked. It is on
// whenever lasso can deliver to the bot (available; reason says why not).
// sources is everything that messages the bot through it now; webhook is the
// optional door for anything else, at `path` (after lasso's origin) with its
// Bearer key when enabled.
export interface BotChannelSource {
  kind: "server" | "job" | "talk" | "phone"
  name: string
  detail?: string
  on: boolean
}
export interface BotChannel {
  runtime: "claude" | "omp"
  available: boolean
  reason?: string
  stopped: boolean
  sources: BotChannelSource[]
  webhook: { enabled: boolean; path: string; key?: string }
}

export interface BotChannelState {
  available: boolean
  reason?: string
  connected: boolean
  seen_at?: string
}

// A bot's picture URL, or "" for the initials avatar. avatar_image carries
// the revision, so the URL changes with the picture.
export function botAvatarURL(b: {
  name: string
  avatar_image?: string
}): string {
  const rev = b.avatar_image?.split("?")[1]
  return b.avatar_image && rev
    ? `/api/bots/${encodeURIComponent(b.name)}/avatar?${rev}`
    : ""
}

export interface BotEnvVar {
  key: string
  // Plain values only; a secret's value never leaves the host.
  value?: string
  secret: boolean
  // The fnox provider holding it: "plain", "lasso" (lasso's age key), or
  // whatever the bot's fnox.toml names.
  provider?: string
}

export interface BotSkill {
  name: string
  description?: string
  path: string
}

function botURL(name: string, rest = ""): string {
  return `/api/bots/${encodeURIComponent(name)}${rest}`
}

function appUserURL(id: string, rest = ""): string {
  return `/api/app-users/${encodeURIComponent(id)}${rest}`
}

async function sendJSON<T>(
  method: "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown
): Promise<T> {
  const r = await hostFetch(url, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  })
  if (!r.ok) throw await httpError(r)
  return (await r.json()) as T
}

// ---------------------------------------------------------------------------
// Agent creation ("New Agent")
// ---------------------------------------------------------------------------

// Per-repo remembered creator state (lives in ~/.lasso/lasso.db, keyed by the
// active host + repo path).
export interface RepoConfig {
  last_base_branch?: string
  copy_files?: string
  setup?: string
}

// One agent lasso has spawned.
export interface AgentRecord {
  id: string
  title: string
  type: "git" | "scratch"
  repo?: string
  base_branch?: string
  branch?: string
  agent: string
  model?: string
  effort?: string
  extra_args?: string
  description?: string
  notes?: string
  attachments?: string[]
  plan_mode: boolean
  advisor: boolean
  model_preset?: string
  work_dir: string
  workspace_id?: string
  root_pane?: string
  created_at: string
}

// The creator's settings + the active host's remembered selections + agent log
// (GET/POST /api/agent-config). `default_agent` may be "" — no preset default,
// in which case the creator falls back to `last_agent`. `last_repo`,
// `last_agent`, `last_agent_type`, `repos`, and `agents` are scoped to the
// active host.
export interface AgentConfig {
  repos_root: string
  branch_prefix: string
  default_agent: string
  default_terminal_workspace: string
  last_repo?: string
  last_agent?: string
  // The server's compiled-in agent registry — drives the creator's AI-agent
  // dropdown, plan-mode visibility, effort levels, and model suggestions.
  harnesses?: HarnessDef[]
  last_agent_type?: "git" | "scratch"
  // The omp model preset the last omp agent on this host launched with; absent
  // = none. The creator preselects it while the host still defines it.
  last_model_preset?: string
  scratch_setup?: string
  repos?: Record<string, RepoConfig>
  agents?: AgentRecord[]
}

// One launchable agent CLI, as served by the backend's harness registry.
export interface HarnessDef {
  id: string
  label: string
  supports_plan_mode: boolean
  // Whether this harness's CLI takes an advisor flag (omp's --advisor); the
  // creator hides its Advisor toggle when false.
  supports_advisor: boolean
  // Thinking/reasoning-effort levels this harness's CLI accepts, cheapest
  // first. Absent/empty = no effort knob, so the creator hides the select.
  effort_levels?: string[] | null
  model_suggestions: string[] | null
  // omp @role aliases mapped to the model each resolves to, for the model
  // picker's hover hint. Absent for every other harness.
  model_aliases?: Record<string, string> | null
  // omp's model presets on this host, in config order. Absent/empty = no
  // presets (every other harness), so the creator hides its preset select.
  model_presets?: string[] | null
}

// One chat model omp can run on a host (`omp models --json`), for the New
// dialog's model picker. `selector` is what `--model` takes.
export interface OmpModel {
  selector: string
  name?: string
  provider: string
  context_window?: number
  thinking?: string[]
}

export interface OmpModels {
  models: OmpModel[]
  // Why the list is empty (omp missing, too old, ssh failed); the picker still
  // takes a typed selector.
  error?: string
}

// One git repo discovered under repos_root, with its remembered per-repo state.
export interface RepoEntry {
  path: string
  name: string
  copy_files: string
  setup: string
  last_base_branch: string
}

export interface RepoBranches {
  branches: string[]
  remoteBranches: string[]
  default: string
}

// The body POSTed to /api/create-agent.
export interface TelemetryConfig {
  // The stored choice (on unless switched off).
  enabled: boolean
  // Whether anything is actually sent: also needs the environment to allow it
  // and a build with an ingestion key.
  active: boolean
  // "DO_NOT_TRACK" or "LASSO_TELEMETRY" when lasso's environment holds it off.
  env_off: string
  has_key: boolean
  privacy_url: string
}

export interface CreateAgentPayload {
  // Host to create on ("local" or an ssh-config alias); omit for the active
  // host. Sent so the create targets the picked host's backend directly instead
  // of depending on the UI's active host having been switched there first.
  host?: string
  type: "git" | "scratch"
  // The agent's instruction; its first line becomes the title (branch/dir name,
  // workspace label, list/toast headline).
  prompt: string
  repo?: string
  base_branch?: string
  branch_prefix?: string
  branch_name?: string
  agent: string
  // Model for the agent's CLI (its --model flag); omit for the harness default.
  model?: string
  // Thinking effort level, one of the harness's effort_levels; omit for the
  // CLI's own default. The server drops anything the harness doesn't list.
  effort?: string
  // Free-form CLI flags appended verbatim to the launch command.
  extra_args?: string
  notes?: string
  plan_mode: boolean
  // Turn on the harness's advisor runtime (omp's --advisor); the server drops it
  // for a harness that has no such flag.
  advisor: boolean
  // omp model preset to launch with (one of the omp harness's model_presets);
  // omit for none. The server drops it for any other harness and refuses a
  // name the host's omp config doesn't define.
  model_preset?: string
  // Rename the agent from its prompt (true) or not (false), overriding the
  // auto-title setting for this agent; omit to follow the setting.
  auto_title?: boolean
  attachments?: string[]
  upload_dir?: string
}
export interface CreateTerminalPayload {
  host?: string
  command: string
  // Absolute or ~-relative, on `host`; blank keeps the server's default.
  cwd?: string
  workspace_id?: string
  workspace_name?: string
  tab_name?: string
  focus?: boolean
}

export interface CreateTerminalResult {
  workspace_id: string
  tab_id?: string
  root_pane: string
  command_error?: string
  tab_name_error?: string
}

// GET /api/push: the key a subscription must be minted with, and the devices
// lasso currently pushes to. Endpoints are deliberately absent — an endpoint is
// a bearer capability to push to that device — so a row is identified by a short
// digest of it.
export interface PushDevice {
  id: string
  // The notify device the subscription belongs to (lib/notify.ts).
  device?: string
  label: string
  created_at?: string
  last_ok?: string
  last_error?: string
}

// One page of the shared browser, as /api/browser lists it.
export interface BrowserPage {
  id: string
  url: string
  title: string
}

// GET /api/browser: the shared Chromium lasso supervises on its OWN machine
// (whatever host a tab is on). `reason` says why it is unavailable, or what the
// last launch failed with; `pages` is only filled while it runs.
export interface BrowserStatus {
  available: boolean
  running: boolean
  binary: string
  reason: string
  idle_minutes: number
  started_at: string
  // Launched under a systemd CPU/memory cap.
  capped: boolean
  // The limits in force (or that the next launch gets): systemd CPUQuota and
  // MemoryHigh syntax, "" when that limit is off. Set by LASSO_BROWSER_CPU /
  // LASSO_BROWSER_MEM or the -browser-cpu / -browser-mem flags.
  cpu_quota: string
  mem_high: string
  pages: BrowserPage[] | null
  ws_path: string
  // The browser_* tools on lasso's /mcp: chrome-devtools-mcp bridged to
  // agents, one child per MCP session per browser it has used.
  // `tools_available` is false when it is not installed on lasso's machine or
  // LASSO_BROWSER_MCP=off, with `tools_reason` saying which (and how to
  // install it); `tools_sessions` counts sessions actually using a browser.
  tools_available?: boolean
  tools_binary?: string
  tools_reason?: string
  tools_sessions?: number
  // Every browser, default first. Absent from an older server, which has only
  // the one browser the top-level fields describe.
  profiles?: BrowserProfileStatus[]
}

// One browser: its own Chromium (or a remote one lasso dials), with its own
// persistent cookies and logins. The server stores a browser as a "profile",
// hence the names. `ws_path` is a lasso-origin path: "/cdp" for the default
// browser and "/cdp/p/<id>" otherwise.
export interface BrowserProfileStatus {
  id: string
  name: string
  default: boolean
  running: boolean
  started_at: string
  capped: boolean
  reason: string
  pages: BrowserPage[] | null
  ws_path: string
}

export type BrowserAction = "start" | "stop" | "restart"

// postBrowser answers the status the server returns, or throws its `reason`: a
// failed start is a 502 whose body is the same status JSON, and httpError would
// otherwise surface the raw JSON rather than the sentence inside it.
async function postBrowser(url: string, body: unknown): Promise<BrowserStatus> {
  const r = await hostFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (r.ok) return (await r.json()) as BrowserStatus
  if ((r.headers.get("content-type") || "").includes("json")) {
    const v: { reason?: unknown } | null = await r.json().catch(() => null)
    if (typeof v?.reason === "string" && v.reason) {
      throw new ApiError(v.reason, r.status)
    }
    throw new ApiError(`HTTP ${r.status}`, r.status)
  }
  throw await httpError(r)
}

// ---------------------------------------------------------------------------
// Plugins (plugins.go) — see lib/plugins.ts
// ---------------------------------------------------------------------------

// One tab as the operator approves it: exactly one of `entry` (a file in the
// plugin's directory, served by lasso) or `url` (framed as-is).
export interface PluginTabPermission {
  id: string
  label?: string
  entry?: string
  url?: string
}

export interface PluginSecretPermission {
  name: string
  // The only hosts the secret's value may be sent to — the sandbox substitutes
  // it into traffic to these and nowhere else.
  hosts: string[]
}

// Everything enabling a plugin approves. The server fingerprints exactly this,
// so a manifest that changes any of it reads as needs_approval again.
export interface PluginPermissions {
  tabs: PluginTabPermission[] | null
  // Pages for the main window (the footer's view menu). Absent on an older
  // server.
  views?: PluginTabPermission[] | null
  mcp?: {
    image: string
    // The VM image it boots when the operator runs it in a VM. Absent = lasso's
    // default (or an older server).
    vm_image?: string
    command: string[]
    // host[:port] egress allowlist; empty = no network at all.
    network: string[]
    env_keys: string[]
    secrets: PluginSecretPermission[]
  }
  // Themes and fonts it contributes. Absent on an older server.
  themes?: string[] | null
  fonts?: PluginFontPermission[] | null
  // Agents its pages may read the chat of and type into (the bridge's chat.*
  // methods). Absent on an older server.
  agents?: PluginAgentPermission[] | null
}

export interface PluginAgentPermission {
  name: string
  host: string
}

// What a plugin chat call asks for: one granted agent, by herdr name, on a
// host (default local). The server resolves the pane; a page never names one.
export interface PluginChatTarget {
  agent: string
  host?: string
}

export type PluginFontCategory = "sans" | "serif" | "display" | "mono"

export interface PluginFontPermission {
  id: string
  family: string
  category: PluginFontCategory
}

// A theme a plugin contributes. `key_taken` means another theme already owns
// the id, so this one is skipped (and a warning says so).
export interface PluginThemeInfo {
  id: string
  label: string
  key_taken?: boolean
}

// One file of a plugin font. `url` is "/plugins/<name>/<file>".
export interface PluginFontFace {
  url: string
  weight: number
  style: "normal" | "italic"
}

export interface PluginFontInfo {
  id: string
  // "plugin:<name>:<id>" — what ui_state.typography stores.
  global_id: string
  family: string
  category: PluginFontCategory
  license?: string
  // Only filled while the plugin is enabled.
  faces?: PluginFontFace[] | null
}

// A named setting of the chat view's text a plugin contributes. Listed whatever
// the plugin's state; lib/chat-text.ts applies only an enabled plugin's, and
// re-checks every number against its own range table.
export interface PluginChatStyleInfo extends ChatTextValues {
  id: string
  // "plugin:<name>:<id>" — what ui_state.chat_text.preset stores.
  global_id: string
  label: string
  // One of the same plugin's fonts, as its global id.
  font?: string
}

// A tab lasso will render: only present while the plugin is enabled and
// approved. `src` is "/plugins/<name>/<entry>" or the tab's own url.
export interface PluginTabInfo {
  id: string
  // "plugin:<name>:<id>" — the id ui_state.sidebar_tabs orders by.
  global_id: string
  label: string
  icon: string
  src: string
}

// How a plugin came to be in lasso (plugin_sources in lasso.db). "github" is
// a managed checkout lasso cloned and can update or uninstall; "linked" is a
// directory elsewhere registered for development (never copied, never
// deleted); "local" is a directory someone put in the plugins dir by hand.
// Absent on an older server — read it through lib/plugins.ts:pluginSourceOf.
export type PluginSourceKind = "github" | "linked" | "local"

export interface PluginSourceInfo {
  kind: PluginSourceKind
  // owner/repo[/subdir] for github.
  source?: string
  ref?: string
  // The exact commit a github install is at.
  commit?: string
  installed_at?: string
  // The linked directory.
  path?: string
}

// What install/update preview staged: the same permission shape the listing
// carries, so the approval dialog is the same list. `token` names the staged
// checkout for confirm/cancel; it expires server-side after 10 minutes.
export interface PluginPreview {
  token: string
  name: string
  version?: string
  description?: string
  source: string
  ref?: string
  commit?: string
  fingerprint: string
  permissions: PluginPermissions
  themes?: (PluginThemeInfo | string)[] | null
  fonts?: (PluginFontInfo | PluginFontPermission)[] | null
  warnings?: string[] | null
  // Update previews only: the commit installed now, and whether the new
  // manifest asks for different permissions than the approved one.
  current_commit?: string
  changes_permissions?: boolean
}

export type PluginState = "disabled" | "enabled" | "needs_approval" | "invalid"

export type PluginMCPStatus =
  | "stopped"
  | "starting"
  | "running"
  | "error"
  | "unavailable"

export interface Plugin {
  name: string
  version: string
  description: string
  dir: string
  state: PluginState
  // Why an invalid manifest was refused.
  error?: string
  // Operator-only: its MCP server runs on this machine, outside the sandbox.
  trusted: boolean
  // Operator-only: its sandbox is a VM (own kernel) instead of a container.
  // Absent on an older server.
  vm?: boolean
  // Where its MCP server runs: trusted wins over vm. Absent on an older server.
  isolation?: PluginIsolation
  // Digest of `permissions`. Enable sends it back so the server approves only
  // what the human was shown (409 if the manifest changed in between).
  fingerprint?: string
  permissions: PluginPermissions
  tabs: PluginTabInfo[] | null
  // Main-window views, same shape as tabs (global_id "plugin:<name>:<id>",
  // the left view's id). Only while enabled. Absent on an older server.
  views?: PluginTabInfo[] | null
  // Appearance contributions. Absent on an older server.
  themes?: PluginThemeInfo[] | null
  fonts?: PluginFontInfo[] | null
  chat_styles?: PluginChatStyleInfo[] | null
  // Non-fatal problems (a theme id already taken, …), shown in Settings.
  warnings?: string[] | null
  // Where it came from. Absent on an older server (read as "local").
  source?: PluginSourceInfo | null
  // Its one writable directory (<lassoDir>/plugin-data/<name>/).
  data_dir?: string
  mcp?: {
    status: PluginMCPStatus
    detail?: string
    tools: string[] | null
    sandboxed: boolean
  }
}

export type PluginIsolation = "host" | "container" | "vm"

// The sandbox plugin MCP servers run in (isb). `available` needs both a new
// enough isb and its daemon running (`isb serve` runs the egress proxy).
export interface PluginSandboxStatus {
  kind: string
  available: boolean
  path?: string
  version?: string
  serve_running?: boolean
  reason?: string
}

export interface PluginsPayload {
  dir: string
  // Absent on an older server.
  sandbox?: PluginSandboxStatus
  plugins: Plugin[] | null
}

// What a plugin's MCP tool answered — MCP's CallToolResult, passed through
// untouched to the tab that asked.
export type PluginCallResult = Record<string, unknown>

export type PluginAction = "enable" | "disable" | "restart"

// postAction is postJSON for endpoints whose body the caller does not read:
// an empty or non-JSON 200 is still a success, where postJSON would throw
// parsing it.
async function postAction(url: string, body: unknown): Promise<void> {
  const r = await hostFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw await httpError(r)
}

export interface PluginLog {
  lines: string[]
  // Why the log is empty (no MCP server, no sandbox, nothing logged yet), so an
  // empty box explains itself instead of reading as a failure.
  note?: string
}

// fetchPluginLog accepts the log endpoint answering either JSON — `{lines: [...],
// note?}` or `{log: "..."}` — or plain text.
async function fetchPluginLog(url: string): Promise<PluginLog> {
  const r = await hostFetch(url, { signal: AbortSignal.timeout(20_000) })
  if (!r.ok) throw await httpError(r)
  const body = await r.text()
  if ((r.headers.get("content-type") || "").includes("json")) {
    try {
      const v = JSON.parse(body) as unknown
      if (Array.isArray(v)) return { lines: v.map(String) }
      if (v && typeof v === "object") {
        const o = v as { lines?: unknown; log?: unknown; note?: unknown }
        const note = typeof o.note === "string" ? o.note : undefined
        if (Array.isArray(o.lines)) return { lines: o.lines.map(String), note }
        if (typeof o.log === "string") return { lines: splitLines(o.log), note }
      }
    } catch {
      // Not JSON after all: fall through to text.
    }
  }
  return { lines: splitLines(body) }
}

function splitLines(s: string): string[] {
  const lines = s.split("\n")
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  return lines
}

// One kind of notification a device can choose (notify.go's catalog).
export interface NotifyKind {
  id: string
  label: string
  description: string
  default: boolean
}

export interface NotifyView {
  kinds: NotifyKind[]
  device: { id: string; label?: string; wants: Record<string, boolean> }
}

// A notification as the live channel delivers it to an open client (the
// `notification` SSE event, notifylive.go).
export interface LiveNotification {
  id: string
  at: number
  kind: string
  level?: "error" | "info" | "success"
  // The bot a pane's event is about (a bot is a herdr agent too).
  bot?: string
  title: string
  body?: string
  tag?: string
  host?: string
  url?: string
  icon?: string
}

export interface PushConfig {
  public_key: string
  devices: PushDevice[]
}

async function getJSON<T>(url: string, timeoutMs?: number): Promise<T> {
  let r: Response
  try {
    r = await hostFetch(
      url,
      timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : undefined
    )
  } catch (e) {
    // A request that never lands must surface as an error, not as a spinner the
    // user stares at forever.
    if (e instanceof DOMException && e.name === "TimeoutError") {
      throw new Error(`${url} timed out after ${(timeoutMs ?? 0) / 1000}s`)
    }
    throw e
  }
  if (!r.ok) throw await httpError(r)
  return (await r.json()) as T
}

async function postJSON<T>(url: string, body: unknown): Promise<T> {
  const r = await hostFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw await httpError(r)
  return (await r.json()) as T
}

// withHost appends ?host=/&host= to a config endpoint so it targets a specific
// host's own settings (its lasso.db). Omitted = this tab's own host.
function withHost(url: string, host?: string): string {
  if (!host) return url
  return `${url}${url.includes("?") ? "&" : "?"}host=${encodeURIComponent(host)}`
}

// The host attach currently in flight (if any) — see api.attachHost.
let hostAttach: {
  host: string
  promise: Promise<{ active: string; version: string; protocol: number }>
} | null = null

// Internal AI (llm.go): the OpenAI-compatible endpoint lasso uses to name new
// agents and terminal tabs. Server-level, like auto-title: the endpoint is
// reached from lasso's own machine, whichever host the agent lands on. Key
// NAMES only — a key's value is never returned.
export interface LLMConfig {
  base_url: string
  model: string
  key_name: string
  // unconfigured (base_url empty), incomplete (no model yet), ready
  // (base_url + model set) or unreadable (the stored value does not parse).
  state: "unconfigured" | "incomplete" | "ready" | "unreadable"
  reason?: string
}

export interface LLMConfigPatch {
  base_url?: string
  model?: string
  key_name?: string
}

// Daily Claude Code update restarts for claude bots (botupdates.go). Claude
// Code updates itself, but a running bot keeps the version it started with;
// at `time` in `timezone` lasso restarts each idle claude bot whose host has a
// newer one installed, waiting up to `window_minutes` for a busy bot.
export interface BotUpdates {
  enabled: boolean
  time: string // HH:MM, 24-hour
  timezone: string // IANA
  next_run?: string // RFC 3339, while enabled
  in_window: boolean
  window_minutes: number
  reason?: string
  bots: BotUpdateBot[]
}

export interface BotUpdateBot {
  name: string
  host: string
  runtime: "claude" | "omp"
  running?: string
  installed?: string
  outdated: boolean
  error?: string
}

export interface BotUpdatesPatch {
  enabled?: boolean
  time?: string
  timezone?: string
}

export interface LLMModels {
  models: string[]
  // Present when the fetch failed; the group stays usable (a model can be
  // typed in by hand).
  error?: string
}

export interface FileFindListing {
  root: string
  files: string[]
  // Cut short at the file cap or (outside a repository) the walk's time budget.
  truncated: boolean
  source: "git" | "walk"
}

// An ask (clientasks.go): a bot's question waiting on a person's decision.
export interface AskOption {
  id: string
  label: string
  default?: boolean
  // A line under the label; only an agent's question carries one.
  detail?: string
}

export interface AskAttachment {
  kind: "draft" | "pr" | "doc" | "link" | "upload"
  label?: string
  ref?: string
  url?: string
  preview?: string
}

export interface Ask {
  id: string
  // On a dropped ask that can still be brought back (api.asks.reopen).
  undo_until?: string
  // Empty on an agent's question, which has `agent` instead.
  bot: string
  thread_id: string
  // The ask's own thread with its bot, once "Open thread" made it.
  discussion_thread_id?: string
  agent?: {
    name?: string
    host: string
    pane_id: string
    n: number
    of: number
    // "sent", "waiting", or why the answer could not be typed.
    delivery?: string
  }
  area?: string
  subject?: string
  blocking: "money" | "people" | "deadline" | "none"
  rank: number
  question: string
  why?: string
  attachment?: AskAttachment
  options: AskOption[]
  allow_other: boolean
  deadline?: string
  on_expire?: string
  state:
    | "new"
    | "seen"
    | "snoozed"
    | "answered"
    | "dropped"
    | "expired"
    | "withdrawn"
  snoozed_until?: string
  answer?: {
    choice?: string
    label?: string
    other?: string
    message_id?: string
    via?: string
    at: string
  }
  revision: number
  created_at: string
  updated_at: string
  closed_at?: string
  // The bot finished what the ask was about (ask_resolve), with its note.
  resolved_at?: string
  resolution?: string
}

export interface AskPerson {
  id: string
  name: string
}

// The operator's Inbox (clientasks_operator.go): the asks of the one app user
// lasso's own UI acts as, or why there is none yet.
export interface AskInbox {
  asks: Ask[]
  counts: { waiting: number; snoozed: number }
  operator?: AskPerson | null
  reason?: string
  candidates?: AskPerson[]
}

// Your own threads with your bots (the phone app's conversations), read and
// written by lasso's web UI as the operator's app user (/api/operator,
// clientasks_operator.go).
export interface ThreadAttachment {
  id: string
  name: string
  type: string
  size: number
  width?: number
  height?: number
  // /client/v1/attachments/<id>, the phone's address: operatorFileURL turns it
  // into the one this UI may fetch.
  url?: string
  expired?: boolean
}

export interface ThreadMessage {
  id: string
  thread_id: string
  cursor: string
  role: "user" | "bot" | "system"
  bot?: string
  text: string
  done: boolean
  attachments: ThreadAttachment[]
  state?: "queued" | "delivered" | "failed"
  failed_reason?: string
  client_id?: string
  system?: { type: string; bot?: string; by: string; title?: string }
  // The first message of an ask's own thread carries the ask, as it now reads.
  ask?: Ask
  created_at: string
}

export interface BotThread {
  id: string
  kind: "main" | "thread"
  bot?: string
  title?: string
  bots: { name: string; lead: boolean }[]
  state: string
  unread: number
  last_message?: {
    id: string
    cursor: string
    role: string
    bot?: string
    preview: string
    created_at: string
  }
  last_activity_at: string
  created_at: string
}

export function operatorFileURL(a: ThreadAttachment): string | undefined {
  return a.url && !a.expired
    ? `/api/operator/attachments/${encodeURIComponent(a.id)}`
    : undefined
}

function operatorThreadURL(id: string, rest = ""): string {
  return `/api/operator/threads/${encodeURIComponent(id)}${rest}`
}

// A Claude Code mod's pane as lasso mirrors it (modpanes.go): plain data the
// server has already cut down to Box, Text, Button and Code.
export type ModPaneNode =
  | string
  | number
  | boolean
  | ModPaneNode[]
  | {
      type?: "Box" | "Text" | "Button" | "Code"
      props?: Record<string, string | number | boolean>
      children?: ModPaneNode[]
    }

export interface ModPane {
  mod: string
  id: string
  title: string
  rev: number
  beat: number
  stale: boolean
  tree: ModPaneNode
}

export const api = {
  modPanes: {
    list: (pane: string) =>
      getJSON<{ host: string; panes: ModPane[] }>(
        `/api/mod-panes?pane=${encodeURIComponent(pane)}`
      ),
    press: (body: {
      pane: string
      mod: string
      id: string
      key: string
      rev: number
    }) => postJSON<{ ok: true }>("/api/mod-panes/press", body),
  },
  threads: {
    list: (bot: string) =>
      getJSON<{ threads: BotThread[] }>(
        `/api/operator/threads?limit=100&state=all&bot=${encodeURIComponent(bot)}`
      ),
    // The newest page, or the messages after a cursor.
    messages: (id: string, after?: string) =>
      getJSON<{ messages: ThreadMessage[]; older_cursor: string | null }>(
        operatorThreadURL(
          id,
          after ? `/messages?limit=100&after=${after}` : "/messages?limit=100"
        )
      ),
    older: (id: string, before: string) =>
      getJSON<{ messages: ThreadMessage[]; older_cursor: string | null }>(
        operatorThreadURL(id, `/messages?limit=100&before=${before}`)
      ),
    send: (
      id: string,
      body: { text: string; attachments?: string[]; client_id: string }
    ) =>
      postJSON<{ message: ThreadMessage }>(
        operatorThreadURL(id, "/messages"),
        body
      ),
    create: (bot: string, text: string, client_id: string) =>
      postJSON<{ thread: BotThread }>("/api/operator/threads", {
        bots: [bot],
        client_id,
        message: { text, client_id: `${client_id}.m` },
      }),
    read: (id: string, cursor: string) =>
      postJSON<unknown>(operatorThreadURL(id, "/read"), { cursor }),
    update: (id: string, body: { state?: "open" | "archived" }) =>
      sendJSON<{ thread: BotThread }>("PATCH", operatorThreadURL(id), body),
    upload: async (id: string, file: File): Promise<ThreadAttachment> => {
      const r = await hostFetch(
        operatorThreadURL(
          id,
          `/attachments?name=${encodeURIComponent(file.name)}`
        ),
        { method: "POST", body: file }
      )
      if (!r.ok) throw await httpError(r)
      return ((await r.json()) as { attachment: ThreadAttachment }).attachment
    },
  },
  asks: {
    list: () => getJSON<AskInbox>("/api/asks?state=all"),
    operator: () =>
      getJSON<{
        operator: AskPerson | null
        chosen: boolean
        reason?: string
        candidates: AskPerson[]
      }>("/api/asks/operator"),
    setOperator: (user_id: string | null) =>
      sendJSON<{ operator: AskPerson | null }>("PUT", "/api/asks/operator", {
        user_id,
      }),
    answer: (
      id: string,
      body: { choice?: string; other?: string; message_id?: string }
    ) =>
      postJSON<{ ask: Ask }>(`/api/asks/${encodeURIComponent(id)}/answer`, {
        ...body,
        via: "tap",
      }),
    seen: (id: string) =>
      postJSON<{ ask: Ask }>(`/api/asks/${encodeURIComponent(id)}/seen`, {}),
    snooze: (id: string, until: string | null) =>
      postJSON<{ ask: Ask }>(`/api/asks/${encodeURIComponent(id)}/snooze`, {
        until,
      }),
    drop: (id: string) =>
      postJSON<{ ask: Ask }>(`/api/asks/${encodeURIComponent(id)}/drop`, {}),
    // The ask's own thread with its bot: made (and started with the ask) the
    // first time, the same thread after.
    thread: (id: string) =>
      postJSON<{ ask: Ask; thread: { id: string } }>(
        `/api/asks/${encodeURIComponent(id)}/thread`,
        {}
      ),
    // Undo a drop, while its `undo_until` has not passed.
    reopen: (id: string) =>
      postJSON<{ ask: Ask }>(`/api/asks/${encodeURIComponent(id)}/reopen`, {}),
  },
  active: () => getJSON<ActiveState>("/api/active"),
  // The live theme, or — with `name` — that theme RESOLVED without switching
  // anything: same payload, no config write, no fleet-wide re-theme. That is
  // what lets a browser wear a palette of its own (the preferred light/dark
  // themes in Settings) while herdr and every other tab keep theirs.
  theme: (name?: string) =>
    getJSON<ThemePayload>(
      name ? `/api/theme?name=${encodeURIComponent(name)}` : "/api/theme"
    ),
  // Every selectable theme with its metadata: source, swatches, and the
  // backgrounds it shipped with (see ThemeCatalogEntry).
  themeCatalog: () =>
    getJSON<{ themes: ThemeCatalogEntry[] }>("/api/omarchy-themes"),
  // Clone and install a community Omarchy theme from its git URL. Slow (a
  // clone), and answers with the whole catalog so the caller can render the new
  // entry without a second round trip.
  installTheme: (url: string) =>
    postJSON<{ installed: string; themes: ThemeCatalogEntry[] }>(
      "/api/omarchy-themes",
      { url }
    ),
  // Writes [theme].name in herdr's config.toml (the shared source of truth) —
  // herdr reloads it and lasso follows via the theme_rev SSE bump.
  setTheme: (name: string) =>
    postJSON<{ ok: boolean; name: string }>("/api/theme-set", { name }).then(
      (r) => {
        trackFeature("theme_changed")
        return r
      }
    ),
  // Starts a push of a theme to local herdr and every reachable, non-opted-out
  // host. `palette` is the theme THIS browser resolved ("" to follow herdr's own
  // config) — the server cannot derive it, since appearance "system" resolves
  // per device.
  // Everything else about theme sync is implicit (a theme change fans out, a
  // host that missed one catches up on its next probe), so this is the only way
  // to force the question. It returns when the push starts; the per-host result
  // arrives as a notice toast.
  // `quiet` drops that toast on SUCCESS only — for the automatic push an
  // appearance change makes (lib/mode.ts:pushPaletteToFleet), where a fleet-wide
  // "synced to 14 hosts" on every click is noise. A host that REFUSED the write
  // still toasts either way: that is the one thing worth interrupting for.
  syncThemeNow: (palette: string, quiet = false) =>
    postJSON<ThemeSyncStarted>("/api/theme-sync", { palette, quiet }),
  // Flips the server-level "sync agent themes" toggle (no theme change).
  setSyncAgentThemes: (enabled: boolean) =>
    postJSON<{ ok: boolean; sync_agent_themes: boolean }>("/api/theme-set", {
      sync_agent_themes: enabled,
    }),
  // Switches every theme write lasso makes to ONE host on or off ("local" or an
  // ssh alias): herdr's config.toml there plus its agent theme files. Turning it
  // back on pushes the current theme to that host right away when it's reachable.
  setHostThemeSync: (host: string, enabled: boolean) =>
    postJSON<{ ok: boolean; theme_sync_off: string[] }>("/api/theme-set", {
      theme_sync_host: host,
      theme_sync: enabled,
    }),

  // Whether new agents are re-titled from their prompt by a local agent CLI
  // (autotitle.go). A server-level setting of the box lasso runs on — the CLI
  // runs there, not on the host the agent was created on — so unlike the
  // creator defaults it isn't host-scoped.
  // Whether a page lets the Browser tab embed it (frameable.go). null = the
  // server couldn't fetch it, so nothing is known.
  frameable: (url: string) =>
    getJSON<{ frameable: boolean | null; reason?: string }>(
      `/api/frameable?url=${encodeURIComponent(url)}&origin=${encodeURIComponent(location.origin)}`,
      8000
    ),
  // The shared browser (browser.go). Server-level: it always runs on lasso's
  // own machine, so the tab's host is irrelevant to it.
  browserStatus: () => getJSON<BrowserStatus>("/api/browser", 10_000),
  // `profile` omitted = the default profile (what an older server has).
  browserAction: (action: BrowserAction, profile?: string) =>
    postBrowser("/api/browser", profile ? { action, profile } : { action }),
  createBrowserProfile: (p: { name: string; id?: string }) =>
    postJSON<BrowserProfileStatus>("/api/browser/profiles", p),
  updateBrowserProfile: async (
    id: string,
    patch: { name?: string }
  ): Promise<BrowserProfileStatus> => {
    const r = await hostFetch(
      `/api/browser/profiles/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }
    )
    if (!r.ok) throw await httpError(r)
    return (await r.json()) as BrowserProfileStatus
  },
  deleteBrowserProfile: async (id: string): Promise<void> => {
    const r = await hostFetch(
      `/api/browser/profiles/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    )
    if (!r.ok) throw await httpError(r)
  },
  // Plugins (plugins.go). Server-level like the browser: plugins run on
  // lasso's own machine whatever host a tab is driving. Every state change also
  // bumps plugins_rev, which is what refetches every OTHER tab.
  plugins: () => getJSON<PluginsPayload>("/api/plugins", 10_000),
  reloadPlugins: () => postJSON<PluginsPayload>("/api/plugins/reload", {}),
  // enable carries the fingerprint of the permissions the human was shown, so
  // a manifest edited while the dialog was open is refused (409) rather than
  // approved unseen.
  pluginAction: (name: string, action: PluginAction, fingerprint?: string) =>
    postAction(
      `/api/plugins/${encodeURIComponent(name)}/${action}`,
      fingerprint ? { fingerprint } : {}
    ).then((r) => {
      if (action === "enable") trackFeature("plugin_enabled")
      return r
    }),
  setPluginTrusted: (name: string, trusted: boolean) =>
    postAction(`/api/plugins/${encodeURIComponent(name)}/trust`, { trusted }),
  // Container (vm: false, the default) or VM. A flip restarts its MCP server;
  // it has no effect while the plugin is trusted.
  setPluginIsolation: (name: string, vm: boolean) =>
    postAction(`/api/plugins/${encodeURIComponent(name)}/isolation`, { vm }),
  // One of THIS plugin's own MCP tools (the server refuses another's), for the
  // tab bridge's tool.call.
  pluginCall: (name: string, tool: string, args: Record<string, unknown>) =>
    postJSON<PluginCallResult>(
      `/api/plugins/${encodeURIComponent(name)}/call`,
      { tool, arguments: args }
    ),
  // A plugin page's agent grant (the bridge's chat.* methods). The plugin is
  // the bridge's own; the server checks the approved grant covers the agent
  // and resolves its pane by name, then reads and types exactly as the chat
  // view does.
  pluginChat: (name: string, t: PluginChatTarget, before?: number) => {
    const q = new URLSearchParams({ agent: t.agent })
    if (t.host) q.set("host", t.host)
    if (before) q.set("before", String(before))
    return getJSON<ChatPayload>(
      `/api/plugins/${encodeURIComponent(name)}/chat?${q}`
    )
  },
  pluginChatSend: (name: string, t: PluginChatTarget, text: string) =>
    postJSON<ChatSendResult>(
      `/api/plugins/${encodeURIComponent(name)}/chat/send`,
      { ...t, text }
    ),
  pluginChatAnswer: (
    name: string,
    t: PluginChatTarget,
    expect: string,
    labels: string[],
    answers: { selected: number[]; multi: boolean; options: number }[]
  ) =>
    postJSON<ChatAnswerResult>(
      `/api/plugins/${encodeURIComponent(name)}/chat/answer`,
      { ...t, expect, labels, answers }
    ),
  pluginChatStop: (name: string, t: PluginChatTarget) =>
    postJSON<{ outcome: "sent" | "refused" | "uncertain"; detail?: string }>(
      `/api/plugins/${encodeURIComponent(name)}/chat/stop`,
      t
    ),
  // Install from GitHub: preview clones into staging and answers what the
  // manifest asks for; confirm sends that preview's fingerprint back (409 if
  // the staged manifest is not the one shown) and returns the listing.
  // Nothing here reaches GitHub from the browser — lasso does the cloning.
  pluginInstallPreview: (source: string, ref?: string) =>
    postJSON<PluginPreview>(
      "/api/plugins/install/preview",
      ref ? { source, ref } : { source }
    ),
  pluginInstallConfirm: (token: string, fingerprint: string, enable: boolean) =>
    postJSON<PluginsPayload>("/api/plugins/install/confirm", {
      token,
      fingerprint,
      enable,
    }),
  // Drops a staged checkout (install or update preview) nobody confirmed.
  pluginInstallCancel: (token: string) =>
    postAction("/api/plugins/install/cancel", { token }),
  pluginLink: (path: string, enable = false) =>
    postAction("/api/plugins/link", enable ? { path, enable } : { path }),
  pluginUnlink: (name: string) =>
    postAction(`/api/plugins/${encodeURIComponent(name)}/unlink`, {}),
  pluginUninstall: (name: string, purgeData = false) =>
    postAction(`/api/plugins/${encodeURIComponent(name)}/uninstall`, {
      purge_data: purgeData,
    }),
  pluginUpdatePreview: (name: string) =>
    postJSON<PluginPreview>(
      `/api/plugins/${encodeURIComponent(name)}/update/preview`,
      {}
    ),
  pluginUpdateConfirm: (name: string, token: string, fingerprint: string) =>
    postAction(`/api/plugins/${encodeURIComponent(name)}/update/confirm`, {
      token,
      fingerprint,
    }),
  // Recent log lines: the MCP server's stderr (through isb exec when
  // sandboxed), kept in a ring. A one-shot read — nothing streams.
  pluginLog: (name: string, lines = 200) =>
    fetchPluginLog(
      `/api/plugins/${encodeURIComponent(name)}/log?lines=${lines}`
    ),
  autoTitle: () => getJSON<{ enabled: boolean }>("/api/auto-title"),
  setAutoTitle: (enabled: boolean) =>
    postJSON<{ enabled: boolean }>("/api/auto-title", { enabled }),
  // The Internal AI endpoint behind the titler (llm.go). Server-level: the
  // endpoint is reached from lasso's own machine.
  llmConfig: () => getJSON<LLMConfig>("/api/llm/config"),
  // Push to the phone apps (clientpush.go): references only, never a key.
  clientPush: () => getJSON<ClientPushConfig>("/api/client-push"),
  setClientPush: (patch: ClientPushPatch) =>
    postJSON<ClientPushConfig>("/api/client-push", patch),
  testClientPush: (userID: string, deviceID: string) =>
    postJSON<{
      ok: boolean
      status?: number
      reason?: string
      provider: string
      token_deleted?: boolean
    }>("/api/client-push/test", { user_id: userID, device_id: deviceID }),
  setLLMConfig: (patch: LLMConfigPatch) =>
    postJSON<LLMConfig>("/api/llm/config", patch),
  // The endpoint's /models for the picker. `refresh` bypasses the short cache.
  llmModels: (refresh = false) =>
    getJSON<LLMModels>(`/api/llm/models${refresh ? "?refresh=1" : ""}`, 12_000),
  // One tiny completion, to prove the endpoint and key work.
  testLLM: () =>
    postJSON<{ ok: boolean; error?: string; elapsed_ms?: number }>(
      "/api/llm/test",
      {}
    ),
  // Daily Claude Code update restarts for claude bots (botupdates.go).
  // `bots: false` skips the per-bot version check (an ssh call per host).
  botUpdates: (bots = true) =>
    getJSON<BotUpdates>(`/api/bot-updates${bots ? "" : "?bots=0"}`, 20_000),
  setBotUpdates: (patch: BotUpdatesPatch) =>
    postJSON<BotUpdates>("/api/bot-updates", patch),
  // Anonymous usage analytics (telemetry.go): the stored choice, whether
  // anything is actually sent, and what holds it off.
  telemetryConfig: () => getJSON<TelemetryConfig>("/api/telemetry/config"),
  setTelemetry: (enabled: boolean) =>
    postJSON<TelemetryConfig>("/api/telemetry/config", { enabled }),

  // Notifications (webpush.go). The config carries the VAPID public key a
  // subscription must be minted with plus the devices already registered; the
  // subscribe body is the browser's own PushSubscription JSON, passed through
  // verbatim so nothing here has to understand its key encoding (lib/push.ts).
  pushConfig: () => getJSON<PushConfig>("/api/push"),
  // `device` links the subscription to this browser's notify device, whose
  // choices filter what it is pushed (lib/notify.ts).
  pushSubscribe: (sub: PushSubscriptionJSON, origin: string, device: string) =>
    postJSON<{ ok: boolean; devices: number }>("/api/push/subscribe", {
      ...sub,
      origin,
      device,
    }),
  // Which notifications a device takes (notifydevices.go): the catalog of
  // kinds and the device's resolved choice for each.
  notify: (device: string) =>
    getJSON<NotifyView>(`/api/notify?device=${encodeURIComponent(device)}`),
  // Merged per kind; null brings a kind back to its default.
  notifyDevice: (body: {
    id: string
    label?: string
    kinds?: Record<string, boolean | null>
  }) => postJSON<NotifyView>("/api/notify/device", body),
  pushUnsubscribe: (endpoint: string) =>
    postJSON<{ ok: boolean; devices: number }>("/api/push/unsubscribe", {
      endpoint,
    }),
  // Sends one notification down the real pipeline — same encryption, same
  // service worker — and reports per-device failures instead of a bare 200, so
  // "it says it's on but nothing arrives" has an answer.
  pushTest: () =>
    postJSON<{ ok: boolean; devices?: number; error?: string }>(
      "/api/push/test",
      {}
    ),

  // The ssh-config hosts probed for a compatible herdr server. ?refresh=1 skips
  // the server-side cache (the footer's manual refresh).
  hosts: (refresh = false) =>
    getJSON<HostsPayload>(`/api/hosts${refresh ? "?refresh=1" : ""}`),

  // Attach THIS tab to a host ("local" or an alias): the server resolves and
  // pools its connection and makes sure its terminals are spawned, then reports
  // the herdr version/protocol to expect. It mutates nothing shared — the tab
  // records its own choice (setTabHost) and sends it on every later request —
  // so a second tab on another machine is unaffected.
  //
  // Client-side, attaches are still coalesced: a same-host request while one is
  // in flight shares its promise, and a different-host request queues behind it.
  // A remote host's first attach spawns two ttyds and can take a beat, and focus
  // paths judge "already there?" from SSE state that lags it — so without this,
  // clicking into a cell mid-attach fired a duplicate.
  attachHost: (host: string) => {
    if (hostAttach?.host === host) return hostAttach.promise
    const prev = hostAttach?.promise.catch(() => {}) ?? Promise.resolve()
    const promise = prev.then(() =>
      postJSON<{ active: string; version: string; protocol: number }>(
        "/api/host",
        { host }
      )
    )
    const entry = { host, promise }
    hostAttach = entry
    const clear = () => {
      if (hostAttach === entry) hostAttach = null
    }
    promise.then(clear, clear)
    return promise
  },

  // Run `herdr update` on a remote host that's behind this lasso's protocol,
  // auto-answering its interactive prompts (stop the old server = yes, which
  // exits that host's pane processes; decline the star prompt = no). Slow — it
  // downloads a release binary on the far side — and returns the captured output.
  // `elevated` says the unprivileged attempt was refused for permissions and the
  // server retried under sudo — the ordinary case for a system-wide
  // /usr/local/bin install. `error` is herdr's own sentence, not "exit status 1".
  updateHost: (host: string) =>
    postJSON<{
      ok: boolean
      output: string
      error?: string
      elevated?: boolean
    }>("/api/host-update", { host }),

  // Install herdr on a remote host (if missing) and bring it up supervised by
  // systemd --user (also installing herdr's agent-state integrations). For hosts where herdr
  // is missing or its server isn't running. Slow — downloads binaries — and
  // returns a provisioning log.
  provisionHost: (host: string) =>
    postJSON<{ ok: boolean; output: string; error?: string }>(
      "/api/host-provision",
      { host }
    ),

  // Update lasso itself: pull the latest source and let the supervisor rebuild +
  // restart it. Only works on the systemd-supervised prod install (see
  // VersionInfo.updatable); the server bounces a moment after this returns.
  selfUpdate: () =>
    postJSON<{ started: boolean; src: string; unit: string }>(
      "/api/self-update",
      {}
    ),

  panes: () => getJSON<{ panes?: Pane[] }>("/api/panes"),

  // Every pane across every machine lasso can reach, each with the host it lives
  // on. The chat's agent list reads this rather than the per-host /api/panes:
  // the agents worth showing are the fleet's, and one that only exists on
  // another machine is exactly the one you cannot reach any other way.
  //
  // It is the server's cached aggregation (panesSnapshot), so a poll landing
  // near another caller's costs nothing — but it fans out to every host, so it
  // is not a thing to fetch per row or per keystroke.
  allPanes: () => getJSON<PanesPayload>("/api/all-panes"),

  // One pane's agent session as chat rows — the mobile-friendly half of the
  // terminal. Server-side (chatview.go), because the transcript is a file on
  // the pane's host and the host is the tab's. Read-only: input still goes to
  // the real TUI, so a tool approval is answered where the agent asked for it.
  //
  // `incoming` also returns what Claude Code channels delivered (mail, texts,
  // scheduled loops) as kind "incoming" rows: the Bots view reads a bot's
  // conversation with them, the terminal's own chat leaves them out.
  chat: (pane?: string, before?: number, host?: string, incoming?: boolean) => {
    const q = new URLSearchParams()
    if (pane) q.set("pane", pane)
    if (incoming) q.set("incoming", "1")
    // `before` asks for the window ENDING at that transcript offset — the page
    // above the one on screen. Absent means the tail, which is what a view
    // opens on.
    if (before) q.set("before", String(before))
    const qs = q.toString()
    // `host` addresses the request to the machine the rows came FROM. A page is
    // more of the conversation already on screen, so it must not follow a tab
    // that has since moved to another machine — pane ids are unique per host
    // only. Omitted for the opening fetch, which is precisely the question
    // "what is this tab looking at".
    return getJSON<ChatPayload>(
      withHost(qs ? `/api/chat?${qs}` : "/api/chat", host)
    )
  },

  // Type a message into one ADDRESSED pane and report how far it got. Both the
  // host and the pane are explicit, and both come from the payload on screen:
  // hostFetch would otherwise attach whichever host the tab is on at click
  // time, and pane ids are unique per host only — so a tab that moved host
  // while a transcript was still displayed could deliver its message to a
  // different machine's pane of the same id. `?host=` outranks the header
  // (requestHost), which is the same carrier the sidebar uses for its own
  // focused-pane host.
  chatSend: (host: string, pane: string, text: string) =>
    postJSON<ChatSendResult>(withHost("/api/chat/send", host), {
      pane_id: pane,
      text,
    }),

  // The pane's "Up next" queue (chatqueue.go): lasso holds these messages and
  // types each into the pane once the agent is idle, whether or not this tab
  // is still open. Addressed to host and pane like chatSend. `session` is the
  // transcript on screen, which the queue is bound to; `client` names the tab.
  chatQueue: {
    add: (host: string, pane: string, text: string, session?: string) =>
      postJSON<ChatQueue>(withHost("/api/chat/queue", host), {
        pane_id: pane,
        text,
        session: session ?? "",
        client: clientID(),
      }),
    edit: (host: string, pane: string, id: number, text: string) =>
      sendJSON<ChatQueue>("PUT", withHost(`/api/chat/queue/${id}`, host), {
        pane_id: pane,
        text,
      }),
    remove: (host: string, pane: string, id: number) =>
      sendJSON<ChatQueue>(
        "DELETE",
        withHost(`/api/chat/queue/${id}?pane=${encodeURIComponent(pane)}`, host)
      ),
    // Pause or resume, and/or put the named waiting messages first in order.
    update: (
      host: string,
      pane: string,
      change: { paused?: boolean; order?: number[] }
    ) =>
      sendJSON<ChatQueue>("PATCH", withHost("/api/chat/queue", host), {
        pane_id: pane,
        ...change,
      }),
  },

  // Answer the ask the chat is showing by typing the keystrokes a human would
  // into its dialog — the options are picked on the card, and the dialog is
  // what receives the selection, so an approval still lands where the agent
  // asked for it.
  //
  // Host and pane are explicit for the same reason chatSend's are, and `expect`
  // is the question those picks were made against: the server checks it — or,
  // on a pane too short to show the question, its `labels` — is still on the
  // screen before typing, so a dialog that has already moved on is refused
  // instead of being answered with the wrong row.
  chatAnswer: (
    host: string,
    pane: string,
    expect: string,
    labels: string[],
    answers: {
      selected: number[]
      multi: boolean
      options: number
      // Free text typed into the dialog's "Other" row.
      custom?: string
      // The question's options carry previews (claude lays those out with no
      // "Other" row, so the server refuses `custom` there).
      previews?: boolean
      // The question's `other`, sent with `custom`: the server types only into
      // a field still showing that placeholder.
      other?: string
    }[]
  ) =>
    postJSON<ChatAnswerResult>(withHost("/api/chat/answer", host), {
      pane_id: pane,
      expect,
      labels,
      answers,
    }),
  // Interrupt the agent in one ADDRESSED pane (one Escape, refused unless it is
  // working), host and pane explicit for chatSend's reason.
  chatStop: (host: string, pane: string) =>
    postJSON<ChatStopResult>(withHost("/api/chat/stop", host), {
      pane_id: pane,
    }),

  // Bots. Server-level like plugins: the list is lasso's own, each bot names
  // the host it runs on, and every call about one bot is addressed by name.
  appUsers: {
    list: () => getJSON<{ users: AppUser[] }>("/api/app-users"),
    create: (body: { name: string; email?: string }) =>
      postJSON<{ user: AppUser }>("/api/app-users", body),
    update: (
      id: string,
      body: {
        name?: string
        email?: string
        disabled?: boolean
        quota_mb?: number | null
        quota_files?: number | null
      }
    ) => sendJSON<{ user: AppUser }>("PUT", appUserURL(id), body),
    remove: (id: string) => sendJSON<{ ok: boolean }>("DELETE", appUserURL(id)),
    setGrant: (id: string, bot: string, owner: boolean) =>
      sendJSON<{ grant: AppGrant }>("PUT", appUserURL(id, `/grants/${bot}`), {
        owner,
      }),
    revokeGrant: (id: string, bot: string) =>
      sendJSON<{ ok: boolean }>("DELETE", appUserURL(id, `/grants/${bot}`)),
    devices: (id: string) =>
      getJSON<{ devices: AppDevice[] }>(appUserURL(id, "/devices")),
    revokeDevice: (id: string, device: string) =>
      sendJSON<{ ok: boolean }>("DELETE", appUserURL(id, `/devices/${device}`)),
    pairings: (id: string) =>
      getJSON<{ pairings: AppPairing[] }>(appUserURL(id, "/pairings")),
    mintPairing: (id: string, baseURL: string) =>
      postJSON<AppPairingMint>(appUserURL(id, "/pairings"), {
        base_url: baseURL,
      }),
    cancelPairing: (id: string, pairing: string) =>
      sendJSON<{ ok: boolean }>(
        "DELETE",
        appUserURL(id, `/pairings/${pairing}`)
      ),
  },
  bots: {
    list: () => getJSON<{ bots: BotView[] }>("/api/bots"),
    // The list's order, as dragged. Bots it does not name go after.
    reorder: (names: string[]) =>
      sendJSON<{ ok: boolean }>("PUT", "/api/bots/order", { names }),
    get: (name: string) => getJSON<BotDetail>(botURL(name)),
    // Conversations: the list, a new one, and resuming an earlier one. An
    // omp bot switches at once; a claude bot restarts into it. 409 mid-turn.
    sessions: (name: string) =>
      getJSON<{ sessions: BotSession[] }>(`${botURL(name)}/sessions`),
    newSession: (name: string) =>
      postJSON<{ bot: BotView }>(`${botURL(name)}/sessions/new`, {}),
    resumeSession: (name: string, id: string) =>
      postJSON<{ bot: BotView }>(`${botURL(name)}/sessions/resume`, { id }),
    // The chat header's pickers. A running omp bot switches at once; a claude
    // or stopped bot saves it, and restart_needed says a restart applies it.
    setModel: (name: string, body: { model?: string; thinking?: string }) =>
      postJSON<{ bot: BotView; restart_needed: boolean }>(
        `${botURL(name)}/model`,
        body
      ),
    // An omp bot's chat: the same payload as api.chat, read from its session
    // file, with the questions it is waiting on in pending_ui.
    chat: (name: string, before?: number) =>
      getJSON<ChatPayload>(
        `${botURL(name)}/chat${before ? `?before=${before}` : ""}`
      ),
    // A prompt, or a steer while it works: no pane to type into, and no
    // composer to confirm against, so "confirmed" means omp accepted it.
    chatSend: (name: string, text: string) =>
      postJSON<ChatSendResult>(`${botURL(name)}/chat/send`, { text }),
    chatStop: (name: string) =>
      postJSON<ChatStopResult>(`${botURL(name)}/chat/stop`, {}),
    chatAnswer: (
      name: string,
      id: string,
      answer: { value: string } | { confirmed: boolean } | { cancelled: true }
    ) =>
      postJSON<ChatAnswerResult>(`${botURL(name)}/chat/answer`, {
        id,
        ...answer,
      }),
    // A 200 can still carry `error`: the row was created but its folder could
    // not be written (or it would not start), which Settings is where to fix.
    create: (
      body: Partial<BotFields> & {
        name: string
        host?: string
        start?: boolean
        // The bot's first AGENTS.md (omp) or CLAUDE.md (claude), in place
        // of the stub. A folder that already has one keeps it (`note`).
        instructions?: string
      }
    ) =>
      postJSON<{ bot: BotView; error?: string; note?: string }>(
        "/api/bots",
        body
      ).then((r) => {
        trackFeature("bot_created")
        return r
      }),
    update: (name: string, body: BotFields & { restart?: boolean }) =>
      sendJSON<{ bot: BotView }>("PUT", botURL(name), body),
    // Forgets the bot; its folder stays on the host.
    // `folder` also deletes its folder on its host (refused for one that holds
    // the home or lasso's own directory). A folder that could not be removed
    // after the bot was forgotten comes back as folder_error.
    delete: (name: string, folder = false) =>
      sendJSON<{
        ok: boolean
        dir: string
        folder_deleted?: boolean
        folder_error?: string
      }>("DELETE", `${botURL(name)}${folder ? "?folder=1" : ""}`),
    start: (name: string, fresh = false) =>
      postJSON<{ bot: BotView }>(botURL(name, "/start"), { fresh }),
    // The picture: the image file itself as the body (PNG, JPEG, WebP, GIF).
    avatarSet: async (name: string, file: Blob) => {
      const r = await hostFetch(botURL(name, "/avatar"), {
        method: "PUT",
        body: file,
      })
      if (!r.ok) throw await httpError(r)
      return (await r.json()) as { ok: boolean }
    },
    avatarClear: (name: string) =>
      sendJSON<{ ok: boolean }>("DELETE", botURL(name, "/avatar")),
    stop: (name: string) =>
      postJSON<{ bot: BotView }>(botURL(name, "/stop"), {}),
    restart: (name: string, fresh = false) =>
      postJSON<{ bot: BotView }>(botURL(name, "/restart"), { fresh }),
    env: (name: string) =>
      getJSON<{ vars: BotEnvVar[]; fnox_file: string }>(botURL(name, "/env")),
    envSet: (name: string, key: string, value: string, secret: boolean) =>
      sendJSON<{ ok: boolean; restart_needed?: boolean }>(
        "PUT",
        botURL(name, "/env"),
        {
          key,
          value,
          secret,
        }
      ),
    envUnset: (name: string, key: string) =>
      sendJSON<{ ok: boolean; restart_needed?: boolean }>(
        "DELETE",
        botURL(name, `/env?key=${encodeURIComponent(key)}`)
      ),
    oauth: (name: string) =>
      getJSON<{ servers: Record<string, BotOAuthStatus> }>(
        botURL(name, "/oauth")
      ),
    // Begins a sign-in; the authorization server sends the browser back to
    // lasso at `origin`, or — `localhost` — to an address the human pastes.
    oauthStart: (name: string, server: string) =>
      postJSON<{
        authorize_url: string
        state: string
        redirect_uri: string
        localhost: boolean
      }>(botURL(name, "/oauth"), { server, origin: window.location.origin }),
    oauthFinish: (url: string) =>
      postJSON<{ ok: boolean; bot: string; server: string }>(
        "/api/bots/oauth/finish",
        { url }
      ),
    oauthSignOut: (name: string, server: string) =>
      sendJSON<{ ok: boolean; restart_needed?: boolean }>(
        "DELETE",
        botURL(name, `/oauth?server=${encodeURIComponent(server)}`)
      ),
    skills: (name: string) =>
      getJSON<{ skills: BotSkill[] }>(botURL(name, "/skills")),
    // `from` is a skill directory on the bot's host (absolute or ~/…).
    skillAdd: (name: string, from: string) =>
      postJSON<{ skills: BotSkill[] }>(botURL(name, "/skills"), { from }),
    skillRemove: (name: string, skill: string) =>
      sendJSON<{ skills: BotSkill[] }>(
        "DELETE",
        botURL(name, `/skills?name=${encodeURIComponent(skill)}`)
      ),
    jobs: (name: string) =>
      getJSON<{ jobs: BotJob[]; channel: BotChannelState; now: string }>(
        botURL(name, "/jobs")
      ),
    jobCreate: (name: string, body: BotJobFields) =>
      postJSON<{ job: BotJob }>(botURL(name, "/jobs"), body),
    jobUpdate: (name: string, job: string, body: BotJobFields) =>
      sendJSON<{ job: BotJob }>(
        "PUT",
        botURL(name, `/jobs/${encodeURIComponent(job)}`),
        body
      ),
    jobDelete: (name: string, job: string) =>
      sendJSON<{ ok: boolean }>(
        "DELETE",
        botURL(name, `/jobs/${encodeURIComponent(job)}`)
      ),
    jobRun: (name: string, job: string) =>
      postJSON<BotJobRunResult>(
        botURL(name, `/jobs/${encodeURIComponent(job)}/run`),
        {}
      ),
    jobRotate: (name: string, job: string) =>
      postJSON<{ job: BotJob }>(
        botURL(name, `/jobs/${encodeURIComponent(job)}/rotate`),
        {}
      ),
    // Talk: the bot's OpenAI-compatible door for a chat app (bottalk.go).
    talk: (name: string) => getJSON<BotTalk>(botURL(name, "/talk")),
    talkEnable: (name: string) =>
      postJSON<BotTalk>(botURL(name, "/talk/enable"), {}),
    talkRotate: (name: string) =>
      postJSON<BotTalk>(botURL(name, "/talk/rotate"), {}),
    talkDisable: (name: string) =>
      postJSON<BotTalk>(botURL(name, "/talk/disable"), {}),
    talkSetActivity: (name: string, activity: BotTalkActivity) =>
      postJSON<BotTalk>(botURL(name, "/talk"), { activity }),
    // The bot's Lasso channel, and the webhook that lets anything post to it.
    channel: (name: string) => getJSON<BotChannel>(botURL(name, "/channel")),
    webhookEnable: (name: string) =>
      postJSON<BotChannel>(botURL(name, "/channel/webhook/enable"), {}),
    webhookRotate: (name: string) =>
      postJSON<BotChannel>(botURL(name, "/channel/webhook/rotate"), {}),
    webhookDisable: (name: string) =>
      postJSON<BotChannel>(botURL(name, "/channel/webhook/disable"), {}),
    jobEvents: (name: string, job: string) =>
      getJSON<{ events: BotJobEvent[] }>(
        botURL(name, `/jobs/${encodeURIComponent(job)}/events`)
      ),
    // Validates a schedule (or a one-time run) and lists its next fires
    // (ISO), or says why not.
    jobPreview: (
      name: string,
      cron: string,
      timezone: string,
      once_at?: string
    ) =>
      postJSON<{ next?: string[]; error?: string }>(
        botURL(name, "/jobs/preview"),
        { cron, timezone, once_at }
      ),
    // The host's own ~/.claude/skills, to pick from.
    skillLibrary: (host: string) =>
      getJSON<{ skills: BotSkill[] }>(
        `/api/bots/skill-library?host=${encodeURIComponent(host)}`
      ),
    // A deliberate down: for `minutes`, until an RFC 3339 time, or (neither)
    // until released. Takes effect at once, outside the settings save.
    hold: (
      name: string,
      body: { minutes?: number; until?: string; reason?: string } = {}
    ) => postJSON<{ ok: boolean; hold: BotHold }>(botURL(name, "/hold"), body),
    release: (name: string) =>
      sendJSON<{ ok: boolean; hold: BotHold }>("DELETE", botURL(name, "/hold")),
  },

  // Bot liveness alerts: server-level, like the bots themselves.
  alerts: {
    overview: (bot?: string) =>
      getJSON<AlertsOverview>(
        bot ? `/api/alerts?bot=${encodeURIComponent(bot)}` : "/api/alerts"
      ),
    kinds: () => getJSON<{ kinds: AlertKind[] }>("/api/alerts/kinds"),
    settings: () => getJSON<AlertSettings>("/api/alerts/settings"),
    // Patch: only the fields given change. Answers the merged whole.
    saveSettings: (patch: Partial<AlertSettings>) =>
      sendJSON<AlertSettings>("PUT", "/api/alerts/settings", patch),
    channels: () =>
      getJSON<{ channels: AlertChannel[] }>("/api/alerts/channels"),
    createChannel: (body: AlertChannelInput) =>
      postJSON<{ channel: AlertChannel }>("/api/alerts/channels", body),
    updateChannel: (id: number, body: AlertChannelInput) =>
      sendJSON<{ channel: AlertChannel }>(
        "PUT",
        `/api/alerts/channels/${id}`,
        body
      ),
    deleteChannel: (id: number) =>
      sendJSON<{ ok: boolean }>("DELETE", `/api/alerts/channels/${id}`),
    // A test through the saved channel (recorded as a delivery).
    testChannel: (id: number) =>
      postJSON<AlertTestResult>(`/api/alerts/channels/${id}/test`, {}),
    // A test of a form that is not saved; with `id` (editing), the saved
    // channel's secrets fill what the form left blank.
    testDraft: (body: AlertChannelInput, id?: number) =>
      postJSON<AlertTestResult>(
        `/api/alerts/channels/test${id ? `?id=${id}` : ""}`,
        body
      ),
  },

  // Persisted UI preferences (sidebar layout, Files tab, and usage footer).
  uiState: () => getJSON<UIState>("/api/ui-state"),
  // The notices lasso keeps for the Inbox (lasso's own and agents' messages),
  // oldest first; the same list on every device.
  notices: () => getJSON<{ notices: LiveNotification[] }>("/api/notices"),
  // Patch semantics: send only the changed fields; the server merges into the
  // stored state (so stale tabs can't clobber fields they didn't touch) and
  // returns the merged whole.
  saveUIState: (write: UIStateWrite) =>
    postJSON<UIStateResponse>("/api/ui-state", write),
  // Report that a human just acted in this tab, taking the right to resize this
  // host's shared terminal (uilock.go). See lib/term-claim.ts.
  claimTerminal: (clientId: string) =>
    postJSON<{ host: string; term_owner: string }>("/api/term-claim", {
      client_id: clientId,
    }),
  // Every browser currently attached to this lasso, as seen by their SSE
  // streams. `client` marks the caller's own row.
  clients: (clientId: string) =>
    getJSON<ClientsPayload>(
      `/api/clients?client=${encodeURIComponent(clientId)}`
    ),
  version: () => getJSON<VersionInfo>("/api/version"),
  // Subscription usage limits (Claude Code / Kimi Code / Codex / Z.ai),
  // rendered in the bottom UsageFooter.
  usage: () => getJSON<UsagePayload>("/api/usage"),

  // List a directory. `host` (omitted = the active backend) is the host the
  // path lives on — the sidebar browses the focused pane's host, which can
  // differ from the active one when the pane is an ssh window.
  files: (path: string, host?: string) =>
    getJSON<DirListing>(
      withHost(`/api/files?path=${encodeURIComponent(path)}`, host)
    ),

  // Every file under `root` on `host`, root-relative, for the file viewer's
  // quick open (⌘P). git's list inside a repository, a capped walk elsewhere.
  fileFind: (root: string, host?: string) =>
    getJSON<FileFindListing>(
      withHost(`/api/file-find?root=${encodeURIComponent(root)}`, host)
    ),

  // Optionally pass a host to read the file from that host (?host=); omitted =
  // the active backend. Used for previewing a file that lives on another host
  // (e.g. a screenshot pasted onto the host an agent will run on).
  fileURL: (path: string, host?: string) =>
    withHost(`/api/file?path=${encodeURIComponent(path)}`, host),

  // A URL that forces a browser download (Content-Disposition: attachment) and
  // skips the preview size cap. `host` targets the machine the path lives on.
  downloadURL: (path: string, host?: string) =>
    withHost(`/api/file?path=${encodeURIComponent(path)}&download=1`, host),
  // A folder as a streamed .zip (symlinks skipped, never followed).
  zipURL: (path: string, host?: string) =>
    withHost(`/api/file-zip?path=${encodeURIComponent(path)}`, host),

  // Upload one or more files into an existing directory on `host` (omitted =
  // the active backend). Filenames are kept (basename only) — the server drops
  // them into `dir`.
  uploadFiles: async (
    dir: string,
    files: File[],
    host?: string
  ): Promise<{ ok: boolean; files: string[] }> => {
    const form = new FormData()
    form.append("dir", dir)
    if (host) form.append("host", host)
    for (const f of files) form.append("files", f, f.name)
    const r = await hostFetch("/api/file-upload", {
      method: "POST",
      body: form,
    })
    if (!r.ok) throw await httpError(r)
    return r.json()
  },

  fileText: async (path: string, host?: string) => {
    const r = await hostFetch(api.fileURL(path, host))
    if (!r.ok) throw await httpError(r)
    return r.text()
  },

  // The file's text with the mtime it was read at (X-Lasso-Mtime, unix ms;
  // null from a lasso too old to send it). The mtime is what a save hands back
  // as base_mtime, so the server can refuse a write over a version this buffer
  // never saw. tooLarge means the text is the server's "too large to preview"
  // placeholder (X-Lasso-Too-Large), not the file: saving it would replace the
  // real file, so an editor must open it read-only.
  fileTextStamped: async (
    path: string,
    host?: string
  ): Promise<{ text: string; mtime: number | null; tooLarge: boolean }> => {
    const r = await hostFetch(api.fileURL(path, host))
    if (!r.ok) throw await httpError(r)
    const text = await r.text()
    return {
      text,
      mtime: mtimeHeader(r),
      tooLarge: r.headers.has("x-lasso-too-large"),
    }
  },

  // A cheap change signature (Last-Modified + size) fetched via HEAD — no body
  // download — so a binary preview can poll for on-disk changes and only reload
  // when the file actually changed. Returns null on any failure (the caller
  // treats that as "no change observed").
  fileSig: async (path: string, host?: string): Promise<string | null> => {
    try {
      const r = await hostFetch(api.fileURL(path, host), { method: "HEAD" })
      if (!r.ok) return null
      const lm = r.headers.get("last-modified") ?? ""
      const len = r.headers.get("content-length") ?? ""
      return `${lm}:${len}`
    } catch {
      return null
    }
  },

  // Overwrite an existing file on `host` (omitted = the active backend) with
  // new content (preserving its mode).
  //
  // With baseMtime (the mtime the buffer was read at, from fileTextStamped) the
  // server refuses the write when the file has changed since, which closes the
  // gap between the last look at the disk and the save: that is a
  // FileConflictError carrying the disk's mtime, and the file is untouched.
  // The answer's mtime is the file's new one, absent from an older lasso.
  writeFile: async (
    path: string,
    content: string,
    host?: string,
    baseMtime?: number | null
  ): Promise<{ ok: boolean; mtime?: number }> => {
    const body: Record<string, unknown> = { path, content, host }
    if (baseMtime != null) body.base_mtime = baseMtime
    const r = await hostFetch("/api/file-write", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    if (r.status === 409 && baseMtime != null) {
      const v = (await r.json().catch(() => null)) as {
        error?: string
        mtime?: number
      } | null
      throw new FileConflictError(
        v?.error || "changed on disk",
        typeof v?.mtime === "number" ? v.mtime : null
      )
    }
    if (!r.ok) throw await httpError(r)
    const res = (await r.json()) as { ok: boolean; mtime?: number }
    trackFeature("file_saved")
    return res
  },

  // Delete a file or directory on `host` (directories recursively).
  deleteFile: (path: string, host?: string) =>
    postJSON<{ ok: boolean }>("/api/file-delete", { path, host }),

  // Rename an entry in place on `host`; `name` is a bare basename kept in the
  // same dir.
  renameFile: (path: string, name: string, host?: string) =>
    postJSON<{ ok: boolean; path: string }>("/api/file-rename", {
      path,
      name,
      host,
    }),

  // Diff metadata: the complete changed-file list with per-file counts (no diff
  // text — that's fetched per file via diffFile). `host` (omitted = the active
  // backend) is the machine the repo lives on — the cwd the sidebar follows can
  // sit on another host than the active one.
  diff: (path: string, host?: string) => {
    const params = new URLSearchParams({
      path,
      mode: "auto",
      ignoreWhitespace: "true",
    })
    return getJSON<DiffPayload>(withHost(`/api/diff?${params}`, host))
  },

  // The unified diff for a single file, pinned to the same comparison the list
  // is showing (mode "branch" | "working", plus the base branch in branch mode).
  // `host` (omitted = the active backend) is the machine the repo lives on.
  diffFile: (
    path: string,
    file: string,
    mode: "branch" | "working",
    baseBranch?: string,
    host?: string
  ) => {
    const params = new URLSearchParams({
      path,
      file,
      mode,
      ignoreWhitespace: "true",
    })
    if (baseBranch) params.set("baseBranch", baseBranch)
    return getJSON<FileDiff>(withHost(`/api/diff-file?${params}`, host))
  },

  // pane_id is the selector to pass whenever it is known: herdr's pane.focus
  // focuses the pane's workspace, its tab AND the pane itself, which is the only
  // way to land on the right half of a SPLIT tab (workspace+tab focus lands on
  // whichever pane the tab had active) and the only one that marks the agent
  // seen, clearing a finished agent's Done badge. Passing workspace_id beside it
  // makes the server fall back to focusing the workspace when the pane is gone —
  // a pane closed between a listing and the click lands somewhere sensible
  // instead of failing. A pane_id ALONE is the strict form, which 502s on an
  // unknown pane, and is what lets the creator retry a pane herdr has not
  // materialized yet. With neither, /api/focus answers 400.
  //
  // `reveal` also brings this tab's herdr client back to Local when it is
  // showing a saved machine, so the pane is actually on screen; `reattach` in
  // the answer means that happened and the terminal must be respawned
  // (reattachHerdrTerminal) — a live herdr client cannot be switched.
  focus: (sel: {
    workspace_id?: string
    tab_id?: string
    pane_id?: string
    reveal?: boolean
  }) => postJSON<{ ok: boolean; reattach?: boolean }>("/api/focus", sel),
  // Both renames name their machine the way close does: omitted is the tab's
  // host, explicit is the pane's own.
  rename: (tab_id: string | undefined, label: string, host?: string) =>
    postJSON<unknown>(withHost("/api/rename", host), { tab_id, label }),

  // Rename a workspace (relabels every pane/agent grouped under it).
  workspaceRename: (
    workspace_id: string | undefined,
    label: string,
    host?: string
  ) =>
    postJSON<unknown>(withHost("/api/workspace-rename", host), {
      workspace_id,
      label,
    }),

  // Pane ids are unique per host only, so a close names its machine: omitted is
  // the tab's host (the single chat's case — the pane on screen is the tab's),
  // explicit is the pane's own (a grid card's, which may live elsewhere).
  // serveClose resolves ?host= through the same carrier the sidebar uses.
  close: (pane_ids: string[], host?: string) =>
    postJSON<{ closed?: string[]; errors?: Record<string, string> }>(
      withHost("/api/close", host),
      { pane_ids }
    ),

  // Write a file the browser is holding — a pasted screenshot, a picked photo
  // or document — to the target host (defaults to active) and return the path
  // on that host to insert into the prompt or the terminal. The name is sent so
  // the path stays recognizable; a body with none is stamped by content type.
  pasteFile: async (
    file: Blob,
    host?: string,
    name?: string
  ): Promise<{ path: string }> => {
    // name first, so withHost's own separator logic stays correct either way.
    const params = new URLSearchParams()
    if (name) params.set("name", name)
    // Over one part, the file goes in parts: Cloudflare refuses a request
    // body over 100 MB in front of lasso, so a screen recording sent whole
    // never arrives. The first part names the whole size.
    const chunked = file.size > PASTE_CHUNK_BYTES
    if (chunked) params.set("size", String(file.size))
    const qs = params.toString()
    const type = file.type || "application/octet-stream"
    const send = async (
      url: string,
      body: Blob
    ): Promise<{ path: string; upload?: string; received?: number }> => {
      const r = await hostFetch(withHost(url, host), {
        method: "POST",
        headers: { "Content-Type": type },
        body,
      })
      if (!r.ok) throw await httpError(r)
      return r.json()
    }
    let res = await send(
      qs ? `/api/paste-file?${qs}` : "/api/paste-file",
      chunked ? file.slice(0, PASTE_CHUNK_BYTES) : file
    )
    while (res.upload && res.received !== undefined) {
      const off = res.received
      res = await send(
        `/api/paste-file?upload=${encodeURIComponent(res.upload)}&offset=${off}`,
        file.slice(off, off + PASTE_CHUNK_BYTES)
      )
    }
    trackFeature("paste_upload")
    return { path: res.path }
  },

  // --- Agent creation ---

  // The creator's settings + agent log for a host (its own lasso.db; defaults to
  // the active host). Settings come from that host; last-used/agent log are this
  // lasso's local memory of what it did there.
  agentConfig: (host?: string) =>
    getJSON<AgentConfig>(withHost("/api/agent-config", host)),

  // Update the host-scoped creation defaults; omitted fields are unchanged.
  saveAgentConfig: (
    cfg: Partial<
      Pick<
        AgentConfig,
        | "repos_root"
        | "branch_prefix"
        | "default_agent"
        | "default_terminal_workspace"
        | "scratch_setup"
      >
    >,
    host?: string
  ) => postJSON<AgentConfig>(withHost("/api/agent-config", host), cfg),

  // Save a repo's per-repo creator settings (copy-files globs + setup script).
  // These live with the repo, not the agent, so they're edited in Settings.
  saveRepoConfig: (
    cfg: {
      path: string
      copy_files?: string
      setup?: string
    },
    host?: string
  ) => postJSON<RepoConfig>(withHost("/api/repo-config", host), cfg),

  // Git repos discovered under repos_root, each with its remembered state.
  repos: (host?: string) =>
    getJSON<{ root: string; repos: RepoEntry[] }>(withHost("/api/repos", host)),

  // Local + remote branches of a repo, plus its detected default branch.
  repoBranches: (path: string, host?: string) =>
    getJSON<RepoBranches>(
      withHost(`/api/repo-branches?path=${encodeURIComponent(path)}`, host)
    ),

  // Every chat model omp can run on the host. `refresh` bypasses the server's
  // per-host cache (the catalog read takes a second or more).
  ompModels: (host?: string, refresh?: boolean) =>
    getJSON<OmpModels>(
      withHost(`/api/omp-models${refresh ? "?refresh=1" : ""}`, host),
      30_000
    ),

  // Stage attachment files on the target host (defaults to active) before
  // creating the agent; returns the staging dir id + stored filenames to pass to
  // createAgent, which moves them into the work dir on that same host.
  uploadAgentFiles: async (
    files: File[],
    host?: string
  ): Promise<{ upload_dir: string; files: string[] }> => {
    // One file per request, each into the same staging dir, and a file over
    // one part in parts: Cloudflare refuses a request body over 100 MB in
    // front of lasso, so a screen recording sent whole never arrives.
    type Reply = {
      upload_dir?: string
      files?: string[]
      upload?: string
      received?: number
    }
    const send = async (url: string, f: File, body: Blob): Promise<Reply> => {
      const r = await hostFetch(withHost(url, host), {
        method: "POST",
        headers: { "Content-Type": f.type || "application/octet-stream" },
        body,
      })
      if (!r.ok) throw await httpError(r)
      return r.json()
    }
    let dir = ""
    const saved: string[] = []
    for (const f of files) {
      const params = new URLSearchParams({ name: f.name })
      if (dir) params.set("dir", dir)
      const chunked = f.size > PASTE_CHUNK_BYTES
      if (chunked) params.set("size", String(f.size))
      const res = await send(
        `/api/agent-upload?${params}`,
        f,
        chunked ? f.slice(0, PASTE_CHUNK_BYTES) : f
      )
      dir = res.upload_dir ?? dir
      saved.push(...(res.files ?? []))
      let part = res
      while (part.upload && part.received !== undefined) {
        const off = part.received
        part = await send(
          `/api/agent-upload?upload=${encodeURIComponent(part.upload)}&offset=${off}`,
          f,
          f.slice(off, off + PASTE_CHUNK_BYTES)
        )
      }
    }
    return { upload_dir: dir, files: saved }
  },

  // Create + launch an agent (git worktree or scratch workspace).
  createAgent: (payload: CreateAgentPayload) =>
    postJSON<AgentRecord>("/api/create-agent", payload).then((r) => {
      trackAgentCreated(payload.agent, payload.type)
      return r
    }),

  // Live Herdr workspaces on one host, for terminal creation and defaults.
  workspaces: (host?: string) =>
    getJSON<{ workspaces: Workspace[] }>(withHost("/api/workspaces", host)),

  // Create a bare terminal in an existing workspace or as the root of a new
  // workspace. A blank command leaves the shell prompt untouched.
  createTerminal: (payload: CreateTerminalPayload) =>
    postJSON<CreateTerminalResult>("/api/create-terminal", payload),
}
