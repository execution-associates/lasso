// lasso's server: herdr-core's terminals over HTTP for lasso's own UI.
// Loopback only; other devices come in through a tunnel in front of it.
import { existsSync } from "node:fs"
import { join, normalize } from "node:path"
import { cp, stat } from "node:fs/promises"
import { basename, dirname, isAbsolute } from "node:path"
import type { AnswerQuestion, StartAgent, TerminalControl, TerminalNotice } from "@lasso/protocol"
import { accessFromEnv, accessHeader } from "./access.ts"
import { BotError, Bots } from "./bots.ts"
import { readChanges } from "./changes.ts"
import { CheckoutError, checkoutName, createCheckout, removeCheckout } from "./checkouts.ts"
import { FleetWatch } from "./fleet.ts"
import { refuse } from "./guard.ts"
import { fromLoginShell } from "./launch.ts"
import { serveLlm } from "./llm/gateway.ts"
import { listProviders, saveProviders } from "./llm/providers.ts"
import { agentTools, serveMcp } from "./mcp.ts"
import { ModelsError, readModels, validateModels, writeModels } from "./models.ts"
import { ParkedAgents, Seen } from "./parked.ts"
import { Parley } from "./parley.ts"
import { listProjects } from "./projects.ts"
import { connectBot, ProvisionError, type ProvisionSettings } from "./provision.ts"
import { ensureSandbox } from "./sandboxes.ts"
import { resolveEnv, resolveRef } from "./secrets.ts"
import { openStore, stateDir } from "./store.ts"
import { embedded } from "./ui.generated.ts"
import { passThrough, upstreamsFromEnv } from "./upstream.ts"
import type { HcClient } from "./hc.ts"

interface Viewer {
  readonly terminal: string
  readonly cols: number
  readonly rows: number
  readonly observe: boolean
  hc?: HcClient | undefined
  channel?: number | undefined
  /** What arrived from the viewer before the attach answered. */
  early: Array<string | Buffer>
}

const port = Number(process.env.LASSO_PORT ?? 8290)
const uiDir = process.env.LASSO_UI_DIR ?? join(import.meta.dir, "../../ui/dist")
const fleet = new FleetWatch()
void fleet.start()

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })

function fleetStream(request: Request): Response {
  const encoder = new TextEncoder()
  let stop = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const unwatch = fleet.watch((value) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
      })
      const beat = setInterval(() => controller.enqueue(encoder.encode(": beat\n\n")), 8000)
      stop = () => {
        unwatch()
        clearInterval(beat)
      }
      request.signal.addEventListener("abort", stop)
    },
    cancel() {
      stop()
    },
  })
  return new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
  })
}

async function staticFile(pathname: string): Promise<Response> {
  // A release binary carries the UI inside it.
  if (Object.keys(embedded).length > 0) {
    const file = embedded[pathname === "/" ? "/index.html" : pathname] ?? embedded["/index.html"]
    return file ? new Response(Bun.file(file)) : new Response("not found", { status: 404 })
  }
  const clean = normalize(pathname).replace(/^(\.\.[/\\])+/, "")
  const file = Bun.file(join(uiDir, clean === "/" ? "index.html" : clean))
  if (await file.exists()) return new Response(file)
  // The UI routes on the client, so an unknown path is the app.
  const index = Bun.file(join(uiDir, "index.html"))
  if (await index.exists()) return new Response(index)
  return new Response("the UI is not built", { status: 404 })
}

const call = <T>(method: string, params: Record<string, unknown>): Promise<T> => {
  const hc = fleet.client()
  return hc ? hc.call<T>(method, params) : Promise.reject(new Error("herdr-core is not connected"))
}

/** Starts a program in a new terminal, from the person's login shell. */
const runProgram = (params: Record<string, unknown>): Promise<{ address?: string }> =>
  call<{ address?: string }>("terminal.run", {
    ...params,
    argv: fromLoginShell(params.argv as ReadonlyArray<string>),
  })

const store = openStore()
// Parley lives in lasso's database. A deployed parley's file is imported once,
// at the first start that names it.
const parley = new Parley({
  db: store,
  dataDir: stateDir(),
  importFrom: process.env.LASSO_IMPORT_PARLEY_DB || undefined,
  importData: process.env.LASSO_IMPORT_PARLEY_DATA || undefined,
  adminPerson: process.env.LASSO_ADMIN_PERSON || undefined,
  ...(process.env.LASSO_VAPID_SUBJECT ? { vapidSubject: process.env.LASSO_VAPID_SUBJECT } : {}),
  log: (line) => console.log(line),
})
const parkedAgents = new ParkedAgents(store)
const seen = new Seen(store)

async function parkedRoutes(request: Request, path: string): Promise<Response> {
  const [idText, action] = path.split("/").filter((part) => part !== "")
  if (idText === undefined && request.method === "GET") {
    return json({ parked: parkedAgents.list() })
  }
  const id = Number(idText)
  if (!Number.isInteger(id)) return json({ error: "not found" }, 404)
  if (action === "resume" && request.method === "POST") {
    const taken = parkedAgents.take(id)
    if (!taken) return json({ error: "not found" }, 404)
    try {
      const ran = await runProgram(taken.params)
      // A resume with no conversation to continue exits at once. The agent
      // must not vanish with it: if its terminal is gone within a few
      // seconds, it goes back on the parked list.
      if (ran.address) {
        const address = ran.address
        setTimeout(() => {
          const alive = fleet
            .snapshot()
            .terminals.some((one) => one.address === address && one.live)
          if (!alive) parkedAgents.restore(taken.parked)
        }, 8000)
      }
      return json({ address: ran.address ?? null })
    } catch (error) {
      parkedAgents.restore(taken.parked)
      return json({ error: error instanceof Error ? error.message : "could not start" }, 502)
    }
  }
  if (action === undefined && request.method === "DELETE") {
    return parkedAgents.forget(id) ? json({ ok: true }) : json({ error: "not found" }, 404)
  }
  return json({ error: "not found" }, 404)
}

// Parks an agent: what it was is recorded first, then its terminal ends. Its
// checkout stays, since the conversation and the work are both in it.
async function parkTerminal(request: Request): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { terminal?: unknown }
  const terminal = fleet.snapshot().terminals.find((one) => one.address === body.terminal)
  if (!terminal?.live) return json({ error: "no such terminal" }, 404)
  if (terminal.status?.state === "working") {
    return json({ error: "it is working; park it when it stops" }, 409)
  }
  const parked = parkedAgents.park(terminal)
  if (!parked) return json({ error: "only an agent lasso started can be parked" }, 400)
  try {
    await call("terminal.kill", { terminal: terminal.address })
    await call("terminal.rm", { terminal: terminal.address }).catch(() => undefined)
    return json({ parked })
  } catch (error) {
    parkedAgents.forget(parked.id)
    return json({ error: error instanceof Error ? error.message : "could not park" }, 502)
  }
}

const bots = new Bots(store, {
  connected: () => fleet.client() !== undefined,
  fleet: () => fleet.snapshot(),
  run: runProgram,
  kill: async (terminal) => {
    await call("terminal.kill", { terminal })
    // Nobody reads a stopped bot's finished record, and they would pile up.
    await call("terminal.rm", { terminal }).catch(() => undefined)
  },
  read: async (terminal) =>
    (await call<{ text?: string }>("terminal.read", { terminal })).text ?? "",
  keys: async (terminal, keys) => {
    await call("terminal.keys", { terminal, keys })
  },
  sandbox: (bot) => ensureSandbox({ name: bot.name, folder: bot.folder, forwards: bot.forwards }),
  mod: async (bot) => {
    // A release keeps the mod beside the binary; a checkout has it in mod/.
    const installed = process.env.LASSO_MOD_DIR ?? join(import.meta.dir, "../../../mod")
    const there = await stat(join(installed, ".claude-plugin", "plugin.json")).catch(() => null)
    if (!there) return null
    if (!bot.sandbox) return bot.machine === null ? installed : null
    // A sandbox sees only the bot's folder, so the mod travels in it.
    await cp(installed, join(bot.folder, ".lasso", "mod"), { recursive: true, force: true })
    return "/home/dev/bot/.lasso/mod"
  },
  resolve: resolveEnv,
})
// The supervisor: every five seconds, start whatever should be running.
setInterval(() => void bots.tick(), 5000)

/**
 * `parley-relay`, which a bot's `.mcp.json` runs: `LASSO_RELAY`, else beside a
 * release binary, else what `mise run build` left in this checkout's `dist/`.
 */
const relayPath = (): string => {
  if (process.env.LASSO_RELAY) return process.env.LASSO_RELAY
  const beside = join(dirname(process.execPath), "parley-relay")
  return existsSync(beside) ? beside : join(import.meta.dir, "../../../dist/parley-relay")
}

// What connecting a bot needs, read when it is asked for: parley's inbox,
// made here, and where the bot's relay reaches this lasso; gate's admin API
// and token, and where a bot's own session reaches gate.
async function provisionSettings(): Promise<ProvisionSettings> {
  const env = process.env
  const relay = relayPath()
  if (!existsSync(relay)) {
    throw new ProvisionError(
      `no parley-relay at ${relay}: build it (mise run build) or set LASSO_RELAY`,
    )
  }
  const settings: { parley: ProvisionSettings["parley"]; gate?: ProvisionSettings["gate"] } = {
    parley: {
      inbox: (name, keep) => parley.inbox(name, keep),
      url: `http://127.0.0.1:${server.port}`,
      sandboxUrl: botsServer ? `http://127.0.0.1:${botsServer.port}` : undefined,
      relay,
    },
  }
  const gate = doors.find((door) => door.prefix === "/api/gate")
  if (gate && env.LASSO_GATE_MCP_URL) {
    settings.gate = {
      admin: gate.base,
      token: await resolveRef(gate.token),
      url: env.LASSO_GATE_MCP_URL,
    }
  }
  return settings
}

async function botRoutes(request: Request, path: string): Promise<Response> {
  try {
    const [name, action] = path.split("/").filter((part) => part !== "")
    if (name !== undefined && action === "connect" && request.method === "POST") {
      const bot = bots.list().find((one) => one.name === name)
      if (!bot) return json({ error: "no such bot" }, 404)
      const connected = await connectBot(bot, await provisionSettings())
      // Its channel is now parley's, and a sandbox must reach what was connected.
      const { held: _held, terminal: _terminal, status: _status, ...spec } = bot
      const saved = bots.save({
        ...spec,
        channel: connected.parley ? "parley" : spec.channel,
        forwards: [...new Set([...spec.forwards, ...(spec.sandbox ? connected.forwards : [])])],
      })
      return json({ bot: saved, connected: { parley: connected.parley, gate: connected.gate } })
    }
    if (name === undefined) {
      if (request.method === "GET") return json({ bots: bots.list() })
      if (request.method === "POST") return json({ bot: bots.save(await request.json()) })
    } else if (action === undefined && request.method === "DELETE") {
      await bots.remove(name)
      return json({ ok: true })
    } else if (action === "start" && request.method === "POST") {
      return json({ terminal: await bots.start(name) })
    } else if (action === "stop" && request.method === "POST") {
      await bots.stop(name)
      return json({ ok: true })
    }
    return json({ error: "not found" }, 404)
  } catch (error) {
    if (error instanceof BotError) return json({ error: error.message }, error.status)
    if (error instanceof ProvisionError) return json({ error: error.message }, 502)
    return json({ error: error instanceof Error ? error.message : "failed" }, 502)
  }
}

async function machineRoutes(request: Request, path: string): Promise<Response> {
  try {
    const name = path.split("/").find((part) => part !== "")
    if (name === undefined && request.method === "GET") {
      const listed = await call<{ machines: Array<Record<string, unknown>> }>("machine.list", {})
      return json({
        machines: listed.machines.map((machine) => ({
          name: String(machine.name),
          state: String(machine.state ?? ""),
          target: String(machine.target ?? ""),
          via: machine.via === true,
          temporary: machine.temporary === true,
        })),
      })
    }
    if (name === undefined && request.method === "POST") {
      const body = (await request.json()) as { target?: unknown; name?: unknown }
      const target = typeof body.target === "string" ? body.target.trim() : ""
      // An ssh target only: a letter-led host or user@host, never an option
      // and never a command. A machine reached through a command is lasso's to
      // make, as a bot's sandbox is.
      if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,252}$/.test(target)) {
        return json({ error: "a target is an ssh host or user@host" }, 400)
      }
      const params: Record<string, unknown> = { target }
      if (typeof body.name === "string" && body.name !== "") params.name = body.name
      return json({ machine: await call("machine.add", params) })
    }
    if (name !== undefined && request.method === "DELETE") {
      await call("machine.rm", { machine: name })
      return json({ ok: true })
    }
    return json({ error: "not found" }, 404)
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "failed" }, 502)
  }
}

// Starts Claude Code in a terminal of its own. The label is what marks the
// terminal as lasso's, so lasso may size it and tidy it up later.
async function startAgent(request: Request): Promise<Response> {
  let body: Partial<StartAgent>
  try {
    body = await request.json()
  } catch {
    return json({ error: "expected JSON" }, 400)
  }
  const cwd = typeof body.cwd === "string" ? body.cwd.trim() : ""
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : ""
  if (!isAbsolute(cwd)) return json({ error: "the folder must be an absolute path" }, 400)
  if (prompt === "") return json({ error: "the prompt is empty" }, 400)
  const hc = fleet.client()
  if (!hc) return json({ error: "herdr-core is not connected" }, 503)
  const kind = body.checkout === "worktree" ? "worktree" : "none"
  try {
    const checkout = await createCheckout(kind, cwd, checkoutName(prompt))
    const labels: Record<string, string> = {
      "lasso.kind": "agent",
      "lasso.project": basename(checkout.repo),
      "lasso.repo": checkout.repo,
    }
    if (checkout.kind === "worktree") {
      labels["lasso.checkout"] = checkout.path
      if (checkout.branch) labels["lasso.branch"] = checkout.branch
    }
    const ran = await runProgram({
      argv: ["claude", prompt],
      cwd: checkout.path,
      labels,
    })
    return json({ address: ran.address ?? null, checkout: checkout.path })
  } catch (error) {
    const status = error instanceof CheckoutError ? 400 : 502
    return json({ error: error instanceof Error ? error.message : "could not start" }, status)
  }
}

// Presses an option's number key in a question dialog, and only while the
// terminal is still blocked on the very question the card showed.
async function answerQuestion(request: Request): Promise<Response> {
  let body: Partial<AnswerQuestion>
  try {
    body = await request.json()
  } catch {
    return json({ error: "expected JSON" }, 400)
  }
  const choice = Number(body.choice)
  if (!Number.isInteger(choice) || choice < 1 || choice > 9) {
    return json({ error: "no such option" }, 400)
  }
  const terminal = fleet.snapshot().terminals.find((one) => one.address === body.terminal)
  const status = terminal?.status
  if (
    !terminal?.live ||
    status?.state !== "blocked" ||
    status.kind !== "question" ||
    status.msg !== body.expect
  ) {
    return json({ error: "that question is no longer on screen" }, 409)
  }
  const hc = fleet.client()
  if (!hc) return json({ error: "herdr-core is not connected" }, 503)
  try {
    await hc.call("terminal.keys", { terminal: terminal.address, keys: [String(choice)] })
    return json({ ok: true })
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "could not answer" }, 502)
  }
}

// Claude Code asks whether to trust a folder it has not run in before, with
// "No, exit" selected. Down then Enter picks "Yes, I trust this folder", and
// only while the terminal is blocked on exactly that dialog.
const trustMessage = "trust this folder"

async function trustFolder(address: string): Promise<{ ok: boolean; error?: string }> {
  const terminal = fleet.snapshot().terminals.find((one) => one.address === address)
  const status = terminal?.status
  if (!terminal?.live || status?.state !== "blocked" || status.msg !== trustMessage) {
    return { ok: false, error: "that dialog is no longer on screen" }
  }
  const hc = fleet.client()
  if (!hc) return { ok: false, error: "herdr-core is not connected" }
  try {
    await hc.call("terminal.keys", { terminal: address, keys: ["down", "enter"] })
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "could not answer" }
  }
}

// A worktree lasso made is a copy of a repository the person chose to start an
// agent on, so lasso answers the trust dialog there itself, once per terminal.
// In any other folder the dialog waits for the person.
const trustTries = new Map<string, number>()
fleet.watch((current) => {
  for (const terminal of current.terminals) {
    const tries = trustTries.get(terminal.address) ?? 0
    if (
      terminal.live &&
      terminal.status?.state === "blocked" &&
      terminal.status.msg === trustMessage &&
      terminal.labels["lasso.checkout"] !== undefined &&
      terminal.cwd === terminal.labels["lasso.checkout"] &&
      tries < 3
    ) {
      trustTries.set(terminal.address, tries + 1)
      // The dialog is reported a moment before it takes keys, and a key sent
      // too early is lost, so wait, and look again in case it was.
      setTimeout(() => void trustFolder(terminal.address), 600)
      setTimeout(() => {
        const still = fleet.snapshot().terminals.find((one) => one.address === terminal.address)
        if (still?.status?.msg === trustMessage) void trustFolder(terminal.address)
      }, 3000)
    }
  }
})

// Ends a terminal's program and removes its record. A terminal that has
// already finished is only removed.
async function closeTerminal(request: Request): Promise<Response> {
  let body: { terminal?: unknown }
  try {
    body = await request.json()
  } catch {
    return json({ error: "expected JSON" }, 400)
  }
  const terminal = fleet.snapshot().terminals.find((one) => one.address === body.terminal)
  if (!terminal) return json({ error: "no such terminal" }, 404)
  const hc = fleet.client()
  if (!hc) return json({ error: "herdr-core is not connected" }, 503)
  try {
    if (terminal.live) await hc.call("terminal.kill", { terminal: terminal.address })
    await hc.call("terminal.rm", { terminal: terminal.address }).catch(() => undefined)
    // Its worktree goes with it only when nothing would be lost; otherwise it
    // stays and the answer says what it still holds.
    const path = terminal.labels["lasso.checkout"]
    const repo = terminal.labels["lasso.repo"]
    if (!path || !repo) return json({ ok: true })
    const checkout = await removeCheckout({
      path,
      repo,
      branch: terminal.labels["lasso.branch"] ?? null,
    }).catch((error: unknown) => ({
      removed: false,
      reason: error instanceof Error ? error.message : "could not check the checkout",
    }))
    return json({ ok: true, checkout: { path, ...checkout } })
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "could not close" }, 502)
  }
}

// The MCP tools go through the same handlers the UI's routes do, so an agent
// started by a bot is started exactly as one the person starts.
const through = async (
  handler: (request: Request) => Promise<Response>,
  body: unknown,
): Promise<Record<string, unknown>> => {
  const answer = await handler(
    new Request("http://lasso.internal/", { method: "POST", body: JSON.stringify(body) }),
  )
  const parsed = (await answer.json()) as Record<string, unknown>
  if (!answer.ok) throw new Error(String(parsed.error ?? `failed (${answer.status})`))
  return parsed
}

const mcpTools = agentTools({
  list: () =>
    fleet
      .snapshot()
      .terminals.filter((terminal) => terminal.live)
      .map((terminal) => ({
        address: terminal.address,
        kind: terminal.labels["lasso.kind"] ?? "terminal",
        project: terminal.labels["lasso.project"] ?? null,
        bot: terminal.labels["lasso.bot"] ?? null,
        title: terminal.name ?? terminal.title,
        cwd: terminal.cwd,
        program: terminal.program,
        status: terminal.status?.state ?? null,
        waiting_on: terminal.status?.kind ?? null,
        summary: terminal.status?.msg ?? null,
      })),
  projects: () => listProjects(),
  create: async (input) => {
    const made = await through(startAgent, input)
    return { address: (made.address as string | null) ?? null, checkout: String(made.checkout) }
  },
  send: async (terminal, message) => {
    const sent = await call<{ status?: string }>("terminal.send", { terminal, text: message })
    return `sent; the agent is ${sent.status ?? "working"}`
  },
  read: async (terminal, lines) =>
    (await call<{ text?: string }>("terminal.read", { terminal, lines })).text ?? "",
  wait: async (terminal, seconds) => {
    const deadline = Date.now() + seconds * 1000
    const find = () => fleet.snapshot().terminals.find((one) => one.address === terminal)
    for (;;) {
      const left = Math.max(1, Math.ceil((deadline - Date.now()) / 1000))
      const waited = await call<{ status?: string; reason?: string }>("terminal.wait", {
        terminal,
        timeout: left,
      })
      const now = find()
      const status = waited.status ?? now?.status?.state ?? null
      // A new agent is idle before its first turn starts: that is not the
      // stop the caller is waiting for.
      const notStarted = (status === "idle" || status === null) && (now?.turn ?? 0) === 0
      if (!notStarted || !now?.live || Date.now() + 2000 >= deadline) {
        return JSON.stringify({
          status,
          reason: waited.reason ?? null,
          summary: now?.status?.msg ?? null,
        })
      }
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  },
  close: async (terminal) => JSON.stringify(await through(closeTerminal, { terminal })),
})

function onViewerMessage(viewer: Viewer, message: string | Buffer): void {
  const { hc, channel } = viewer
  if (!hc || channel === undefined) {
    viewer.early.push(message)
    return
  }
  if (typeof message !== "string") {
    if (!viewer.observe) hc.send(channel, 0, message)
    return
  }
  let control: TerminalControl
  try {
    control = JSON.parse(message)
  } catch {
    return
  }
  if (viewer.observe) return
  if (control.type === "resize") hc.resize(channel, control.cols, control.rows)
  else if (control.type === "focus") hc.focus(channel, control.focused)
}

// A listener's role decides whom it trusts. `local` trusts whoever can reach
// loopback, as a terminal multiplexer does. `access` is what a tunnel points
// at: every request there must carry an assertion Cloudflare Access signed.
// `bots` is the one port forwarded into bots' sandboxes: it serves only what
// a bot reaches with its own token (parley's relay wire, its MCP, its API and
// jobs' webhooks), so a sandboxed bot never reaches the rest of lasso.
// The role comes from the socket a request arrived on, never from a header.
type Role = "local" | "access" | "bots"
const access = accessFromEnv(process.env)
const doors = upstreamsFromEnv(process.env)

const listen = (role: Role, hostname: string, listenPort: number) =>
  Bun.serve<Viewer>({
    hostname,
    port: listenPort,
    // Streams and terminal sockets stay open for hours and may say nothing
    // for a while; Bun's default closes a response after ten idle seconds.
    idleTimeout: 0,
    async fetch(request, bunServer) {
      const refusal = refuse(request, role === "local")
      if (refusal) return refusal
      if (request.headers.get("accept")?.includes("text/event-stream")) {
        bunServer.timeout(request, 0)
      }
      if (role === "access") {
        const caller = await access?.verify(request.headers.get(accessHeader))
        if (!caller) return new Response("forbidden", { status: 403 })
      }
      const url = new URL(request.url)
      // What a bot reaches with its own token, on this machine's listeners.
      if (role !== "access") {
        const forBot = parley.serveBot(request, url)
        if (forBot) return forBot
      }
      if (role === "bots") return new Response("not found", { status: 404 })
      // Parley's People API, as lasso's administrator: whoever this listener admits.
      if (url.pathname === "/api/parley" || url.pathname.startsWith("/api/parley/")) {
        return parley.serveAdmin(request, url.pathname.slice("/api/parley".length))
      }

      if (url.pathname === "/ws/term") {
        const terminal = url.searchParams.get("t")
        if (!terminal) return new Response("no terminal", { status: 400 })
        const data: Viewer = {
          terminal,
          cols: Number(url.searchParams.get("cols") ?? 80),
          rows: Number(url.searchParams.get("rows") ?? 24),
          observe: url.searchParams.get("observe") === "1",
          early: [],
        }
        if (bunServer.upgrade(request, { data })) return undefined as unknown as Response
        return new Response("expected a websocket", { status: 400 })
      }
      if (url.pathname === "/api/fleet") {
        if (request.headers.get("accept")?.includes("text/event-stream")) {
          return fleetStream(request)
        }
        return json(fleet.snapshot())
      }
      if (url.pathname === "/api/agents" && request.method === "POST") {
        return startAgent(request)
      }
      // The model gateway: a session's requests for a model that is not
      // Anthropic's. Local only, like every door that spends a provider's key.
      if (url.pathname.startsWith("/llm/")) {
        return role === "local"
          ? serveLlm(request, url.pathname.slice(4), { db: store })
          : new Response("not found", { status: 404 })
      }
      if (url.pathname === "/api/providers") {
        try {
          if (request.method === "GET") return json({ providers: listProviders(store) })
          if (request.method === "PUT") {
            const body = (await request.json()) as { providers?: unknown }
            return json({ providers: saveProviders(store, body.providers ?? body) })
          }
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : "could not save" }, 400)
        }
      }
      // For agents, on the local listener only: a bot reaches it through gate,
      // which decides which bot may use which tool.
      if (url.pathname === "/mcp") {
        return role === "local"
          ? serveMcp(request, mcpTools)
          : new Response("not found", { status: 404 })
      }
      const passed = await passThrough(request, doors)
      if (passed) return passed
      if (url.pathname === "/api/bots" || url.pathname.startsWith("/api/bots/")) {
        return botRoutes(request, url.pathname.slice("/api/bots".length))
      }
      if (url.pathname === "/api/machines" || url.pathname.startsWith("/api/machines/")) {
        return machineRoutes(request, url.pathname.slice("/api/machines".length))
      }
      if (url.pathname === "/api/changes" && request.method === "GET") {
        const address = url.searchParams.get("t") ?? ""
        const terminal = fleet.snapshot().terminals.find((one) => one.address === address)
        if (!terminal?.cwd) return json({ error: "no such terminal" }, 404)
        try {
          return json(
            await readChanges(
              async (params) => {
                // herdr-core answers what a command wrote as base64.
                const ran = await call<{
                  code: number | null
                  stdout: string
                  truncated?: boolean
                }>("machine.exec", { ...params, timeout: 20 })
                return { ...ran, stdout: Buffer.from(ran.stdout, "base64").toString("utf8") }
              },
              terminal.address,
              terminal.cwd,
            ),
          )
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : "failed" }, 502)
        }
      }
      if (url.pathname === "/api/parked" || url.pathname.startsWith("/api/parked/")) {
        return parkedRoutes(request, url.pathname.slice("/api/parked".length))
      }
      if (url.pathname === "/api/terminals/park" && request.method === "POST") {
        return parkTerminal(request)
      }
      if (url.pathname === "/api/seen") {
        if (request.method === "GET") return json({ seen: seen.all() })
        if (request.method === "POST") {
          const body = (await request.json().catch(() => ({}))) as {
            terminal?: unknown
            turn?: unknown
          }
          const turn = Number(body.turn)
          if (typeof body.terminal !== "string" || !Number.isInteger(turn)) {
            return json({ error: "expected {terminal, turn}" }, 400)
          }
          const live = new Set(fleet.snapshot().terminals.map((one) => one.address))
          return json({ seen: seen.mark(body.terminal, turn, live) })
        }
      }
      if (url.pathname === "/api/models") {
        try {
          if (request.method === "GET") return json(validateModels(await readModels()))
          if (request.method === "PUT") return json(await writeModels(await request.json()))
        } catch (error) {
          if (error instanceof ModelsError) return json({ error: error.message }, 400)
          return json({ error: "could not read or write the model settings" }, 500)
        }
      }
      if (url.pathname === "/api/projects" && request.method === "GET") {
        return json({ projects: await listProjects() })
      }
      if (url.pathname === "/api/terminals/close" && request.method === "POST") {
        return closeTerminal(request)
      }
      if (url.pathname === "/api/trust" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { terminal?: unknown }
        const answer = await trustFolder(String(body.terminal ?? ""))
        return json(answer, answer.ok ? 200 : 409)
      }
      if (url.pathname === "/api/answer" && request.method === "POST") {
        return answerQuestion(request)
      }
      if (url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404)
      return staticFile(url.pathname)
    },
    websocket: {
      async open(ws) {
        const viewer = ws.data
        const hc = fleet.client()
        const closed = (reason: string) => {
          const notice: TerminalNotice = { type: "closed", reason }
          ws.send(JSON.stringify(notice))
          ws.close()
        }
        if (!hc) return closed("herdr-core is not connected")
        try {
          const attached = await hc.call<{ channel: number }>("terminal.attach", {
            terminal: viewer.terminal,
            cols: viewer.cols,
            rows: viewer.rows,
            observe: viewer.observe,
            history: 2000,
          })
          if (ws.readyState !== 1) {
            hc.close(attached.channel)
            return
          }
          viewer.hc = hc
          viewer.channel = attached.channel
          hc.open(attached.channel, {
            onData: (bytes) => {
              ws.send(bytes)
              hc.credit(attached.channel, bytes.byteLength)
            },
            onClose: (reason) => {
              viewer.channel = undefined
              const why = (reason as { reason?: string } | undefined)?.reason ?? "closed"
              if (ws.readyState === 1) closed(why)
            },
          })
          for (const message of viewer.early.splice(0)) onViewerMessage(viewer, message)
        } catch (error) {
          closed(error instanceof Error ? error.message : "attach failed")
        }
      },
      message(ws, message) {
        onViewerMessage(ws.data, message)
      },
      close(ws) {
        const { hc, channel } = ws.data
        if (hc && channel !== undefined) hc.close(channel)
      },
    },
  })

const loopback = (address: string): { hostname: string; port: number } => {
  const [hostname, portText] = address.includes(":") ? address.split(":") : ["127.0.0.1", address]
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(`lasso listens on loopback only, not ${hostname}`)
  }
  return { hostname: "127.0.0.1", port: Number(portText) }
}

const server = listen("local", "127.0.0.1", port)
console.log(`lasso listening on http://${server.hostname}:${server.port}`)

const botsAddress = process.env.LASSO_LISTEN_BOTS
const botsServer = botsAddress
  ? listen("bots", loopback(botsAddress).hostname, loopback(botsAddress).port)
  : undefined
if (botsServer) {
  console.log(`lasso listening for bots on http://${botsServer.hostname}:${botsServer.port}`)
}

const accessAddress = process.env.LASSO_LISTEN_ACCESS
if (accessAddress) {
  if (!access) {
    throw new Error("LASSO_LISTEN_ACCESS needs LASSO_ACCESS_TEAM and LASSO_ACCESS_AUD")
  }
  const at = loopback(accessAddress)
  const behindAccess = listen("access", at.hostname, at.port)
  console.log(
    `lasso listening for Cloudflare Access on http://${behindAccess.hostname}:${behindAccess.port}`,
  )
}
