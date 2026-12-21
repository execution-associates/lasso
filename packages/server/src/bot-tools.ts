import { botCaller, botGeneration, gatewayContext } from "./gateway/http.ts"
// Lasso's tools for a bot: the MCP server a bot's session reaches at
// `/bot-mcp`, on this machine's listeners and the bots listener (which a bot
// on another machine reaches through its ssh forward). A bot proves itself
// with a token lasso gave it when it was connected, kept in its `.mcp.json`
// like its chat token; lasso stores only the token's hash. What a bot may do
// is `botAccess`, one entry per action: a bot works with agents, reads itself
// and reaches the browsers it is granted, and never touches settings, other
// bots or their secrets. An action missing from the table is refused, and a
// test fails on it, so a new action is never a bot's by accident.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import type { Db } from "@lasso/chat-server/pg"
import { actionTools, inputSchema, type LassoAction, runAction } from "./actions.ts"
import { admits, type BrowserStore, type BrowserTokens } from "./browsers.ts"
import { cdpAddress } from "./cdp.ts"
import { serveMcp, type Tool } from "./mcp.ts"

/**
 * - `open`: as the admin's tool, the same arguments.
 * - `self`: about the bot itself; its `name` is the bot's, never an argument.
 * - `browsers`: the bot's own version, over the browsers granted to it.
 * - `admin`: not a bot's.
 */
export type BotAccess = "open" | "self" | "browsers" | "admin"

export const botAccess: Readonly<Record<string, BotAccess>> = {
  // The Plan actions check the principal for leadership and brief access.
  plan: "open",
  needs_me: "open",
  slipping: "open",
  my_brief: "open",
  get_bot_day: "open",
  list_rhythms: "open",
  add_rhythm: "open",
  update_rhythm: "open",
  log_hit: "open",
  add_task: "open",
  update_task: "open",
  update_tasks: "open",
  post_update: "open",
  list_updates: "open",
  review: "open",
  import_reminders: "admin",
  mark_reviewed: "admin",
  get_task: "open",
  list_tasks: "open",
  add_area: "open",
  update_area: "open",
  add_project: "open",
  update_project: "open",
  add_milestone: "open",
  update_milestone: "open",
  list_docs: "admin",
  create_doc: "admin",
  read_doc: "admin",
  update_doc: "admin",
  delete_doc: "admin",
  archive_doc: "admin",
  unarchive_doc: "admin",
  list_doc_history: "admin",
  restore_doc: "admin",
  set_mcp_event_policy: "admin",
  list_mcp_events: "open",
  subscribe_mcp_event: "open",
  list_mcp_event_subscriptions: "open",
  unsubscribe_mcp_event: "open",
  read_mcp_event: "open",
  list_gateway_skills: "admin",
  set_gateway_skill_roots: "admin",
  get_gateway_server: "admin",
  get_gateway_settings: "admin",
  check_gateway_client_metadata: "admin",
  set_gateway_settings: "admin",
  list_gateway_servers: "admin",
  set_gateway_server: "admin",
  remove_gateway_server: "admin",
  connect_gateway_server: "admin",
  disconnect_gateway_server: "admin",
  refresh_gateway_server: "admin",
  list_gateway_tools: "admin",
  call_gateway_tool: "admin",
  read_gateway_resource: "admin",
  get_gateway_prompt: "admin",
  set_gateway_principal: "admin",
  get_gateway_access: "admin",
  list_gateway_grants: "admin",
  set_gateway_grant: "admin",
  remove_gateway_grant: "admin",
  // Agents: what a bot does for its person.
  list_agents: "open",
  create_agent: "open",
  send_agent: "open",
  read_agent: "open",
  wait_agent: "open",
  delete_agent: "open",
  list_projects: "open",
  list_branches: "open",
  branch_status: "open",
  list_harnesses: "open",
  list_omp_models: "open",
  get_agent: "open",
  list_hosts: "open",
  list_repos: "open",
  // Answering a message lasso typed into it: the token is the authority.
  reply_message: "open",
  // The voice workflow's: every message's replies, the person's devices, settings, bots' chats.
  whoami: "admin",
  get_replies: "admin",
  notify: "admin",
  // Stephan's Duet coordinator: finding it, and writing to it as the bot.
  get_duet_session: "open",
  send_to_duet: "open",
  get_settings: "admin",
  update_settings: "admin",
  send_bot: "admin",
  read_bot_chat: "admin",
  answer_bot: "admin",
  // Itself, read only: changing a bot is the admin's.
  get_bot: "self",
  list_bot_env: "self",
  list_bot_skills: "self",
  list_bot_mcp_servers: "self",
  list_bot_connections: "self",
  check_bot_channels: "self",
  // Browsers granted to it.
  list_browsers: "browsers",
  browser_address: "browsers",
  // The rest is the admin's.
  create_alert_channel: "admin",
  delete_alert_channel: "admin",
  dismiss_bot_alert: "admin",
  get_alert_settings: "admin",
  hold_bot: "admin",
  list_alert_channels: "admin",
  list_bot_alerts: "admin",
  release_bot: "admin",
  set_bot_alerts: "admin",
  test_alert_channel: "admin",
  test_alert_draft: "admin",
  update_alert_channel: "admin",
  update_alert_settings: "admin",
  get_claude_updates: "admin",
  // The person's calendar and lasso's own settings: not a bot's.
  get_calendar: "admin",
  set_calendar: "admin",
  get_next_meeting: "admin",
  get_server_settings: "admin",
  set_server_settings: "admin",
  set_access_settings: "admin",
  // Secrets: a bot reads them as an agent does; only changing them is the person's.
  list_secrets: "open",
  search_secrets: "open",
  read_secret: "open",
  unmask_secret: "open",
  export_plan_docs: "admin",
  // Jobs: the person's and agents' for now; a bot keeps its chat jobs.
  list_jobs: "admin",
  get_job: "admin",
  create_job: "admin",
  update_job: "admin",
  delete_job: "admin",
  run_job: "admin",
  list_runs: "admin",
  get_run: "admin",
  read_run_log: "admin",
  cancel_run: "admin",
  retry_run: "admin",
  send_run_event: "admin",
  add_trigger: "admin",
  update_trigger: "admin",
  remove_trigger: "admin",
  rotate_webhook: "admin",
  list_job_alerts: "admin",
  add_job_alert: "admin",
  remove_job_alert: "admin",
  set_secret: "admin",
  remove_secret: "admin",
  import_secrets: "admin",
  update_claude_updates: "admin",
  add_machine: "admin",
  add_push_device: "admin",
  add_push_iphone: "admin",
  answer_permission: "admin",
  press_dialog_key: "admin",
  answer_question: "admin",
  answer_questions: "admin",
  connect_bot: "admin",
  create_bot: "admin",
  create_browser: "admin",
  delete_bot: "admin",
  delete_browser: "admin",
  delete_profile: "admin",
  fix_bot_access: "admin",
  fix_bot_people: "admin",
  forget_archived: "admin",
  get_access: "admin",
  get_agent_defaults: "admin",
  get_appearance: "admin",
  get_theme_schema: "admin",
  list_themes: "admin",
  get_theme_brief: "admin",
  get_theme: "admin",
  get_changes: "admin",
  get_fleet: "admin",
  get_models: "admin",
  get_naming: "admin",
  get_project_roots: "admin",
  get_push: "admin",
  get_ui_state: "admin",
  get_usage: "admin",
  get_claude_api: "admin",
  set_claude_api: "admin",
  get_credits: "admin",
  interrupt_terminal: "admin",
  invite_bot_person: "admin",
  list_bot_people: "admin",
  list_bots: "admin",
  list_machines: "admin",
  list_naming_models: "admin",
  list_archived: "admin",
  list_profiles: "admin",
  list_providers: "admin",
  set_model_available: "admin",
  refresh_provider_models: "admin",
  probe_provider_models: "admin",
  get_fallbacks: "admin",
  set_fallbacks: "admin",
  list_subagents: "admin",
  set_subagent_provider: "admin",
  set_subagent: "admin",
  delete_subagent: "admin",
  list_seen: "admin",
  mark_seen: "admin",
  list_pins: "admin",
  pin_agent: "admin",
  pin_bot: "admin",
  reorder_pins: "admin",
  archive_agent: "admin",
  resume_agent: "admin",
  read_archived_transcript: "admin",
  read_transcript: "admin",
  get_remote_control: "admin",
  list_remote_controls: "admin",
  put_mod_pane: "admin",
  list_mod_panes: "admin",
  read_sdk_stream: "admin",
  reconnect_access: "admin",
  remove_bot_env: "admin",
  remove_bot_mcp_server: "admin",
  remove_bot_person: "admin",
  remove_machine: "admin",
  set_project_roots: "admin",
  remove_push_device: "admin",
  rename_agent: "admin",
  move_agent: "admin",
  rename_archived: "admin",
  name_agent: "admin",
  name_archived: "admin",
  restart_bot: "admin",
  resume_archived: "admin",
  reveal_bot_env: "admin",
  send_terminal: "admin",
  queue_message: "admin",
  unqueue_message: "admin",
  set_agent_defaults: "admin",
  set_bot_env: "admin",
  set_bot_mcp_server: "admin",
  set_profile: "admin",
  set_push_kinds: "admin",
  start_bot: "admin",
  start_browser: "admin",
  start_terminal: "admin",
  list_terminals: "admin",
  read_terminal: "admin",
  send_terminal_keys: "admin",
  close_terminal: "admin",
  stop_bot: "admin",
  stop_browser: "admin",
  test_naming: "admin",
  test_push_device: "admin",
  trust_folder: "admin",
  update_access: "admin",
  update_appearance: "admin",
  report_scheme: "admin",
  save_theme: "admin",
  delete_theme: "admin",
  update_ui_state: "admin",
  list_files: "admin",
  find_path: "admin",
  read_file: "admin",
  write_file: "admin",
  open_file: "admin",
  update_bot: "admin",
  update_browser: "admin",
  update_models: "admin",
  update_naming: "admin",
  update_providers: "admin",
}

// ---- tokens -------------------------------------------------------------------------

const key = "bot_tool_tokens"
const hash = (token: string): string => createHash("sha256").update(token).digest("hex")

/** Each bot's token for its tools, kept as a hash in the database. */
export class BotToolTokens {
  constructor(private readonly db: Db) {}

  private async all(): Promise<Record<string, string>> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
    try {
      const value: unknown = row ? JSON.parse(row.value) : {}
      return value && typeof value === "object" ? (value as Record<string, string>) : {}
    } catch {
      return {}
    }
  }

  private async put(all: Record<string, string>): Promise<void> {
    await this.db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify(all),
    )
  }

  /** The bot's token: `held` while it is still the bot's, else a new one. */
  keep(bot: string, held?: string): Promise<string> {
    // Read, change, write together: two bots connected at once keep both tokens.
    return this.db.tx(async () => {
      const all = await this.all()
      if (held !== undefined && all[bot] === hash(held)) return held
      const token = `lbt_${randomBytes(32).toString("base64url")}`
      await this.put({ ...all, [bot]: hash(token) })
      return token
    })
  }

  async generation(bot: string): Promise<string | undefined> {
    const verifier = (await this.all())[bot]
    return typeof verifier === "string" ? botGeneration(verifier) : undefined
  }

  /** The bot a token is, or undefined. */
  async botOf(token: string): Promise<string | undefined> {
    const given = Buffer.from(hash(token))
    for (const [bot, stored] of Object.entries(await this.all())) {
      const expected = Buffer.from(stored)
      if (expected.length === given.length && timingSafeEqual(expected, given)) return bot
    }
    return undefined
  }

  forget(bot: string): Promise<void> {
    return this.db.tx(async () => {
      const { [bot]: _gone, ...rest } = await this.all()
      await this.put(rest)
    })
  }
}

// ---- tools --------------------------------------------------------------------------

export interface BotBrowsers {
  readonly store: BrowserStore
  readonly tokens: BrowserTokens
  /** Where this bot reaches lasso: this machine's listener, or the bots listener. */
  readonly baseFor: (bot: string) => Promise<string | undefined>
}

const textOf = (out: unknown): string => JSON.stringify(out ?? { ok: true }, null, 2)

/** An action's input schema without `name`, which is the bot's own. */
const withoutName = (schema: Record<string, unknown>): Record<string, unknown> => {
  const properties = { ...(schema.properties as Record<string, unknown> | undefined) }
  delete properties.name
  const required = Array.isArray(schema.required)
    ? schema.required.filter((one) => one !== "name")
    : undefined
  return { ...schema, properties, ...(required ? { required } : {}) }
}

/** The tools one bot gets: `botAccess` over lasso's actions. */
export function botTools(
  actions: ReadonlyArray<LassoAction>,
  bot: string,
  browsers?: BotBrowsers,
): ReadonlyArray<Tool> {
  const tools: Array<Tool> = []
  for (const one of actions) {
    const access = botAccess[one.name] ?? "admin"
    if (access === "open") tools.push(...actionTools([one]))
    if (access === "self") {
      tools.push({
        name: one.name,
        description: `${one.description} Always about you, the bot ${bot}.`,
        inputSchema: withoutName(inputSchema(one.input)),
        run: async (args) => textOf(await runAction(one, { ...args, name: bot })),
      })
    }
  }
  if (browsers) {
    const holder = `bot-${bot}` as const
    const granted = async () => (await browsers.store.list()).filter((spec) => admits(spec, holder))
    tools.push(
      {
        name: "list_browsers",
        description:
          "The browsers you may use: each one's id and name. browser_address gives the address a CDP client (chrome-devtools-mcp --browserUrl, a script, Playwright's connectOverCDP) connects to.",
        inputSchema: inputSchema(undefined),
        run: async () =>
          textOf({ browsers: (await granted()).map((spec) => ({ id: spec.id, name: spec.name })) }),
      },
      {
        name: "browser_address",
        description:
          "Your address for one of your browsers. It is a credential: keep it out of logs and messages. Open your own page and close it when you are done.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        run: async (args) => {
          const id = String(args.id ?? "")
          const spec = (await granted()).find((one) => one.id === id)
          if (!spec) throw new Error(`no browser ${id} of yours`)
          const base = await browsers.baseFor(bot)
          if (!base) throw new Error("lasso has no address this bot reaches it at")
          return textOf({ url: cdpAddress(base, id, browsers.tokens.token(id, holder)) })
        },
      },
    )
  }
  return tools
}

/**
 * `/bot-mcp`: the token says which bot is asking; a missing or unknown one
 * (or a bot that no longer exists) is 401, never a hint of which.
 */
export async function serveBotTools(
  request: Request,
  tokens: BotToolTokens,
  exists: (bot: string) => boolean,
  toolsFor: (bot: string) => ReadonlyArray<Tool>,
): Promise<Response> {
  const header = request.headers.get("authorization") ?? ""
  const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1]
  const bot = token ? await tokens.botOf(token) : undefined
  if (!token || !bot || !exists(bot)) {
    return new Response("unauthorized", {
      status: 401,
      headers: { "www-authenticate": "Bearer" },
    })
  }
  return gatewayContext.run(botCaller(bot, token), () => serveMcp(request, toolsFor(bot)))
}
