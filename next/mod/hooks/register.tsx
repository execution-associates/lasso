// lasso: model profiles with fallback chains, agents on models served by lasso's
// model gateway, and lasso's channel tools kept in front.
//
// ~/.config/lasso/models.json names the profiles, the one in force and the agents;
// the lasso server reads and writes the same file. A profile gives the main loop,
// the subagents and the small/fast model each an ordered chain of fallbacks. A step
// asks the model the engine was about to ask, untouched; when that request fails in
// a way another model could survive, the same step is asked of the next in the chain
// (`turn.step`), and the next turn starts from the session's own model again.
// LASSO_MODEL_PROFILE picks the profile per session.
//
// Every model request the engine sends passes `http.fetch`. One whose model is a
// `<provider>/<model>` id goes to lasso's model gateway instead of Anthropic,
// unchanged in body and without the Claude login; every other goes on as it came.
import { atom, read, update } from "claude-code"
import type { EngineInterface, Register } from "claude-code"
import type { Edit, FileView, GatewayView, PaneState } from "../types"
import {
  type Attempt,
  type Failure,
  chainFor,
  classify,
  fallbackChain,
  sameModel,
  walk,
} from "./chain"
import {
  type Config,
  type Followed,
  DEFAULT_FILE,
  DEFAULT_GATEWAY,
  EMPTY_CONFIG,
  EMPTY_PROFILE,
  defaultDescription,
  followedProfile,
  parseChainText,
  parseConfig,
  serialize,
  validModel,
  validName,
  withActive,
  withAgent,
  withChain,
  withoutAgent,
} from "./config"
import {
  type RouteContext,
  agentSpec,
  compactWindow,
  errorValue,
  failureIn,
  fastFetch,
  isAbort,
  isGatewayModel,
  messagesPath,
  parseModelList,
  routeFetch,
  topModel,
  unretried,
} from "./route"
import { bodyWithNote, checkReply, freshReplyCheck, noteApplies, withNote } from "./skillsnote"

const PANE = "lasso"
const COMMAND = "lasso"
const TITLE = "Lasso models"
const NO_FILE: FileView = {
  path: "",
  error: null,
  active: "",
  follows: "",
  profiles: {},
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

/** The gateway in use: LASSO_GATEWAY_URL, else the file's `gateway.url`, else lasso's own server. */
let gateway: GatewayView = NO_GATEWAY
let envGateway: string | null = null
let gatewayKey: string | null = null
let gatewayCheckedAt = 0
/** Each gateway model's context window, where its `/v1/models` entry gives one. */
let windows = new Map<string, number>()
/** The compaction window the mod put in the environment for a session on a gateway model; null when it set none. */
let ownWindow: string | null = null
/** Model ids the environment names as the small/fast model. */
let fastIds: string[] = []

/** LASSO_MODEL_PROFILE as this session has it, and the profile that follows from it and the file. */
let envProfile: string | undefined
let followed: Followed = { name: "", profile: EMPTY_PROFILE, source: "file", problem: null }

/** Where each turn's chain stands: a step that fell back keeps the rest of its turn there. */
const turns = new Map<string, { index: number }>()
/** Steps in flight per model id asked: how many have a model left to fall to, how many are the main loop's. */
const inflight = new Map<string, { steps: number; canFall: number; main: number }>()
const failures: (Failure & { model: string; at: number })[] = []
let stoppedAt = 0
let isNoteShown = false
/** The model the main loop's turn is on now, for the skills note; "" from its turn.start to its first request. */
let mainModel = ""
// The first-reply check, per conversation: a new session or /clear starts it over.
let replyCheck = freshReplyCheck()

const message = (e: unknown) => (e as Error)?.message ?? String(e)
const routeContext = (): RouteContext => ({ base: gateway.url, key: gatewayKey })
const isFastModel = (id: string) => fastIds.includes(id) || /haiku/i.test(id)

function stepFor(model: string): { steps: number; canFall: number; main: number } | null {
  for (const [entry, s] of inflight) if (sameModel(entry, model)) return s
  return null
}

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

/** Which profile this session follows, and why, in words. */
function followsText(): string {
  if (followed.source === "environment") {
    return followed.name
      ? `profile ${followed.name} (LASSO_MODEL_PROFILE)`
      : `no profile (LASSO_MODEL_PROFILE=${(envProfile ?? "").trim()})`
  }
  return followed.name
    ? `profile ${followed.name} (the file's active one)`
    : "no profile (the file names none in force)"
}

function fileView(): FileView {
  return {
    path: configPath,
    error: configError,
    active: config.active,
    follows: followsText(),
    profiles: config.profiles,
    agents: config.agents.map((a) => ({
      name: a.name,
      model: a.model,
      description: a.description,
    })),
  }
}

/** Reads LASSO_MODEL_PROFILE and settles the profile this session follows; an unknown name is logged once. */
async function followProfile($: EngineInterface) {
  envProfile = await $.env.get("LASSO_MODEL_PROFILE").catch(() => undefined)
  followed = followedProfile(config, envProfile)
  if (followed.problem) warnOnce($, followed.problem)
}

// ---- the gateway

/** Settles which gateway is in use; a change of URL forgets what the last one answered. */
function useGateway() {
  const [url, source] = envGateway
    ? [envGateway, "LASSO_GATEWAY_URL"]
    : config.gateway.url
      ? [config.gateway.url, "models.json"]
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
  await followProfile($)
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

async function saveChain($: EngineInterface, d: Extract<Edit, { kind: "chain" }>) {
  const chain = parseChainText(d.text)
  const bad = chain.find((m) => !validModel(m))
  if (bad !== undefined) return setPane($, (s) => ({ ...s, error: `${bad} is not a model id.` }))
  await editConfig($, `Profile ${d.profile}: ${d.which} fallbacks saved`, (raw) =>
    withChain(raw, d.profile, d.which, chain),
  )
}

async function switchProfile($: EngineInterface, name: string): Promise<string | null> {
  if (!config.profiles[name]) return `no profile named ${name} in ${configPath}`
  return editConfig($, `Profile ${name} is the file's active one`, (raw) => withActive(raw, name))
}

// ---- describing where things stand, for the command's text and the pane

const chainText = (c: readonly string[]) => (c.length ? c.join(" → ") : "no fallbacks")

function gatewayText(): string {
  const where = `${gateway.url} (${gateway.source === "default" ? "the default, lasso's own server" : gateway.source})`
  if (gateway.answers === null) return `Model gateway: ${where}, not asked yet.`
  return gateway.answers
    ? `Model gateway: ${where} answers, ${gateway.models.length} model${gateway.models.length === 1 ? "" : "s"}.`
    : `Model gateway: ${where} does not answer (${gateway.error ?? "no answer"}).`
}

function orderText(model: string): string {
  if (!model) return ""
  const order = fallbackChain(model, followed.profile.session)
  return order.length > 1
    ? `On ${model}, a failed request falls back to ${order.slice(1).join(" → ")}.`
    : `On ${model}, a failed request has no fallback.`
}

function statusText(model: string): string {
  const p = followed.profile
  const lines = [
    `This session follows ${followsText()}.`,
    ...(followed.name
      ? [
          `Fallbacks: session ${chainText(p.session)}; subagents ${chainText(p.subagent)}; small/fast ${chainText(p.fast)}.`,
        ]
      : []),
    orderText(model),
    config.agents.length
      ? `Agents: ${config.agents.map((x) => `lasso:${x.name} (${x.model})`).join(", ")}.`
      : "No agents.",
    gatewayText(),
    model
      ? `Skills note: ${isGatewayModel(model) ? "in this session's system prompt (its model is served by the gateway)" : "not in this session's system prompt (its model is Anthropic's); added on a turn that falls back to a gateway model"}.`
      : "",
    `Configured in ${configPath}.`,
  ]
  if (configError) lines.push(`Problem: ${configError}`)
  if (followed.problem) lines.push(`Problem: ${followed.problem}`)
  return lines.filter(Boolean).join("\n")
}

// ---- the hooks

async function onSessionStart($: EngineInterface, e: any, next: any) {
  replyCheck = freshReplyCheck()
  try {
    const url = ((await $.env.get("LASSO_GATEWAY_URL")) || "").trim()
    envGateway = /^https?:\/\/[^/\s]+/.test(url) ? url.replace(/\/+$/, "") : null
    gatewayKey = ((await $.env.get("LASSO_GATEWAY_KEY")) || "").trim() || null
    fastIds = [
      await $.env.get("ANTHROPIC_SMALL_FAST_MODEL"),
      await $.env.get("ANTHROPIC_DEFAULT_HAIKU_MODEL"),
    ].filter((x): x is string => !!x)
    configPath = ""
    configStamp = ""
    await loadConfig($, true)
    await followProfile($)
    useGateway()
    await setPane($, (s) => ({ ...s, file: fileView(), gateway, error: null }))
  } catch (err) {
    $.ui.log(message(err))
  }

  await $.command
    .register({
      name: COMMAND,
      description:
        "Model profiles and fallbacks, agents on other models, and the model gateway (status, profile <name>)",
    })
    .catch(() => {})
  isNoteShown = false
  return next(e)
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
    case "profile": {
      const names = Object.keys(config.profiles).join(", ") || "none"
      if (!arg)
        return {
          text: `This session follows ${followsText()}. The file's active profile is ${config.active || "(none)"}. Profiles: ${names}.`,
        }
      const error = await switchProfile($, arg)
      if (error) return { text: error }
      return {
        text:
          followed.source === "environment"
            ? `Profile ${arg} is now the file's active one. This session does not follow it: LASSO_MODEL_PROFILE is set, and it follows ${followsText()}.`
            : `Profile ${arg} is in force from the next turn.`,
      }
    }
  }
  void checkGateway($, true).catch(() => {})
  const { isPlaced } = await $.ui
    .open({ id: PANE, title: TITLE, focus: true })
    .catch(() => ({ isPlaced: false }))
  return {
    text: isPlaced
      ? ""
      : `${statusText(model)}\nRun /${COMMAND} status or /${COMMAND} profile <name>.`,
  }
}

/** A `lasso:` agent the file no longer lists stays registered until the mod reloads; the model is not offered it. */
async function onAgentOffer($: EngineInterface, e: any, next: any) {
  if (typeof e.agent !== "string" || !e.agent.startsWith("lasso:")) return next(e)
  const name = e.agent.slice(6)
  return config.agents.some((a) => a.name === name) ? next(e) : { isOffered: false }
}

/** A deferred channel tool is not called: lasso's (`mcp__parley__*`) stay in the prompt's own list. */
async function onToolDescribe($: EngineInterface, e: any, next: any) {
  const described = await next(e)
  return typeof e.tool === "string" && e.tool.startsWith("mcp__parley__")
    ? { ...described, isDeferred: false }
    : described
}

/**
 * On a gateway model the system prompt ends with one note: load the skills that
 * cover a reply before sending it. A Claude model's prompt is left as it is. Read
 * per render, so a Claude session's turn that fell back to a gateway model has it.
 */
async function onPromptCompose($: EngineInterface, e: any, next: any) {
  const composed = await next(e)
  return {
    ...composed,
    sections: withNote(composed.sections, noteApplies(String(e.model), mainModel, isGatewayModel)),
  }
}

async function onTurnStart($: EngineInterface, e: any, next: any) {
  try {
    if (e.agentId === undefined) {
      await loadConfig($)
      void checkGateway($).catch(() => {})
      // The session's model may have changed with /model since the window was set.
      void applySessionWindow($)
      mainModel = ""
      // A fallback note lasts until the next turn, which starts from the session's own model again.
      if (isNoteShown) {
        isNoteShown = false
        $.ui.status(undefined)
      }
    }
  } catch (err) {
    $.ui.log(message(err))
  }
  return next(e)
}

/** A gateway model's first reply of a conversation waits until it has looked at its skills. */
async function onToolCall($: EngineInterface, e: any, next: any) {
  if (e.agentId !== undefined) return next(e)
  const refusal = checkReply(
    replyCheck,
    String(e.tool),
    mainModel !== "" && isGatewayModel(mainModel),
  )
  return refusal === null ? next(e) : { deny: refusal }
}

async function onTurnComplete($: EngineInterface, e: any, next: any) {
  turns.delete(e.turnId)
  return next(e)
}

async function onSessionStop($: EngineInterface, e: any, next: any) {
  stoppedAt = Date.now()
  return next(e)
}

/** One request of a step, counted while it is in flight so `http.fetch` knows it for a step's. */
async function* attempt(e: any, next: any, a: Attempt): AsyncGenerator<any, any> {
  if (e.agentId === undefined) mainModel = a.model
  const f = inflight.get(a.model) ?? { steps: 0, canFall: 0, main: 0 }
  inflight.set(a.model, f)
  f.steps += 1
  if (e.agentId === undefined) f.main += 1
  if (a.canFall) f.canFall += 1
  try {
    return yield* next(a.model === e.model ? e : { ...e, model: a.model })
  } finally {
    f.steps -= 1
    if (e.agentId === undefined) f.main -= 1
    if (a.canFall) f.canFall -= 1
    if (f.steps <= 0) inflight.delete(a.model)
  }
}

async function* onTurnStep($: EngineInterface, e: any, next: any): AsyncGenerator<any, any> {
  // The step's own model is asked first, as the engine made the request; the profile only says where it falls.
  const chain = chainFor(followed.profile, e)
  if (chain.length <= 1) return yield* attempt(e, next, { model: e.model, canFall: false })
  const turn = turns.get(e.turnId) ?? { index: 0 }
  turns.set(e.turnId, turn)
  let startedAt = Date.now()
  return yield* walk<any, any>({
    chain,
    start: turn.index,
    send: (a) => {
      startedAt = Date.now()
      return attempt(e, next, a)
    },
    isContent: (c) =>
      c?.kind === "text" ||
      c?.kind === "thinking" ||
      c?.kind === "tool" ||
      c?.kind === "input" ||
      (c?.kind === "stop" && c.stopReason != null),
    isResponse: (r) => r != null && r.stopReason != null,
    failureOf: (a) => {
      for (let i = failures.length - 1; i >= 0; i--) {
        const f = failures[i]!
        if (f.at >= startedAt && sameModel(a.model, f.model)) return failures.splice(i, 1)[0]!
      }
      return null
    },
    isAborted: () => next.signal?.aborted === true || stoppedAt >= startedAt,
    onFallback: (from, to, why, index) => {
      turn.index = index
      isNoteShown = true
      $.ui.status(`${e.agentId === undefined ? "" : "a subagent is "}on ${to} (${from} ${why})`)
    },
  })
}

function noteFailure(model: string, f: Failure) {
  failures.push({ ...f, model, at: Date.now() })
  if (failures.length > 50) failures.splice(0, failures.length - 50)
}

async function onHttpFetch($: EngineInterface, e: any, next: any) {
  if (next.origin?.plugin !== "engine") return next(e)
  const body = e.init?.body
  const path = messagesPath(e.url)
  if (typeof body !== "string" || path === null) return next(e)
  const model = topModel(body)
  if (!model) return next(e)
  const ctx = routeContext()
  const send = (x: any) => next(x)
  const log = (m: string) => warnOnce($, m)
  const isCount = path.startsWith("/v1/messages/count_tokens")
  const step = isCount ? null : stepFor(model)
  if (!step && !isCount && isFastModel(model)) {
    const chain = fallbackChain(model, followed.profile.fast)
    if (chain.length > 1) return fastFetch(e, chain, ctx, send, log)
  }
  // The main loop's step, asked of a gateway model: its prompt was composed for the model
  // the engine meant to ask, so after a fallback the skills note is added here.
  if (step && step.main > 0 && isGatewayModel(model)) {
    const noted = bodyWithNote(body)
    if (noted !== body) e = { ...e, init: { ...e.init, body: noted } }
  }
  let res: any
  try {
    res = await routeFetch(e, ctx, send, log)
  } catch (err) {
    if (step && !isAbort(err)) noteFailure(model, { status: 0, message: message(err) })
    throw err
  }
  if (!step) return res
  const f = failureIn(res)
  if (!f) return res
  noteFailure(model, f)
  // A model is left in the chain: the engine's own retries would only hold the step on this one.
  return step.canFall > 0 && classify(f).fallThrough ? unretried(res) : res
}

/** The routing hook failed. A request for a gateway model must not slip through to Anthropic as is. */
async function onHttpFetchFailed($: EngineInterface, e: any, next: any) {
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
  const rows = e.viewport?.rows ?? 30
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

  if (d?.kind === "chain") {
    const chosen = parseChainText(d.text)
    const offered = g.models
      .filter((m) => !chosen.includes(m))
      .slice(0, Math.max(4, Math.min(12, rows - 14)))
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>
          Profile {d.profile}: {d.which === "fast" ? "small/fast" : d.which} fallbacks
        </Text>
        <Text dimColor>
          Model ids in the order to fall back through, separated by commas. A request asks its own
          model first; these are where it goes when that fails.
        </Text>
        <Input
          key="chain-text"
          label="Then "
          rows={2}
          value={d.text}
          onInput={(v: string) => setEdit("chain", { text: v })}
          onSubmit={(v: string) => setEdit("chain", { text: v })}
        />
        {offered.length > 0 && (
          <Box flexDirection="column">
            <Text dimColor>From the gateway:</Text>
            {offered.map((m) => (
              <Button
                key={`suggest:${m}`}
                plain
                dimColor
                onPress={() => setEdit("chain", { text: [...chosen, m].join(", ") })}
              >
                + {m}
              </Button>
            ))}
          </Box>
        )}
        <Box flexDirection="row" gap={1}>
          <Button
            key="chain-save"
            variant="primary"
            onPress={() => {
              void saveChain($, d)
            }}
          >
            Save
          </Button>
          {back}
        </Box>
        {messages}
      </Box>
    )
  }

  // The overview: the profiles, the agents, the gateway.
  const names = Object.keys(f.profiles)
  const p = f.profiles[f.active]
  const editChain = (which: "session" | "subagent" | "fast") => () =>
    set((x) => ({
      ...x,
      edit: { kind: "chain", profile: f.active, which, text: (p?.[which] ?? []).join(", ") },
      error: null,
      notice: null,
    }))
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text bold>Profile</Text>
        {names.length > 0 ? (
          <Select
            key="profile"
            label="Active in the file "
            value={f.active || names[0]}
            options={names.map((n) => ({ value: n }))}
            onSelect={(v: string) => {
              void switchProfile($, v)
            }}
          />
        ) : (
          <Text dimColor>
            None yet. A profile gives the session, its subagents and the small/fast model each a
            chain of models to fall back to.
          </Text>
        )}
        {p && (
          <Button key="chain:session" plain onPress={editChain("session")}>
            Session falls back to: <Text dimColor>{chainText(p.session)}</Text>
          </Button>
        )}
        {p && (
          <Button key="chain:subagent" plain onPress={editChain("subagent")}>
            Subagents fall back to: <Text dimColor>{chainText(p.subagent)}</Text>
          </Button>
        )}
        {p && (
          <Button key="chain:fast" plain onPress={editChain("fast")}>
            Small/fast falls back to: <Text dimColor>{chainText(p.fast)}</Text>
          </Button>
        )}
        <Text dimColor>This session follows {f.follows}.</Text>
        {model !== "" && <Text dimColor>{orderText(model)}</Text>}
      </Box>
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

export const register: Register = (on) => {
  on("session.start", onSessionStart)
  on("command.run", { command: COMMAND }, onCommand)
  on("agent.offer", onAgentOffer)
  on("tool.describe", { tool: /^mcp__parley__/ }, onToolDescribe)
  on("prompt.compose", onPromptCompose)
  on("turn.start", onTurnStart)
  on("turn.step", onTurnStep)
  on("turn.complete", onTurnComplete)
  // A guard that fails is skipped and the tool runs.
  on("tool.call", { tool: /^(Skill|mcp__parley__reply)$/ }, onToolCall)
  on("session.stop", onSessionStop)
  on("http.fetch", onHttpFetch).catch(onHttpFetchFailed)
  on("ui.render", { component: "Pane", requestId: PANE }, onPane)
}
