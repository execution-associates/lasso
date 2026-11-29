// lasso: agents on models served by lasso's model gateway, and lasso's channel
// tools kept in front.
//
// ~/.config/lasso/models.json names the agents (subagent types on a model of your
// choice); the lasso server reads and writes the same file. A model profile is not
// the mod's: it is a set of environment variables lasso gives a session it starts.
//
// The mod is installed for every session (the Execution Associates marketplace),
// so it does nothing unless a lasso is there: a session lasso started
// (LASSO_SESSION or LASSO_GATEWAY_URL in its environment), or one on lasso's own
// host, where lasso answers on its loopback. Asked once, at session start.
//
// Every model request the engine sends passes `http.fetch`. One whose model is a
// `<provider>/<model>` id goes to lasso's model gateway instead of Anthropic,
// unchanged in body and without the Claude login; every other goes on as it came.
import { paneKey, paneQueue, QUIET, queuePane, takePane, type PaneMirror } from "./panes"
import { atom, read, update } from "claude-code"
import type { EngineInterface, Register } from "claude-code"
import type { Edit, FileView, GatewayView, PaneState } from "../types"
import {
  type Config,
  DEFAULT_FILE,
  DEFAULT_GATEWAY,
  EMPTY_CONFIG,
  defaultDescription,
  parseConfig,
  serialize,
  validModel,
  validName,
  withAgent,
  withoutAgent,
} from "./config"
import {
  type GatewayFallbacks,
  type RouteContext,
  agentSpec,
  compactWindow,
  errorValue,
  isGatewayModel,
  messagesPath,
  parseModelList,
  routeFetch,
  topModel,
} from "./route"
import { checkReply, freshReplyCheck, noteApplies, withNote } from "./skillsnote"
import {
  ASK_TOOLS,
  answerText,
  askId,
  dialogAsks,
  dialogResult,
  type DialogQuestion,
  permissionQuestion,
  withAsksNote,
} from "./asks"

const PANE = "lasso"
const COMMAND = "lasso"
const TITLE = "Lasso models"
const NO_FILE: FileView = {
  path: "",
  error: null,
  agents: [],
}
const NO_GATEWAY: GatewayView = {
  url: DEFAULT_GATEWAY,
  source: "default",
  answers: null,
  models: [],
  error: null,
}
const INITIAL: PaneState = {
  file: NO_FILE,
  gateway: NO_GATEWAY,
  error: null,
  notice: null,
  edit: null,
}
const pane = atom({ plugin: "lasso", key: "pane" } as const, INITIAL)

// ---- what the module holds between hooks (a reload starts these over; the file
// and $.state bring them back at session.start)

let config: Config = EMPTY_CONFIG
let configPath = ""
let configStamp = ""
let configError: string | null = null
const warned = new Set<string>()

/** The gateway in use: lasso's own server, at LASSO_GATEWAY_URL when lasso gives one. */
let gateway: GatewayView = NO_GATEWAY
let envGateway: string | null = null
let gatewayKey: string | null = null
let gatewayCheckedAt = 0
/** Each gateway model's context window, where its `/v1/models` entry gives one. */
let windows = new Map<string, number>()
/** The compaction window the mod put in the environment for a session on a gateway model; null when it set none. */
let ownWindow: string | null = null
/** The model the main loop's turn is on now, for the skills note; "" from its turn.start to its first request. */
let mainModel = ""
// The first-reply check, per conversation: a new session or /clear starts it over.
let replyCheck = freshReplyCheck()
/** Whether a lasso is there for this session; every hook but the channel tools' waits on it. */
let active = false

/**
 * A lasso is there: lasso started the session (it sets LASSO_SESSION, and
 * LASSO_GATEWAY_URL when it names its gateway), or lasso answers on this
 * machine's loopback. One request at most, at session start.
 */
async function lassoThere($: EngineInterface): Promise<boolean> {
  const session = ((await $.env.get("LASSO_SESSION").catch(() => "")) || "").trim()
  const gatewayUrl = ((await $.env.get("LASSO_GATEWAY_URL").catch(() => "")) || "").trim()
  if (session === "1" || gatewayUrl !== "") return true
  try {
    const key = ((await $.env.get("LASSO_GATEWAY_KEY").catch(() => "")) || "").trim()
    const r = await $.http.fetch(`${DEFAULT_GATEWAY}/v1/models`, {
      method: "GET",
      headers: key ? { authorization: `Bearer ${key}` } : {},
    })
    return r.status === 200 && parseModelList(r.text) !== null
  } catch {
    return false
  }
}

const message = (e: unknown) => (e as Error)?.message ?? String(e)
let fallbacksRead: { at: number; value: GatewayFallbacks | null } | undefined

/** Lasso's fallbacks, read from the gateway at most once a minute. */
const readFallbacks = ($: EngineInterface) => async (): Promise<GatewayFallbacks | null> => {
  if (fallbacksRead && Date.now() - fallbacksRead.at < 60_000) return fallbacksRead.value
  let value: GatewayFallbacks | null = null
  try {
    const r = await $.http.fetch(`${gateway.url}/v1/fallbacks`, {
      method: "GET",
      headers: gatewayKey ? { authorization: `Bearer ${gatewayKey}` } : {},
    })
    const parsed = r.status === 200 ? JSON.parse(r.text) : null
    if (parsed && typeof parsed.chains === "object" && typeof parsed.models === "object")
      value = parsed
  } catch {
    // No gateway, no fallbacks: Anthropic's answer stands.
  }
  fallbacksRead = { at: Date.now(), value }
  return value
}

const routeContext = (fallbacks?: () => Promise<GatewayFallbacks | null>): RouteContext =>
  fallbacks
    ? { base: gateway.url, key: gatewayKey, fallbacks }
    : { base: gateway.url, key: gatewayKey }

function setPane($: EngineInterface, fn: (s: PaneState) => PaneState): Promise<void> {
  return update($, pane, fn).then(
    () => {},
    () => {},
  )
}

/** One line to the log, once per session however often its cause recurs. */
function warnOnce($: EngineInterface, text: string) {
  if (warned.has(text)) return
  warned.add(text)
  $.ui.log(text)
}

function fileView(): FileView {
  return {
    path: configPath,
    error: configError,
    agents: config.agents.map((a) => ({
      name: a.name,
      model: a.model,
      description: a.description,
    })),
  }
}

// ---- the gateway

/** Settles which gateway is in use; a change of URL forgets what the last one answered. */
function useGateway() {
  const [url, source] = envGateway
    ? [envGateway, "LASSO_GATEWAY_URL"]
    : [DEFAULT_GATEWAY, "default"]
  if (url === gateway.url && source === gateway.source) return
  gateway = { url, source, answers: null, models: [], error: null }
  gatewayCheckedAt = 0
  windows = new Map()
}

/**
 * Asks the gateway for the models it serves (`GET <gateway>/v1/models`): whether
 * it answers, and the ids the pane offers as suggestions. Nothing routes by this
 * list: every `<provider>/<model>` request goes to the gateway whatever it says.
 */
async function checkGateway($: EngineInterface, force = false) {
  const now = Date.now()
  if (!force && now - gatewayCheckedAt < 60_000) return
  gatewayCheckedAt = now
  const url = gateway.url
  let next: Pick<GatewayView, "answers" | "models" | "error">
  let found: { id: string; contextWindow: number | null }[] | null = null
  try {
    const r = await $.http.fetch(`${url}/v1/models`, {
      method: "GET",
      headers: gatewayKey ? { authorization: `Bearer ${gatewayKey}` } : {},
    })
    const models = r.status === 200 ? parseModelList(r.text) : null
    if (models) found = models
    next = models
      ? { answers: true, models: models.map((m) => m.id), error: null }
      : {
          answers: false,
          models: [],
          error:
            r.status === 200
              ? "its /v1/models answer is not a model list"
              : `HTTP ${r.status} for /v1/models`,
        }
  } catch (e) {
    next = { answers: false, models: [], error: message(e) }
  }
  if (url !== gateway.url) return
  gateway = { ...gateway, ...next }
  await setPane($, (s) => ({ ...s, gateway }))
  // A gateway that did not answer leaves the windows it gave before in force.
  if (!found) return
  const before = JSON.stringify([...windows])
  windows = new Map(
    found.filter((m) => m.contextWindow !== null).map((m) => [m.id, m.contextWindow!]),
  )
  if (JSON.stringify([...windows]) !== before) await registerAgents($)
  await applySessionWindow($)
}

/**
 * A session whose own model is a gateway model compacts at that model's window:
 * CLAUDE_CODE_AUTO_COMPACT_WINDOW, set for this process while the session's model
 * has a known window smaller than Claude Code's, and unset again when it has not.
 * A value the mod did not put there is the person's and is left alone.
 */
async function applySessionWindow($: EngineInterface) {
  try {
    const model = await $.session.model()
    const win = isGatewayModel(model) ? compactWindow(windows.get(model)) : null
    const want = win === null ? undefined : String(win)
    const now = await $.env.get("CLAUDE_CODE_AUTO_COMPACT_WINDOW")
    if (now === want) {
      ownWindow = want ?? null
      return
    }
    if (now !== undefined && now !== ownWindow) return
    const r = await $.env.set("CLAUDE_CODE_AUTO_COMPACT_WINDOW", want)
    if (r?.deny) {
      warnOnce($, `the compaction window for ${model} was not set: ${r.deny}`)
      return
    }
    ownWindow = want ?? null
  } catch {}
}

// ---- models.json

async function resolveConfigPath($: EngineInterface): Promise<string> {
  const explicit = await $.env.get("LASSO_MODELS_CONFIG")
  if (explicit) return explicit
  const xdg = await $.env.get("XDG_CONFIG_HOME")
  const home = await $.env.get("HOME")
  return `${xdg || `${home}/.config`}/lasso/models.json`
}

async function registerAgents($: EngineInterface) {
  for (const a of config.agents) {
    try {
      await $.agent.register(
        agentSpec(a, windows.get(a.model)) as Parameters<EngineInterface["agent"]["register"]>[0],
      )
    } catch (e) {
      $.ui.log(`agent ${a.name} not registered: ${message(e)}`)
    }
  }
}

/**
 * Reads models.json when it changed since the last read (one stat otherwise), and
 * creates it, mode 600, when it is missing. A file that does not parse leaves the
 * last good one in force. Resolves true when a new config took effect.
 */
async function loadConfig($: EngineInterface, force = false): Promise<boolean> {
  if (!configPath) configPath = await resolveConfigPath($)
  const fail = async (error: string) => {
    if (error !== configError)
      $.ui.log(`${error}${config === EMPTY_CONFIG ? "" : " (keeping the previous config)"}`)
    configError = error
    await setPane($, (s) => ({ ...s, file: fileView() }))
    return false
  }
  let stat: { mtimeMs: number; size: number } | null = null
  try {
    stat = await $.fs.stat(configPath)
  } catch {}
  if (!stat) {
    try {
      await $.fs.write(configPath, serialize(DEFAULT_FILE))
      await $.process.run(["chmod", "600", configPath]).catch(() => {})
      stat = await $.fs.stat(configPath)
    } catch (e) {
      return fail(`cannot create ${configPath}: ${message(e)}`)
    }
  }
  const stamp = `${stat.mtimeMs}:${stat.size}`
  if (!force && stamp === configStamp) return false
  configStamp = stamp
  let text: string
  try {
    text = await $.fs.read(configPath)
  } catch (e) {
    return fail(`cannot read ${configPath}: ${message(e)}`)
  }
  const p = parseConfig(text)
  if (!p.ok) return fail(`${configPath}: ${p.error}`)
  configError = null
  config = p.config
  for (const w of p.warnings) warnOnce($, `${configPath}: ${w}`)
  useGateway()
  await registerAgents($)
  await setPane($, (s) => ({ ...s, file: fileView(), gateway }))
  // The gateway's model list is read again with the file: its windows, and its ids for the pane.
  void checkGateway($, true).catch(() => {})
  return true
}

/** One edit of models.json: the file read afresh, changed, written, and loaded. */
async function editConfig(
  $: EngineInterface,
  what: string,
  change: (raw: Record<string, unknown>) => Record<string, unknown>,
): Promise<string | null> {
  try {
    const p = parseConfig(await $.fs.read(configPath))
    if (!p.ok) throw new Error(p.error)
    await $.fs.write(configPath, serialize(change(p.raw)))
    await loadConfig($, true)
    await setPane($, (s) => ({ ...s, edit: null, error: null, notice: what }))
    return null
  } catch (e) {
    const error = `${configPath} not changed: ${message(e)}`
    await setPane($, (s) => ({ ...s, error }))
    return error
  }
}

async function saveAgent($: EngineInterface, d: Extract<Edit, { kind: "agent" }>) {
  const name = d.name.trim()
  const model = d.model.trim()
  if (!validName(name))
    return setPane($, (s) => ({
      ...s,
      error: "An agent's name is lowercase letters, digits and hyphens.",
    }))
  if (!validModel(model)) return setPane($, (s) => ({ ...s, error: "Give the agent a model id." }))
  if (d.original !== name && config.agents.some((a) => a.name === name))
    return setPane($, (s) => ({ ...s, error: `There is already an agent named ${name}.` }))
  await editConfig($, `Agent ${name} saved`, (raw) =>
    withAgent(raw, { name, model, description: d.description.trim() }, d.original ?? undefined),
  )
}

// ---- describing where things stand, for the command's text and the pane

function gatewayText(): string {
  const where = `${gateway.url} (${gateway.source === "default" ? "the default, lasso's own server" : gateway.source})`
  if (gateway.answers === null) return `Model gateway: ${where}, not asked yet.`
  return gateway.answers
    ? `Model gateway: ${where} answers, ${gateway.models.length} model${gateway.models.length === 1 ? "" : "s"}.`
    : `Model gateway: ${where} does not answer (${gateway.error ?? "no answer"}).`
}

function statusText(model: string): string {
  const lines = [
    config.agents.length
      ? `Agents: ${config.agents.map((x) => `lasso:${x.name} (${x.model})`).join(", ")}.`
      : "No agents.",
    gatewayText(),
    model
      ? `Skills note: ${isGatewayModel(model) ? "in this session's system prompt (its model is served by the gateway)" : "not in this session's system prompt (its model is Anthropic's)"}.`
      : "",
    `Configured in ${configPath}.`,
  ]
  if (configError) lines.push(`Problem: ${configError}`)
  return lines.filter(Boolean).join("\n")
}

// ---- the hooks

async function onSessionStart($: EngineInterface, e: any, next: any) {
  replyCheck = freshReplyCheck()
  active = await lassoThere($).catch(() => false)
  // No lasso: no models.json, no command, no routing, nothing sent anywhere.
  if (!active) return next(e)
  try {
    const url = ((await $.env.get("LASSO_GATEWAY_URL")) || "").trim()
    envGateway = /^https?:\/\/[^/\s]+/.test(url) ? url.replace(/\/+$/, "") : null
    gatewayKey = ((await $.env.get("LASSO_GATEWAY_KEY")) || "").trim() || null
    configPath = ""
    configStamp = ""
    await loadConfig($, true)
    useGateway()
    await setPane($, (s) => ({ ...s, file: fileView(), gateway, error: null }))
  } catch (err) {
    $.ui.log(message(err))
  }

  await $.command
    .register({
      name: COMMAND,
      description: "Agents on other models, and the model gateway (status)",
    })
    .catch(() => {})
  await $.tool.register(OPEN_FILE).catch(() => {})
  asksOn = true
  return next(e)
}

// ---- asks (asks.ts): the agent's own, and Claude Code's dialogs mirrored into lasso's Inbox

/** Whether the ask tools are this session's (lasso answered at its start): the note names them. */
let asksOn = false
/** Whether this session may have an ask a hook filed still open. */
let hookedOpen = false

async function lassoUrl($: EngineInterface): Promise<string> {
  const own = ((await $.env.get("LASSO_URL").catch(() => "")) || "").trim().replace(/\/+$/, "")
  return /^https?:\/\/[^/\s]+$/.test(own)
    ? own
    : (lassoBase() ?? DEFAULT_GATEWAY.replace(/\/llm\/?$/, ""))
}

/** Who asks: this session's terminal and session id, and outside herdr-core a title. */
async function askHeaders($: EngineInterface): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "content-type": "application/json" }
  const terminal = await ownTerminal($)
  if (terminal) headers["x-lasso-terminal"] = terminal
  const session = await $.session.id().catch(() => "")
  if (session) headers["x-lasso-session"] = session
  if (!terminal) {
    const cwd = await $.session.cwd().catch(() => "")
    const folder = cwd.split("/").filter(Boolean).pop() ?? ""
    headers["x-lasso-title"] = folder ? `Claude Code in ${folder}` : "A Claude Code session"
  }
  return headers
}

async function askCall(
  $: EngineInterface,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; text: string; json: any }> {
  // LASSO_ASKS_QUIET=1: every ask this session files goes without a push (tests, a session the person watches).
  const quiet = ((await $.env.get("LASSO_ASKS_QUIET").catch(() => "")) || "").trim() === "1"
  const sent =
    quiet &&
    method === "POST" &&
    path === "/api/agent-asks/mine" &&
    body &&
    typeof body === "object"
      ? { ...(body as Record<string, unknown>), quiet: true }
      : body
  const r = await $.http.fetch(`${await lassoUrl($)}${path}`, {
    method,
    headers: await askHeaders($),
    ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
  })
  let json: any = null
  try {
    json = JSON.parse(r.text)
  } catch {}
  return { status: r.status, text: r.text, json }
}

const refusal = (r: { status: number; text: string; json: any }) =>
  `lasso refused: ${r.json?.error ?? (r.text || `status ${r.status}`)}`

const ASK_FIELDS = [
  "question",
  "why",
  "options",
  "allow_other",
  "blocking",
  "labels",
  "dedupe_key",
  "expires_in_minutes",
  "quiet",
] as const

async function onAskTool($: EngineInterface, e: any) {
  const tool = String(e.tool ?? "")
  try {
    if (tool === "ask_user") {
      const fields: Record<string, unknown> = {}
      for (const key of ASK_FIELDS) if (e[key] !== undefined) fields[key] = e[key]
      const r = await askCall($, "POST", "/api/agent-asks/mine", fields)
      if (r.status < 200 || r.status > 299) return { deny: refusal(r) }
      return {
        result: `${JSON.stringify(r.json, null, 2)}\n\nArm the Monitor tool on: ${r.json.wait_command}\nIt prints one line when they answer or dismiss, then exits. Go on with other work meanwhile.`,
      }
    }
    if (tool === "list_my_asks") {
      const query = new URLSearchParams()
      if (typeof e.label === "string") query.set("label", e.label)
      if (typeof e.state === "string") query.set("state", e.state)
      const search = query.toString()
      const r = await askCall($, "GET", `/api/agent-asks/mine${search ? `?${search}` : ""}`)
      return r.status === 200 ? { result: JSON.stringify(r.json, null, 2) } : { deny: refusal(r) }
    }
    const id = askId(e.ask_id)
    if (!id) return { deny: "ask_id is the id ask_user returned (aask_…)" }
    const r =
      tool === "withdraw_ask"
        ? await askCall($, "POST", `/api/agent-asks/mine/${id}/withdraw`, {})
        : await askCall($, "GET", `/api/agent-asks/mine/${id}`)
    return r.status === 200 ? { result: JSON.stringify(r.json, null, 2) } : { deny: refusal(r) }
  } catch (err) {
    return { deny: `lasso did not answer: ${message(err)}` }
  }
}

/** Withdraws the asks hooks filed for this session (their dialog is answered, or gone). */
async function withdrawHooked($: EngineInterface) {
  hookedOpen = false
  await askCall($, "POST", "/api/agent-asks/mine/hooked/withdraw", {}).catch(() => undefined)
}

/** Waits until every ask is answered in lasso (their texts), or one is settled otherwise (null). */
async function answeredInLasso(
  $: EngineInterface,
  ids: ReadonlyArray<string>,
  stopped: () => boolean,
): Promise<string[] | null> {
  const texts: string[] = []
  for (const id of ids) {
    for (;;) {
      if (stopped()) return null
      const waited = await askCall($, "GET", `/api/agent-asks/${id}/wait?timeout=20`).catch(
        () => null,
      )
      if (stopped()) return null
      if (waited === null || (waited.status !== 200 && waited.status !== 204)) {
        await $.clock.sleep(3000).catch(() => undefined)
        continue
      }
      if (waited.status === 204) continue
      const status = await askCall($, "GET", `/api/agent-asks/mine/${id}`).catch(() => null)
      const text = status && status.status === 200 ? answerText(status.json) : null
      if (text === null) return null
      texts.push(text)
      break
    }
  }
  return texts
}

/**
 * AskUserQuestion: each question an ask in lasso while the dialog is up. The
 * first to answer wins: lasso's answers close the dialog and are the tool's
 * result; the terminal's withdraw the asks.
 */
async function onAskUserQuestion($: EngineInterface, e: any, next: any) {
  if (!active || !asksOn || e.agentId !== undefined) return next(e)
  const asks = dialogAsks(e.questions)
  if (!asks) return next(e)
  const ids: string[] = []
  try {
    for (const one of asks) {
      const r = await askCall($, "POST", "/api/agent-asks/mine", one)
      const id = askId(r.json?.ask_id)
      if (r.status < 200 || r.status > 299 || !id) throw new Error(refusal(r))
      ids.push(id)
    }
  } catch (err) {
    $.ui.log(`lasso asks: ${message(err)}`)
    if (ids.length > 0) void withdrawHooked($)
    return next(e)
  }
  hookedOpen = true
  let done = false
  const dialog = Promise.resolve(next(e)).then(
    (value) => ({ kind: "dialog" as const, value }),
    (error) => ({ kind: "error" as const, error }),
  )
  const lasso = answeredInLasso($, ids, () => done).then((texts) => ({
    kind: "lasso" as const,
    texts,
  }))
  let first: Awaited<typeof dialog> | Awaited<typeof lasso> = await Promise.race([dialog, lasso])
  // Dismissed or gone in lasso: the terminal's dialog is still the way to answer.
  if (first.kind === "lasso" && first.texts === null) first = await dialog
  done = true
  if (first.kind === "lasso" && first.texts !== null) {
    hookedOpen = false
    return { result: dialogResult(e.questions as DialogQuestion[], first.texts) }
  }
  void withdrawHooked($)
  if (first.kind === "error") throw first.error
  return first.kind === "dialog" ? first.value : next(e)
}

/**
 * A permission prompt, in a session outside herdr-core's terminals: an ask
 * lasso shows and the terminal answers (lasso cannot type there). In a
 * herdr-core terminal lasso shows the prompt from its status already.
 */
async function onToolCheck($: EngineInterface, e: any, next: any) {
  const verdict = await next(e)
  try {
    if (!active || !asksOn || verdict?.decision !== "ask" || !e.tool_use_id) return verdict
    if (e.tool === "AskUserQuestion" || e.tool === "ExitPlanMode") return verdict
    if (await ownTerminal($)) return verdict
    hookedOpen = true
    void askCall($, "POST", "/api/agent-asks/mine", {
      question: permissionQuestion(String(e.tool), e.input),
      why: "Claude Code is asking to run this. Answer it in that session's terminal.",
      options: [],
      allow_other: false,
      labels: ["permission"],
      source: "hook",
      terminal_only: true,
    }).catch(() => undefined)
  } catch {
    // The verdict stands whatever became of the ask.
  }
  return verdict
}

// close_self: the agent ends itself, as lasso's close_agent ends any agent. It
// is added to the session's own tools (tool.list), not as mcp__lasso__close_self:
// a person's MCP server named lasso hides a plugin's mcp__lasso__ tools.
const CLOSE_SELF = {
  name: "close_self",
  description:
    'Close yourself when your work is done and you were asked to: lasso ends your session and removes your terminal, as close_agent does (your worktree is removed only when it holds nothing unmerged). Nothing after this call runs. Without lasso, `hc run --bg --no-parent --rm sh -c \'hc kill "$1"; hc rm "$1"\' sh "$HC_TERMINAL_ID"` in a shell does the same, from a terminal of its own (killing yours ends the shell that runs it).',
  inputSchema: { type: "object", properties: {} },
}

/** The address of the terminal this session runs in, from herdr-core's environment. */
async function ownTerminal($: EngineInterface): Promise<string | null> {
  const id = ((await $.env.get("HC_TERMINAL_ID").catch(() => "")) || "").trim()
  return /^t[0-9a-z]+$/.test(id) ? id : null
}

async function onToolList($: EngineInterface, e: any, next: any) {
  const listed = await next(e)
  if (!active || listed?.value === undefined) return listed
  const names = new Set(listed.value.map((one: { name: string }) => one.name))
  // The session's own tools: close_self, and the asks' while lasso answered at its start.
  const own = [CLOSE_SELF, ...(asksOn ? ASK_TOOLS : [])].filter((one) => !names.has(one.name))
  if (own.length === 0) return listed
  return { value: [...listed.value, ...own.map((one) => ({ ...one, mcp: false }))] }
}

async function onCloseSelf($: EngineInterface) {
  const terminal = await ownTerminal($)
  if (!terminal) {
    return { deny: "no $HC_TERMINAL_ID here: this session is not in a herdr-core terminal" }
  }
  const own = ((await $.env.get("LASSO_URL").catch(() => "")) || "").trim().replace(/\/+$/, "")
  const base = /^https?:\/\/[^/\s]+$/.test(own)
    ? own
    : (lassoBase() ?? DEFAULT_GATEWAY.replace(/\/llm\/?$/, ""))
  try {
    const r = await $.http.fetch(`${base}/api/terminals/close`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: terminal }),
    })
    if (r.status < 200 || r.status > 299) {
      return {
        deny: `lasso did not close ${terminal}: ${r.text || `status ${r.status}`}. In a shell: hc run --bg --no-parent --rm sh -c 'hc kill "$1"; hc rm "$1"' sh "$HC_TERMINAL_ID"`,
      }
    }
    return { result: r.text || `Closed ${terminal}.` }
  } catch (err) {
    return {
      deny: `lasso did not answer (${message(err)}). In a shell: hc run --bg --no-parent --rm sh -c 'hc kill "$1"; hc rm "$1"' sh "$HC_TERMINAL_ID"`,
    }
  }
}

// open_file: show the person a file in lasso's Files sidebar, as today's lasso's tool does.
const OPEN_FILE = {
  name: "open_file",
  description:
    "Show the person a file in lasso's Files sidebar (the panel beside your agent in lasso's web UI), opened at a line when you give one. Use it when they should look at something: a report or plan you wrote, a file you changed, a screenshot or picture. A relative path is from your working folder. It never replaces edits they have not saved (they are asked first). It answers how many lasso pages took it; 0 means nobody is looking, so give them the path in your reply instead.",
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "The file: absolute, or relative to your working folder.",
      },
      line: { type: "integer", minimum: 1, description: "The line to show, from 1." },
    },
    required: ["path"],
  },
}

async function onOpenFile($: EngineInterface, e: any) {
  const own = ((await $.env.get("LASSO_URL").catch(() => "")) || "").trim().replace(/\/+$/, "")
  const base = /^https?:\/\/[^/\s]+$/.test(own)
    ? own
    : (lassoBase() ?? DEFAULT_GATEWAY.replace(/\/llm\/?$/, ""))
  const session = await $.session.id().catch(() => "")
  const body = JSON.stringify({
    path: String(e.path ?? ""),
    ...(typeof e.line === "number" ? { line: e.line } : {}),
    ...(session ? { session } : {}),
  })
  let status = 0
  let text = ""
  try {
    const r = await $.http.fetch(`${base}/api/open-file`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    })
    status = r.status
    text = r.text
  } catch (err) {
    return { deny: `lasso did not answer: ${message(err)}` }
  }
  if (status < 200 || status > 299) {
    return { deny: `lasso did not open it: ${text || `status ${status}`}` }
  }
  try {
    const got = JSON.parse(text) as { path: string; shown: number }
    return {
      result:
        got.shown > 0
          ? `Opened ${got.path} in lasso's Files sidebar.`
          : `Nobody has lasso open right now, so nothing was shown. Give them the path: ${got.path}`,
    }
  } catch {
    return { result: text }
  }
}

async function onCommand($: EngineInterface, run: any) {
  await loadConfig($).catch(() => {})
  const model = await $.session.model().catch(() => "")
  const [verb = "", arg = ""] = String(run.args ?? "")
    .trim()
    .split(/\s+/)
  switch (verb.toLowerCase()) {
    case "status":
      await checkGateway($, true).catch(() => {})
      return { text: statusText(model) }
  }
  void checkGateway($, true).catch(() => {})
  const { isPlaced } = await $.ui
    .open({ id: PANE, title: TITLE, focus: true })
    .catch(() => ({ isPlaced: false }))
  return {
    text: isPlaced ? "" : `${statusText(model)}\nRun /${COMMAND} status.`,
  }
}

/** A `lasso:` agent the file no longer lists stays registered until the mod reloads; the model is not offered it. */
async function onAgentOffer($: EngineInterface, e: any, next: any) {
  if (!active) return next(e)
  if (typeof e.agent !== "string" || !e.agent.startsWith("lasso:")) return next(e)
  const name = e.agent.slice(6)
  return config.agents.some((a) => a.name === name) ? next(e) : { isOffered: false }
}

/** A deferred channel tool is not called: lasso's (`mcp__lasso-chat__*`) stay in the prompt's own list. */
async function onToolDescribe($: EngineInterface, e: any, next: any) {
  const described = await next(e)
  return typeof e.tool === "string" && e.tool.startsWith("mcp__lasso-chat__")
    ? { ...described, isDeferred: false }
    : described
}

/**
 * On a gateway model the system prompt ends with one note: load the skills that
 * cover a reply before sending it. A Claude model's prompt is left as it is. Read
 * per render, so a Claude session's turn that fell back to a gateway model has it.
 */
async function onPromptCompose($: EngineInterface, e: any, next: any) {
  if (!active) return next(e)
  const composed = await next(e)
  return {
    ...composed,
    // The skills note stays last.
    sections: withNote(
      withAsksNote(composed.sections, asksOn),
      noteApplies(String(e.model), mainModel, isGatewayModel),
    ),
  }
}

async function onTurnStart($: EngineInterface, e: any, next: any) {
  if (!active) return next(e)
  // A dialog a hook mirrored is behind this session now.
  if (hookedOpen && e.agentId === undefined) void withdrawHooked($)
  try {
    if (e.agentId === undefined) {
      await loadConfig($)
      void checkGateway($).catch(() => {})
      // The session's model may have changed with /model since the window was set.
      void applySessionWindow($)
      mainModel = ""
    }
  } catch (err) {
    $.ui.log(message(err))
  }
  return next(e)
}

/** A gateway model's first reply of a conversation waits until it has looked at its skills. */
async function onToolCall($: EngineInterface, e: any, next: any) {
  if (!active) return next(e)
  if (e.agentId !== undefined) return next(e)
  const refusal = checkReply(
    replyCheck,
    String(e.tool),
    mainModel !== "" && isGatewayModel(mainModel),
  )
  return refusal === null ? next(e) : { deny: refusal }
}

/** The main loop's model this turn, for the skills note and the first-reply check. */
async function* onTurnStep($: EngineInterface, e: any, next: any): AsyncGenerator<any, any> {
  if (active && e.agentId === undefined) mainModel = e.model
  // The model's next step: a permission prompt before it was answered in the terminal.
  if (active && hookedOpen && e.agentId === undefined) void withdrawHooked($)
  return yield* next(e)
}

async function onHttpFetch($: EngineInterface, e: any, next: any) {
  if (!active) return next(e)
  if (next.origin?.plugin !== "engine") return next(e)
  const body = e.init?.body
  if (typeof body !== "string" || messagesPath(e.url) === null) return next(e)
  if (!topModel(body)) return next(e)
  return routeFetch(
    e,
    routeContext(readFallbacks($)),
    (x: any) => next(x),
    (m: string) => warnOnce($, m),
  )
}

/** The routing hook failed. A request for a gateway model must not slip through to Anthropic as is. */
async function onHttpFetchFailed($: EngineInterface, e: any, next: any) {
  if (!active) return next(e)
  if (next.called) return next(e)
  const body = e.init?.body
  const model = typeof body === "string" && messagesPath(e.url) ? topModel(body) : null
  return model && isGatewayModel(model)
    ? errorValue(
        503,
        `lasso: the routing hook failed for ${model}; nothing was sent to Claude. Run claude --debug for the reason`,
      )
    : next(e)
}

async function onPane($: EngineInterface, e: any) {
  const { Box, Text, Button, Input, Select } = $.ui.resolve(e)
  const s = await read($, pane)
  const model = await $.session.model().catch(() => "")
  const set = (fn: (x: PaneState) => PaneState) => {
    void update($, pane, fn)
  }
  const setEdit = <K extends NonNullable<Edit>["kind"]>(
    kind: K,
    patch: Partial<Extract<NonNullable<Edit>, { kind: K }>>,
  ) => set((x) => (x.edit?.kind === kind ? { ...x, edit: { ...x.edit, ...patch } as Edit } : x))
  const f = s.file
  const g = s.gateway
  const d = s.edit

  const messages = (
    <Box flexDirection="column">
      {s.error && <Text color="error">{s.error}</Text>}
      {!s.error && s.notice && <Text color="success">{s.notice}</Text>}
    </Box>
  )
  const back = (
    <Button key="back" onPress={() => set((x) => ({ ...x, edit: null, error: null }))}>
      Cancel
    </Button>
  )

  if (d?.kind === "agent") {
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>{d.original ? `Agent ${d.original}` : "New agent"}</Text>
        <Input
          key="agent-name"
          label="Name "
          value={d.name}
          onInput={(v: string) => setEdit("agent", { name: v })}
          onSubmit={(v: string) => setEdit("agent", { name: v })}
        />
        <Input
          key="agent-model"
          label="Model "
          placeholder="a <provider>/<model> id of the gateway's, or a Claude model id"
          value={d.model}
          onInput={(v: string) => setEdit("agent", { model: v })}
          onSubmit={(v: string) => setEdit("agent", { model: v })}
        />
        {g.models.length > 0 && (
          <Select
            key="agent-model-pick"
            label="From the gateway "
            value={g.models.includes(d.model) ? d.model : g.models[0]}
            options={g.models.map((m) => ({ value: m }))}
            onSelect={(v: string) =>
              setEdit("agent", {
                model: v,
                ...(d.description.trim() === defaultDescription(d.model)
                  ? { description: defaultDescription(v) }
                  : {}),
              })
            }
          />
        )}
        <Input
          key="agent-description"
          label="When to use it "
          rows={3}
          value={d.description}
          onInput={(v: string) => setEdit("agent", { description: v })}
          onSubmit={(v: string) => setEdit("agent", { description: v })}
        />
        <Box flexDirection="row" gap={1}>
          <Button
            key="agent-save"
            variant="primary"
            onPress={() => {
              void saveAgent($, d)
            }}
          >
            {d.original ? "Save" : "Add agent"}
          </Button>
          {d.original && (
            <Button
              key="agent-delete"
              onPress={() => {
                void editConfig($, `Agent ${d.original} deleted`, (raw) =>
                  withoutAgent(raw, d.original!),
                )
              }}
            >
              Delete
            </Button>
          )}
          {back}
        </Box>
        {messages}
      </Box>
    )
  }

  // The overview: the agents and the gateway.
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text bold>Agents</Text>
        {f.agents.length === 0 && (
          <Text dimColor>
            None yet. An agent is a subagent type Claude can start, on a model you choose.
          </Text>
        )}
        {f.agents.map((x) => (
          <Button
            key={`agent:${x.name}`}
            plain
            onPress={() =>
              set((y) => ({
                ...y,
                edit: {
                  kind: "agent",
                  original: x.name,
                  name: x.name,
                  model: x.model,
                  description: x.description,
                },
                error: null,
                notice: null,
              }))
            }
          >
            lasso:{x.name} <Text dimColor>{x.model}</Text>
          </Button>
        ))}
        <Button
          key="add-agent"
          plain
          hotkey="a"
          dimColor
          onPress={() => {
            const first = g.models[0] ?? ""
            let name = "worker"
            for (let i = 2; f.agents.some((x) => x.name === name); i++) name = `worker-${i}`
            set((y) => ({
              ...y,
              edit: {
                kind: "agent",
                original: null,
                name,
                model: first,
                description: defaultDescription(first),
              },
              error: null,
              notice: null,
            }))
          }}
        >
          + New agent
        </Button>
      </Box>
      <Box flexDirection="column">
        <Text bold>Model gateway</Text>
        <Box flexDirection="row" gap={2}>
          <Text dimColor>
            {g.url} ({g.source === "default" ? "the default, lasso's own server" : g.source})
          </Text>
          <Button
            key="refresh"
            plain
            hotkey="r"
            dimColor
            onPress={() => {
              void checkGateway($, true)
            }}
          >
            Refresh
          </Button>
        </Box>
        {g.answers === null && <Text dimColor>Not asked yet.</Text>}
        {g.answers === true && (
          <Text color="success">
            Answers: {g.models.length} model{g.models.length === 1 ? "" : "s"}.
          </Text>
        )}
        {g.answers === false && (
          <Text color="warning">Does not answer ({g.error ?? "no answer"}).</Text>
        )}
      </Box>
      <Text dimColor>{f.path}</Text>
      {f.error && <Text color="error">{f.error}</Text>}
      {messages}
    </Box>
  )
}

// Other mods' panes, mirrored to lasso's Chat (panes.ts): lasso's own server is the gateway's.
const paneSends = paneQueue()
/** The plugin each open pane belongs to, by its id: `ui.close` names the id alone. */
const paneOwners = new Map<string, string>()
const lassoBase = () => (gateway.url ? gateway.url.replace(/\/llm\/?$/, "") : null)

/** Sends a pane once it has been quiet: its latest tree, unless it is unchanged. */
async function sendPaneLater($: EngineInterface, pane: PaneMirror) {
  if (!queuePane(paneSends, pane)) return
  await $.clock.sleep(QUIET).catch(() => undefined)
  const body = takePane(paneSends, paneKey(pane), await $.session.id())
  const base = lassoBase()
  if (!body || !base) return
  await $.http
    .fetch(`${base}/api/mod-panes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    })
    .catch(() => undefined)
}

async function onAnyPane($: EngineInterface, e: any, next: any) {
  if (!active) return next(e)
  const tree = await next(e)
  if (typeof e.plugin === "string" && e.plugin !== "lasso") {
    paneOwners.set(e.requestId, e.plugin)
    const pane = {
      plugin: e.plugin,
      requestId: e.requestId,
      title: String(e.props?.title ?? e.requestId),
      tree,
    }
    void sendPaneLater($, pane).catch(() => undefined)
  }
  return tree
}

async function onPaneClose($: EngineInterface, e: any, next: any) {
  if (!active) return next(e)
  const closed = await next(e)
  const plugin = paneOwners.get(e.id)
  if (plugin) {
    paneOwners.delete(e.id)
    void sendPaneLater($, { plugin, requestId: e.id, title: e.id, tree: null }).catch(
      () => undefined,
    )
  }
  return closed
}

export const register: Register = (on) => {
  on("session.start", onSessionStart)
  on("command.run", { command: COMMAND }, onCommand)
  on("agent.offer", onAgentOffer)
  on("tool.describe", { tool: /^mcp__lasso-chat__/ }, onToolDescribe)
  on("prompt.compose", onPromptCompose)
  on("turn.start", onTurnStart)
  on("turn.step", onTurnStep)
  // A guard that fails is skipped and the tool runs.
  on("tool.call", { tool: /^(Skill|mcp__lasso-chat__reply)$/ }, onToolCall)
  on("http.fetch", onHttpFetch).catch(onHttpFetchFailed)
  on("ui.render", { component: "Pane", requestId: PANE }, onPane)
  on("ui.render", { component: "Pane", plugin: "*" }, onAnyPane)
  on("ui.close", onPaneClose)
  on("tool.run", { tool: "mcp__lasso__open_file" }, onOpenFile)
  on("tool.list", onToolList)
  on("tool.run", { tool: "close_self" }, onCloseSelf)
  on("tool.run", { tool: /^(ask_user|get_ask|withdraw_ask|list_my_asks)$/ }, onAskTool)
  // A guard that fails is skipped and the dialog goes on in the terminal alone.
  on("tool.call", { tool: "AskUserQuestion" }, onAskUserQuestion)
  on("tool.check", onToolCheck)
}
