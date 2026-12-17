// The synthetic lasso behind the public demo: an in-memory stand-in for the
// server, installed over fetch, EventSource and WebSocket before the app
// mounts. Every read is answered from synthetic state, every write changes it
// and pushes the same events a real lasso would, and nothing leaves the page.
import type { Bot, Fleet, Parked, Terminal } from "@lasso/protocol"
import type { Ask, Job } from "../domain/chat.ts"
import { buildDemo, type DemoSession, type Json } from "./data.ts"

type Reply = { readonly status: number; readonly body: unknown }
type Handler = (method: string, path: string, query: URLSearchParams, body: unknown) => Reply

/** The demo's state lives in memory and is written to, so its types drop Effect's readonly. */
type Writable<T> = { -readonly [K in keyof T]: T[K] }
type DemoTerminal = Writable<Terminal>
type DemoBot = Writable<Bot>
type DemoParked = Writable<Parked>
type DemoAsk = Writable<Ask>
type DemoJob = Writable<Job>
interface DemoFleet {
  core: string
  connected: boolean
  terminals: Array<DemoTerminal>
}

const ok = (body: unknown = {}): Reply => ({ status: 200, body })
const absent = (): Reply => ({ status: 404, body: { error: "not available in the demo" } })
const json = (status: number, body: unknown): Reply => ({ status, body })

const text = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback

const iso = (ms: number) => new Date(ms).toISOString()
const minute = 60_000

const firstLine = (value: string): string =>
  value
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? ""

const restOfPath = (path: string, prefix: string): string =>
  decodeURIComponent(path.slice(prefix.length))

const titleFrom = (prompt: string): string => {
  const line = firstLine(prompt)
  return line.length > 56 ? `${line.slice(0, 55)}…` : line || "New agent"
}

const slug = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "agent"

/** One assistant turn for a message the person just sent. */
const replyTo = (message: string): Array<Json> => {
  const clean = message.trim().replace(/\s+/g, " ")
  const short = clean.length > 72 ? `${clean.slice(0, 71)}…` : clean
  const now = Date.now()
  const id = `reply-${now}`
  return [
    {
      type: "assistant",
      timestamp: iso(now),
      uuid: id,
      message: {
        id,
        role: "assistant",
        content: [
          { type: "thinking", thinking: `Working out how to handle: ${short}` },
          { type: "text", text: `On it — I'll take care of “${short}” and report back.` },
          {
            type: "tool_use",
            id: `${id}-call`,
            name: "Bash",
            input: { command: "git status --short" },
          },
        ],
      },
    },
    {
      type: "user",
      timestamp: iso(now + 1),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: `${id}-call`,
            content: " M src/middleware.ts",
          },
        ],
      },
    },
    {
      type: "assistant",
      timestamp: iso(now + 2),
      uuid: `${id}-done`,
      message: {
        id: `${id}-done`,
        role: "assistant",
        content: [{ type: "text", text: "Done. The change is in place and the checks pass." }],
      },
    },
    { type: "system", subtype: "turn_duration", timestamp: iso(now + 3) },
  ]
}

export const installDemo = (): void => {
  const demo = buildDemo()
  const state = {
    now: demo.now,
    fleet: demo.fleet as unknown as DemoFleet,
    bots: [...demo.bots] as unknown as Array<DemoBot>,
    asks: [...demo.asks] as unknown as Array<DemoAsk>,
    parked: [...demo.parked] as unknown as Array<DemoParked>,
    projects: [...demo.projects],
    machines: [...demo.machines],
    models: demo.models,
    providers: [...demo.providers],
    roots: ["/home/you/work"],
    defaults: {
      kind: "git",
      project: "portal",
      harness: "claude",
      autoTitle: true,
      projects: { portal: { base: "main", prefix: "fix/" } },
    } as Record<string, unknown>,
    appearance: demo.appearance,
    seen: { ...demo.seen },
    pins: [...demo.pins],
    changes: demo.changes,
    sessions: demo.sessions as Record<string, DemoSession>,
    uiState: {
      folded: {} as Record<string, boolean>,
      agentOrder: "priority" as "priority" | "grouped",
      agentView: {} as Record<string, "chat" | "terminal">,
      newAgentView: "chat" as "chat" | "terminal",
      panes: {} as Record<string, Record<string, unknown>>,
      draft: "",
    },
    jobs: {
      stub: [
        {
          id: "job_triage",
          bot: "stub",
          name: "Morning triage",
          message: "Check the inbox, triage anything urgent, and summarize what needs me.",
          cron: "0 8 * * 1-5",
          time_zone: "America/Los_Angeles",
          enabled: true,
          next_run: iso(demo.now + 16 * 60 * minute),
          last_run: iso(demo.now - 20 * 60 * minute),
          last_status: "done",
        },
        {
          id: "job_invoices",
          bot: "stub",
          name: "Friday invoices",
          message: "Draft this week's invoices and list anything still unpaid.",
          cron: "0 15 * * 5",
          time_zone: "America/Los_Angeles",
          enabled: true,
          next_run: iso(demo.now + 2 * 24 * 60 * minute),
          last_run: iso(demo.now - 5 * 24 * 60 * minute),
          last_status: "done",
        },
      ] as Array<Job>,
      notebook: [
        {
          id: "job_summary",
          bot: "notebook",
          name: "Weekly summary",
          message: "Collect this week's notes into a short summary for the team.",
          cron: "0 16 * * 5",
          time_zone: "America/Los_Angeles",
          enabled: true,
          next_run: iso(demo.now + 3 * 24 * 60 * minute),
          last_status: "done",
        },
      ] as Array<Job>,
    } as Record<string, Array<DemoJob>>,
    nextAddress: 20,
    nextParked: 8,
    nextAsk: 100,
  }

  const fleetSources = new Set<DemoEventSource>()
  const chatSources = new Set<DemoEventSource>()

  const terminalOf = (address: string): DemoTerminal | undefined =>
    state.fleet.terminals.find((one) => one.address === address)

  const sessionOf = (address: string): DemoSession => {
    let session = state.sessions[address]
    if (session === undefined) {
      session = { id: `demo-${Math.random().toString(36).slice(2, 8)}`, records: [] }
      state.sessions[address] = session
    }
    return session
  }

  const broadcastFleet = (): void => {
    const fleet: Fleet = {
      core: state.fleet.core,
      connected: true,
      terminals: state.fleet.terminals as Array<Terminal>,
    }
    for (const source of fleetSources) source.emit("message", JSON.stringify(fleet))
  }

  const broadcastAsk = (ask: Ask): void => {
    if (ask.bot === "") return
    for (const source of chatSources) source.emit("ask", JSON.stringify({ ask }))
  }

  const finishLater = (address: string, message: string, extra?: Array<Json>): void => {
    window.setTimeout(() => {
      const terminal = terminalOf(address)
      if (terminal === undefined) return
      const session = sessionOf(address)
      const now = Date.now()
      if (extra !== undefined) session.records.push(...extra)
      else
        session.records.push({
          type: "assistant",
          timestamp: iso(now),
          uuid: `done-${now}`,
          message: {
            id: `done-${now}`,
            role: "assistant",
            content: [{ type: "text", text: message }],
          },
        })
      terminal.status = { state: "done", kind: null, msg: message }
      terminal.statusMs = now
      terminal.turn += 1
      broadcastFleet()
    }, 1600)
  }

  const answerTerminal = (address: string, choice: number | null, words: string): Reply => {
    const terminal = terminalOf(address)
    if (terminal === undefined) return json(404, { error: "no such terminal" })
    const now = Date.now()
    terminal.status = { state: "working", kind: null, msg: "Applying your answer" }
    terminal.statusMs = now
    broadcastFleet()
    const said =
      address === "t2"
        ? choice === 1
          ? "Upgraded jose and cookie; all tests pass."
          : choice === 2
            ? "Applied the security fixes only; all tests pass."
            : choice === 3
              ? "Kept the current versions pinned."
              : "Upgraded the auth libraries; all tests pass."
        : words !== ""
          ? `Applied: ${words}`
          : "Applied your answer and continued."
    finishLater(address, said)
    return ok()
  }

  const takeQueued = (address: string, q: { id: string; text: string }): void => {
    window.setTimeout(() => {
      const terminal = terminalOf(address)
      if (terminal === undefined) return
      const remaining = terminal.queued?.filter((one) => one.id !== q.id)
      if (remaining === undefined) delete terminal.queued
      else if (remaining.length === 0) delete terminal.queued
      else terminal.queued = remaining
      const session = sessionOf(address)
      session.records.push({
        type: "user",
        timestamp: iso(Date.now()),
        message: { role: "user", content: q.text },
      })
      terminal.status = { state: "working", kind: null, msg: "Working" }
      terminal.statusMs = Date.now()
      broadcastFleet()
      window.setTimeout(() => {
        const current = terminalOf(address)
        if (current === undefined) return
        session.records.push(...replyTo(q.text))
        current.status = { state: "done", kind: null, msg: "Replied" }
        current.statusMs = Date.now()
        current.turn += 1
        broadcastFleet()
      }, 1600)
    }, 1400)
  }

  const answerAsk = (id: string, answer: { choice?: string; other?: string }): Reply => {
    const index = state.asks.findIndex((one) => one.id === id)
    const ask = index === -1 ? undefined : state.asks[index]
    if (ask === undefined) return json(404, { error: "no such ask" })
    const now = Date.now()
    const option = ask.options.find((one) => one.id === answer.choice)
    const answered: DemoAsk = {
      ...ask,
      state: "answered",
      revision: ask.revision + 1,
      closed_at: iso(now),
      updated_at: iso(now),
      resolved_at: iso(now),
      ...(option !== undefined
        ? { answer: { choice: option.id, label: option.label } }
        : { answer: { other: answer.other ?? "" } }),
    }
    state.asks[index] = answered
    broadcastAsk(answered)
    const bot = state.bots.find((one) => one.name === ask.bot)
    const botTerminal = bot?.terminal
    if (botTerminal !== null && botTerminal !== undefined) {
      const said =
        ask.id === "ask_invoice"
          ? option?.id === "send"
            ? "Sent Acme's $4,800 invoice, net 15, due Friday."
            : option?.id === "hold"
              ? "Held the Acme invoice until Monday."
              : option?.id === "split"
                ? "Split the Acme invoice into two $2,400 invoices."
                : `Noted: ${answer.other ?? "no change"}.`
          : ask.id === "ask_summary"
            ? option?.id === "post"
              ? "Posted the weekly summary to #team."
              : option?.id === "skip"
                ? "Skipped this week's summary."
                : "Left the summary in draft for your edits."
            : `Done: ${option?.label ?? answer.other ?? "answered"}.`
      const session = sessionOf(botTerminal)
      session.records.push({
        type: "assistant",
        timestamp: iso(now),
        uuid: `ask-done-${now}`,
        message: {
          id: `ask-done-${now}`,
          role: "assistant",
          content: [{ type: "text", text: said }],
        },
      })
      const terminal = terminalOf(botTerminal)
      if (terminal !== undefined) {
        terminal.status = { state: "done", kind: null, msg: said }
        terminal.statusMs = now
        terminal.turn += 1
        broadcastFleet()
      }
    }
    return ok({ ask: answered })
  }

  const dropAsk = (id: string, reopen: boolean): Reply => {
    const index = state.asks.findIndex((one) => one.id === id)
    const ask = index === -1 ? undefined : state.asks[index]
    if (ask === undefined) return json(404, { error: "no such ask" })
    const now = Date.now()
    const next: DemoAsk = reopen
      ? { ...ask, state: "open", revision: ask.revision + 1, updated_at: iso(now) }
      : {
          ...ask,
          state: "dropped",
          revision: ask.revision + 1,
          updated_at: iso(now),
          reopen_until: iso(now + 45_000),
        }
    if (reopen) {
      delete next.reopen_until
      delete next.closed_at
    }
    state.asks[index] = next
    broadcastAsk(next)
    return ok({ ask: next })
  }

  const sessionPage = (address: string, after: string): Reply => {
    const session = sessionOf(address)
    const cursor = `${session.id}:${session.records.length}`
    if (after === "") return ok({ records: session.records, cursor, older: null })
    const [sessionId, countText] = after.split(":")
    if (sessionId !== session.id) return ok({ records: session.records, cursor, older: null })
    const from = Math.max(0, Number(countText ?? 0))
    return ok({
      records: Number.isFinite(from) ? session.records.slice(from) : session.records,
      cursor,
      older: null,
    })
  }

  const handle: Handler = (method, path, query, body) => {
    const raw = (body ?? {}) as Record<string, unknown>
    const now = Date.now()

    // Plan's sample mode catches its own 404s (and its writes), so the demo
    // hands it the same "not here" a dev server without Plan answers.
    if (path === "/api/plan" || path.startsWith("/api/plan/") || path === "/api/duet/send")
      return absent()

    if (method === "GET") {
      if (path === "/api/seen") return ok({ seen: state.seen })
      if (path === "/api/pins") return ok({ pins: state.pins })
      if (path === "/api/bots") return ok({ bots: state.bots })
      if (path === "/api/parked") return ok({ parked: state.parked })
      if (path === "/api/projects") return ok({ projects: state.projects })
      if (path === "/api/projects/roots") return ok({ roots: state.roots })
      if (path === "/api/projects/branches")
        return ok({ current: "main", branches: ["main", "fix/login-redirect"] })
      if (path === "/api/projects/branch-status")
        return ok({ branch: "main", upstream: "origin/main", behind: 0, ahead: 0 })
      if (path === "/api/models") return ok(state.models)
      if (path === "/api/providers") return ok({ providers: state.providers })
      if (path === "/api/machines") return ok({ machines: state.machines })
      if (path === "/api/usage") return ok({ providers: demo.usage })
      if (path === "/api/calendar/next") return ok({ meeting: demo.meeting })
      if (path === "/api/calendar")
        return ok({
          url: "https://calendar.example/dav/you/primary/",
          user: "you",
          passwordSet: true,
        })
      if (path === "/api/appearance")
        return ok({
          appearance: state.appearance,
          themes: [],
          themesDir: "~/.config/lasso/themes",
          themeProblems: [],
        })
      if (path === "/api/ui-state")
        return ok({
          folded: state.uiState.folded,
          agentOrder: state.uiState.agentOrder,
          agentView: state.uiState.agentView,
          newAgentView: state.uiState.newAgentView,
          panes: state.uiState.panes,
          ...(state.uiState.draft === "" ? {} : { draft: state.uiState.draft }),
        })
      if (path === "/api/agents/defaults") return ok(state.defaults)
      if (path === "/api/harnesses")
        return ok({
          harnesses: [
            {
              id: "claude",
              label: "Claude Code",
              effortLevels: ["low", "medium", "high"],
              models: [],
              aliases: {},
            },
            {
              id: "omp",
              label: "Oh My Pi",
              effortLevels: ["low", "medium", "high"],
              models: ["anthropic/claude-sonnet-5-5", "codex/gpt-6.3-astra"],
              aliases: {},
              presets: [],
            },
          ],
        })
      if (path === "/api/omp-models")
        return ok({
          models: [
            {
              selector: "anthropic/claude-sonnet-5-5",
              name: "Claude Sonnet 5.5",
              provider: "anthropic",
              contextWindow: 200000,
            },
            {
              selector: "codex/gpt-6.3-astra",
              name: "GPT 6.3 Astra",
              provider: "codex",
              contextWindow: 400000,
            },
          ],
        })
      if (path === "/api/terminals/remote") return ok({ remote: {} })
      if (path.startsWith("/api/terminals/") && path.endsWith("/remote")) {
        return ok({ url: null })
      }
      if (path.startsWith("/api/terminals/") && path.endsWith("/transcript")) {
        const address = restOfPath(path, "/api/terminals/").slice(0, -"/transcript".length)
        return sessionPage(address, query.get("after") ?? "")
      }
      if (path.startsWith("/api/terminals/") && path.endsWith("/stream"))
        return ok({ events: [], next: 0, busy: false, error: null })
      if (path.startsWith("/api/parked/") && path.endsWith("/transcript")) {
        const id = restOfPath(path, "/api/parked/").slice(0, -"/transcript".length)
        return sessionPage(`parked:${id}`, query.get("after") ?? "")
      }
      if (path === "/api/changes") {
        const address = query.get("t") ?? ""
        return ok(
          state.changes[address] ?? {
            repository: false,
            branch: null,
            files: [],
            diff: "",
            truncated: false,
          },
        )
      }
      if (path === "/api/chat/asks") {
        const closed = query.get("state") === "closed"
        const asks = state.asks
          .filter((ask) => ask.bot !== "" && !ask.id.startsWith("aask_"))
          .filter((ask) => (closed ? ask.state !== "open" : ask.state === "open"))
          .toSorted((a, b) =>
            closed
              ? Date.parse(b.closed_at ?? b.created_at) - Date.parse(a.closed_at ?? a.created_at)
              : Date.parse(a.created_at) - Date.parse(b.created_at),
          )
        return ok({ asks })
      }
      if (path === "/api/agent-asks") {
        const closed = query.get("state") === "closed"
        const asks = state.asks
          .filter((ask) => ask.id.startsWith("aask_"))
          .filter((ask) => (closed ? ask.state !== "open" : ask.state === "open"))
        return ok({ asks })
      }
      if (path === "/api/chat/bots") {
        return ok({
          bots: state.bots.map((bot) => ({
            name: bot.name,
            connected: bot.terminal !== null,
            ...(bot.terminal !== null ? { last_seen_at: iso(now) } : {}),
          })),
        })
      }
      if (path.startsWith("/api/chat/bots/") && path.endsWith("/jobs")) {
        const bot = restOfPath(path, "/api/chat/bots/").slice(0, -"/jobs".length)
        return ok({ jobs: state.jobs[bot] ?? [] })
      }
      if (path === "/api/docs") return ok({ docs: [] })
      if (path === "/api/library/pages") return ok({ pages: [] })
      if (path === "/api/browsers") return ok({ browsers: [] })
      if (path === "/api/fallbacks")
        return ok({
          policy: {
            triggers: {
              rateLimit: true,
              usageLimit: true,
              overloaded: true,
              stalled: true,
              authRefused: true,
              refusal: true,
            },
            retries: 1,
            afterwards: "return",
            restMinutes: 5,
          },
          chains: {},
          rests: {},
          recent: [],
        })
      if (path === "/api/profiles") return ok({ profiles: [] })
      if (path === "/api/subagents")
        return ok({
          subagents: [
            {
              name: "scout",
              model: "anthropic/claude-sonnet-5-5",
              description: "Searches the repository and reports what it found.",
            },
            {
              name: "reviewer",
              model: "anthropic/claude-opus-5-5",
              description: "Reviews a diff for bugs and cases the tests miss.",
            },
          ],
          providers: ["anthropic", "codex"],
        })
      if (path === "/api/claude-api")
        return ok({ key: "", adminKey: "", grantUsd: 200, cycleDay: 3 })
      if (path === "/api/naming")
        return ok({ llm: null, fallback: "claude", agents: true, terminals: true })
      if (path === "/api/push") return ok({ key: false, devices: [] })
      if (path === "/api/alerts")
        return ok({
          settings: {
            enabled: true,
            push: true,
            channels: [],
            down_after: 120,
            up_after: 60,
            remind_every: 3600,
            remind_max: 3,
            handle_within: 3600,
            link_base: "https://lasso.example",
          },
          deliveries: [],
        })
      if (path === "/api/alerts/channels") return ok({ channels: [], kinds: [] })
      if (path === "/api/claude-updates")
        return ok({
          updates: {
            enabled: true,
            time: "04:00",
            timezone: "America/Los_Angeles",
            nextRun: iso(now + 9 * 60 * minute),
            inWindow: false,
            windowMinutes: 60,
            latest: "2.1.0",
            bots: [],
          },
        })
      if (path === "/api/server-settings")
        return ok({
          settings: [],
          accessListener: {
            address: null,
            listening: false,
            from: null,
            problem: "No Access listener in the demo",
          },
          process: [
            { name: "port", value: "8390" },
            { name: "state", value: "/home/you/.local/state/lasso" },
          ],
        })
      if (path === "/api/gateway") return ok({ servers: [], skills: [], grants: [], settings: {} })
      if (path === "/api/gateway/grants") return ok({ grants: [] })
      if (path === "/api/network-secrets") return ok({ rules: [], tap: { up: false, hosts: [] } })
      if (path === "/api/shares") return ok({ all: [], accounts: [], local: true, hosts: [] })
      if (path.startsWith("/api/bots/") && path.endsWith("/env")) return ok({ env: [] })
      return absent()
    }

    if (method === "POST") {
      if (path === "/api/seen") {
        const terminal = text(raw.terminal)
        state.seen[terminal] = num(raw.turn)
        return ok({ seen: state.seen })
      }
      if (path === "/api/pins") {
        const key = text(raw.terminal)
        const pinned = raw.pinned === true
        state.pins = pinned
          ? [...state.pins.filter((one) => one !== key), key]
          : state.pins.filter((one) => one !== key)
        return ok({ pins: state.pins })
      }
      if (path === "/api/pins/bot") {
        const key = `bot:${text(raw.name)}`
        const pinned = raw.pinned === true
        state.pins = pinned
          ? [...state.pins.filter((one) => one !== key), key]
          : state.pins.filter((one) => one !== key)
        return ok({ pins: state.pins })
      }
      if (path === "/api/answer" || path === "/api/answers") {
        const terminal = text(raw.terminal)
        const choice = raw.choice === undefined ? null : num(raw.choice)
        return answerTerminal(terminal, choice, text(raw.text))
      }
      if (path === "/api/permission") {
        const terminal = text(raw.terminal)
        return answerTerminal(terminal, null, raw.allow === true ? "Allowed" : "Denied")
      }
      if (path === "/api/dialog-key" || path === "/api/trust") {
        return answerTerminal(text(raw.terminal), null, "")
      }
      if (path.startsWith("/api/terminals/") && path.endsWith("/send")) {
        const address = restOfPath(path, "/api/terminals/").slice(0, -"/send".length)
        const terminal = terminalOf(address)
        if (terminal === undefined) return json(404, { error: "no such terminal" })
        const words = text(raw.text)
        const session = sessionOf(address)
        session.records.push({
          type: "user",
          timestamp: iso(Date.now()),
          message: { role: "user", content: words },
        })
        terminal.status = { state: "working", kind: null, msg: "Working" }
        terminal.statusMs = Date.now()
        broadcastFleet()
        const reply = replyTo(words)
        window.setTimeout(() => {
          const current = terminalOf(address)
          if (current === undefined) return
          sessionOf(address).records.push(...reply)
          current.status = { state: "done", kind: null, msg: "Replied" }
          current.statusMs = Date.now()
          current.turn += 1
          broadcastFleet()
        }, 1300)
        return ok({ ok: true, started: true })
      }
      if (path.startsWith("/api/terminals/") && path.endsWith("/queue")) {
        const address = restOfPath(path, "/api/terminals/").slice(0, -"/queue".length)
        const terminal = terminalOf(address)
        if (terminal === undefined) return json(404, { error: "no such terminal" })
        const item = { id: `q-${Date.now()}`, text: text(raw.text), at: Date.now() }
        terminal.queued = [...(terminal.queued ?? []), item]
        broadcastFleet()
        takeQueued(address, item)
        return ok({ ok: true })
      }
      if (path.startsWith("/api/terminals/") && path.endsWith("/interrupt")) {
        const address = restOfPath(path, "/api/terminals/").slice(0, -"/interrupt".length)
        const terminal = terminalOf(address)
        if (terminal === undefined) return json(404, { error: "no such terminal" })
        terminal.status = { state: "done", kind: null, msg: "Interrupted" }
        terminal.statusMs = Date.now()
        terminal.turn += 1
        broadcastFleet()
        return ok()
      }
      if (path === "/api/terminals/rename") {
        const terminal = terminalOf(text(raw.terminal))
        if (terminal === undefined) return json(404, { error: "no such terminal" })
        terminal.title = text(raw.title)
        broadcastFleet()
        return ok()
      }
      if (path === "/api/terminals/name") {
        const terminal = terminalOf(text(raw.terminal))
        if (terminal === undefined) return json(404, { error: "no such terminal" })
        terminal.title = terminal.title || "New terminal"
        broadcastFleet()
        return ok({ title: terminal.title })
      }
      if (path === "/api/terminals/close") {
        const address = text(raw.terminal)
        state.fleet.terminals = state.fleet.terminals.filter((one) => one.address !== address)
        broadcastFleet()
        return ok({ ok: true, checkout: { removed: true } })
      }
      if (path === "/api/terminals/park") {
        const address = text(raw.terminal)
        const terminal = terminalOf(address)
        if (terminal === undefined) return json(404, { error: "no such terminal" })
        const id = state.nextParked++
        const session = sessionOf(address)
        state.sessions[`parked:${id}`] = { id: session.id, records: [...session.records] }
        state.parked = [
          {
            id,
            title: terminal.title || terminal.name || terminal.address,
            cwd: terminal.cwd ?? "/home/you/work",
            machine: null,
            labels: terminal.labels,
            summary: terminal.status?.msg ?? "Archived",
            parkedMs: Date.now(),
            session: session.id,
            address: terminal.address,
            name: terminal.name,
          },
          ...state.parked,
        ]
        state.fleet.terminals = state.fleet.terminals.filter((one) => one.address !== address)
        broadcastFleet()
        return ok({ ok: true })
      }
      if (path === "/api/terminals") {
        const address = `t${state.nextAddress++}`
        const cwd = text(raw.cwd, "/home/you/work")
        const command = text(raw.command)
        const parent =
          raw.parent === null || raw.parent === undefined ? undefined : text(raw.parent)
        const project = cwd.split("/").filter(Boolean).at(-1) ?? "app"
        const terminal: Terminal = {
          address,
          name: address,
          title:
            text(raw.title) || (command === "" ? "shell" : command.split(" ")[0] || "terminal"),
          cwd,
          program: command.split(/\s+/)[0] || "bash",
          live: true,
          status: command === "" ? null : { state: "working", kind: null, msg: "Running" },
          statusMs: command === "" ? null : Date.now(),
          turn: 0,
          labels: {
            "lasso.kind": "terminal",
            "lasso.project": project,
            "lasso.by": "you",
            ...(parent === undefined ? {} : { "lasso.parent": parent }),
          },
          cols: 120,
          rows: 40,
          createdMs: Date.now(),
        }
        state.fleet.terminals = [...state.fleet.terminals, terminal]
        if (command !== "") finishLater(address, "Finished")
        broadcastFleet()
        return ok({ address })
      }
      if (path === "/api/agents") {
        const address = `t${state.nextAddress++}`
        const fork = raw.fork === true
        const parent =
          raw.parent !== undefined && raw.parent !== null ? terminalOf(text(raw.parent)) : undefined
        const cwd = text(raw.cwd, "/home/you/work/portal")
        const prompt = text(raw.prompt, fork ? "Continue from the parent session." : "")
        const title = fork
          ? `Fork of ${parent?.title ?? "agent"}`
          : text(raw.title) || titleFrom(prompt)
        const project = cwd.split("/").filter(Boolean).at(-1) ?? "app"
        const terminal: Terminal = {
          address,
          name: `${slug(title)}-${state.nextAddress}`,
          title,
          cwd,
          program: text(raw.harness) === "omp" ? "omp" : "claude",
          live: true,
          status: { state: "working", kind: null, msg: "Thinking" },
          statusMs: Date.now(),
          turn: 0,
          labels: {
            "lasso.kind": "agent",
            "lasso.project": project,
            ...(parent === undefined ? {} : { "lasso.parent": parent.address }),
            ...(raw.branch === undefined || raw.branch === null
              ? {}
              : { "lasso.branch": text(raw.branch) }),
          },
          cols: 120,
          rows: 40,
          createdMs: Date.now(),
        }
        state.fleet.terminals = [...state.fleet.terminals, terminal]
        const session = sessionOf(address)
        session.records.push({
          type: "user",
          timestamp: iso(Date.now()),
          message: { role: "user", content: prompt },
        })
        window.setTimeout(() => {
          const current = terminalOf(address)
          if (current === undefined) return
          session.records.push(...replyTo(prompt))
          current.status = { state: "done", kind: null, msg: "Replied" }
          current.statusMs = Date.now()
          current.turn += 1
          broadcastFleet()
        }, 1800)
        broadcastFleet()
        return ok({ address })
      }
      if (path === "/api/agents/resume") {
        const agent = text(raw.agent)
        const address = `t${state.nextAddress++}`
        const parked = state.parked.find((one) => one.address === agent || one.name === agent)
        const terminal: Terminal = {
          address,
          name: parked?.name ?? agent,
          title: parked?.title ?? "Resumed agent",
          cwd: parked?.cwd ?? "/home/you/work",
          program: "claude",
          live: true,
          status: { state: "working", kind: null, msg: "Resuming" },
          statusMs: Date.now(),
          turn: 0,
          labels: parked?.labels ?? { "lasso.kind": "agent", "lasso.project": "portal" },
          cols: 120,
          rows: 40,
          createdMs: Date.now(),
        }
        state.fleet.terminals = [...state.fleet.terminals, terminal]
        if (parked !== undefined) {
          state.parked = state.parked.filter((one) => one.id !== parked.id)
          const held = state.sessions[`parked:${parked.id}`]
          if (held !== undefined)
            state.sessions[address] = { id: held.id, records: [...held.records] }
        }
        broadcastFleet()
        return ok({ address })
      }
      if (path.startsWith("/api/parked/") && path.endsWith("/resume")) {
        const id = Number(restOfPath(path, "/api/parked/").slice(0, -"/resume".length))
        const parked = state.parked.find((one) => one.id === id)
        if (parked === undefined) return json(404, { error: "no such parked agent" })
        const address = `t${state.nextAddress++}`
        state.parked = state.parked.filter((one) => one.id !== id)
        const held = state.sessions[`parked:${id}`]
        if (held !== undefined)
          state.sessions[address] = { id: held.id, records: [...held.records] }
        const terminal: Terminal = {
          address,
          name: parked.name ?? address,
          title: parked.title,
          cwd: parked.cwd,
          program: "claude",
          live: true,
          status: { state: "working", kind: null, msg: "Resuming" },
          statusMs: Date.now(),
          turn: 0,
          labels: parked.labels,
          cols: 120,
          rows: 40,
          createdMs: Date.now(),
        }
        state.fleet.terminals = [...state.fleet.terminals, terminal]
        finishLater(address, "Resumed and ready")
        broadcastFleet()
        return ok({ address })
      }
      if (path.startsWith("/api/parked/") && path.endsWith("/rename")) {
        const id = Number(restOfPath(path, "/api/parked/").slice(0, -"/rename".length))
        const parked = state.parked.find((one) => one.id === id)
        if (parked === undefined) return json(404, { error: "no such parked agent" })
        parked.title = text(raw.title)
        return ok()
      }
      if (path.startsWith("/api/parked/") && path.endsWith("/name")) {
        return ok({ parked: {} })
      }
      if (path === "/api/answer-ask") return absent()
      if (path.startsWith("/api/chat/asks/") || path.startsWith("/api/agent-asks/")) {
        const rest = path.startsWith("/api/chat/asks/")
          ? path.slice("/api/chat/asks/".length)
          : path.slice("/api/agent-asks/".length)
        const [idPart, action] = rest.split("/")
        const id = decodeURIComponent(idPart ?? "")
        if (action === "answer") {
          const other = text(raw.other)
          const choice =
            raw.choice === undefined || raw.choice === null ? undefined : text(raw.choice)
          return answerAsk(id, choice === undefined ? { other } : { choice })
        }
        if (action === "drop") return dropAsk(id, false)
        if (action === "reopen") return dropAsk(id, true)
        return absent()
      }
      if (path === "/api/agent-asks/viewed") return ok()
      if (path.startsWith("/api/bots/") && path.endsWith("/start")) {
        const name = restOfPath(path, "/api/bots/").slice(0, -"/start".length)
        const bot = state.bots.find((one) => one.name === name)
        if (bot === undefined) return json(404, { error: "no such bot" })
        bot.held = false
        if (bot.terminal === null) {
          const address = `t${state.nextAddress++}`
          bot.terminal = address
          bot.status = { state: "working", kind: null, msg: "Starting" }
          state.fleet.terminals = [
            ...state.fleet.terminals,
            {
              address,
              name,
              title: name,
              cwd: bot.folder,
              program: "claude",
              live: true,
              status: { state: "working", kind: null, msg: "Starting" },
              statusMs: Date.now(),
              turn: 0,
              labels: { "lasso.kind": "bot", "lasso.bot": name },
              cols: 120,
              rows: 40,
              createdMs: Date.now(),
            },
          ]
          const session = sessionOf(address)
          if (session.records.length === 0) {
            session.records.push({
              type: "user",
              timestamp: iso(Date.now()),
              message: { role: "user", content: `Start up as ${name}.` },
            })
            session.records.push(...replyTo(`Start up as ${name}.`))
          }
        }
        broadcastFleet()
        if (bot.terminal !== null) finishLater(bot.terminal, "Ready")
        return ok()
      }
      if (path.startsWith("/api/bots/") && (path.endsWith("/stop") || path.endsWith("/restart"))) {
        const stop = path.endsWith("/stop")
        const name = restOfPath(path, "/api/bots/").slice(
          0,
          stop ? -"/stop".length : -"/restart".length,
        )
        const bot = state.bots.find((one) => one.name === name)
        if (bot === undefined) return json(404, { error: "no such bot" })
        if (stop) {
          bot.held = true
          if (bot.terminal !== null)
            state.fleet.terminals = state.fleet.terminals.filter(
              (one) => one.address !== bot.terminal,
            )
          bot.terminal = null
          bot.status = null
        }
        broadcastFleet()
        return ok()
      }
      if (path.startsWith("/api/bots/") && path.endsWith("/dismiss")) {
        const name = restOfPath(path, "/api/bots/").slice(0, -"/dismiss".length)
        const bot = state.bots.find((one) => one.name === name)
        if (bot !== undefined && bot.health !== undefined && bot.health !== null)
          bot.health = { ...bot.health, down: false, dismissed: true }
        return ok()
      }
      if (path.startsWith("/api/bots/") && path.endsWith("/connect")) {
        return ok({ connected: { chat: true, gate: false } })
      }
      if (path === "/api/bots") {
        const name = text(raw.name)
        if (name === "") return json(400, { error: "a bot needs a name" })
        const existing = state.bots.find((one) => one.name === name)
        if (existing === undefined)
          state.bots = [
            ...state.bots,
            {
              name,
              folder: text(raw.folder, `/home/you/bots/${name}`),
              machine: null,
              model: null,
              profile: null,
              channel: null,
              channels: [],
              args: [],
              ownMcpOnly: true,
              autostart: raw.autostart === true,
              held: true,
              terminal: null,
              status: null,
            },
          ]
        else existing.folder = text(raw.folder, existing.folder)
        return ok()
      }
      if (path.startsWith("/api/chat/bots/") && path.endsWith("/jobs")) {
        const bot = restOfPath(path, "/api/chat/bots/").slice(0, -"/jobs".length)
        const job: Job = {
          id: `job-${Date.now()}`,
          bot,
          name: text(raw.name, "New job"),
          message: text(raw.message),
          cron: text(raw.cron, "0 9 * * *"),
          time_zone: text(raw.time_zone, "America/Los_Angeles"),
          enabled: true,
          next_run: iso(Date.now() + 60 * minute),
        }
        state.jobs[bot] = [...(state.jobs[bot] ?? []), job]
        return ok({ job })
      }
      if (path === "/api/chat/jobs/preview") return ok({ times: [] })
      if (path.startsWith("/api/chat/jobs/") && path.endsWith("/run")) return ok()
      if (path === "/api/providers/available") {
        const model = text(raw.model)
        const available = raw.available !== false
        state.providers = state.providers.map((provider) => ({
          ...provider,
          models: provider.models.map((one) =>
            `${provider.name}/${one.id}` === model ? { ...one, available } : one,
          ),
        }))
        return ok()
      }
      if (path === "/api/providers/probe")
        return ok({ ok: true, models: ["claude-sonnet-5-5", "claude-opus-5-5"] })
      if (path.startsWith("/api/providers/") && path.endsWith("/refresh")) return ok()
      if (path === "/api/subagents/providers") return ok({ subagents: [], providers: [] })
      if (path === "/api/naming/models") return ok({ models: ["demo-model"] })
      if (path === "/api/naming/test")
        return ok({ title: "Found the login redirect bug", ms: 420, source: "claude" })
      if (path === "/api/alerts/channels/test") return ok({ ok: true })
      if (path === "/api/push/devices") return json(404, { error: "not available in the demo" })
      if (path === "/api/shares" || path === "/api/cloudflare")
        return ok({ ok: true, url: "https://share.example/demo" })
      if (path === "/api/appearance/scheme") return ok()
      if (path === "/api/agents/read") return ok()
      if (path === "/api/terminals/remote") return ok({ remote: {} })
      if (path === "/api/fallbacks") return ok(raw)
      return absent()
    }

    if (method === "PUT") {
      if (path === "/api/pins") {
        const pins = Array.isArray(raw.pins)
          ? raw.pins.filter((one): one is string => typeof one === "string")
          : []
        state.pins = [...pins]
        return ok({ pins: state.pins })
      }
      if (path === "/api/appearance") {
        if (raw.appearance !== undefined)
          state.appearance = raw.appearance as typeof state.appearance
        return ok()
      }
      if (path === "/api/models") {
        state.models = raw as unknown as typeof state.models
        return ok(state.models)
      }
      if (path === "/api/providers") {
        if (Array.isArray(raw.providers)) state.providers = raw.providers as typeof state.providers
        return ok({ providers: state.providers })
      }
      if (path === "/api/projects/roots") {
        if (Array.isArray(raw.roots))
          state.roots = raw.roots.filter((one): one is string => typeof one === "string")
        return ok({ roots: state.roots })
      }
      if (path === "/api/naming") return ok(raw)
      if (path === "/api/fallbacks") return ok(raw)
      if (path === "/api/claude-api") return ok(raw)
      if (path === "/api/server-settings" || path === "/api/server-settings/access")
        return ok({ settings: [], process: [] })
      if (path.startsWith("/api/bots/") && path.includes("/env/")) return ok()
      return absent()
    }

    if (method === "PATCH") {
      if (path === "/api/ui-state") {
        if (raw.folded !== undefined && typeof raw.folded === "object" && raw.folded !== null)
          state.uiState.folded = {
            ...state.uiState.folded,
            ...(raw.folded as Record<string, boolean>),
          }
        if (raw.agentOrder === "priority" || raw.agentOrder === "grouped")
          state.uiState.agentOrder = raw.agentOrder
        if (
          raw.agentView !== undefined &&
          typeof raw.agentView === "object" &&
          raw.agentView !== null
        )
          state.uiState.agentView = {
            ...state.uiState.agentView,
            ...(raw.agentView as Record<string, "chat" | "terminal">),
          }
        if (raw.newAgentView === "chat" || raw.newAgentView === "terminal")
          state.uiState.newAgentView = raw.newAgentView
        if (raw.draft === null) state.uiState.draft = ""
        else if (typeof raw.draft === "string") state.uiState.draft = raw.draft
        if (raw.panes !== undefined && typeof raw.panes === "object" && raw.panes !== null) {
          for (const [page, change] of Object.entries(raw.panes as Record<string, unknown>)) {
            if (change === null || typeof change !== "object") continue
            const merged: Record<string, unknown> = {}
            if (state.uiState.panes[page] !== undefined)
              Object.assign(merged, state.uiState.panes[page])
            Object.assign(merged, change)
            for (const key of Object.keys(merged)) if (merged[key] === null) delete merged[key]
            state.uiState.panes[page] = merged
          }
        }
        return ok({
          folded: state.uiState.folded,
          agentOrder: state.uiState.agentOrder,
          agentView: state.uiState.agentView,
          newAgentView: state.uiState.newAgentView,
          panes: state.uiState.panes,
          ...(state.uiState.draft === "" ? {} : { draft: state.uiState.draft }),
        })
      }
      if (path === "/api/claude-updates")
        return ok({
          updates: {
            enabled: true,
            time: "04:00",
            timezone: "America/Los_Angeles",
            nextRun: null,
            inWindow: false,
            windowMinutes: 60,
            latest: "2.1.0",
            bots: [],
          },
        })
      if (path.startsWith("/api/chat/jobs/")) {
        const id = decodeURIComponent(path.slice("/api/chat/jobs/".length))
        for (const list of Object.values(state.jobs)) {
          const job = list.find((one) => one.id === id)
          if (job !== undefined) {
            if (typeof raw.enabled === "boolean") job.enabled = raw.enabled
            if (typeof raw.name === "string") job.name = raw.name
            if (typeof raw.message === "string") job.message = raw.message
            if (typeof raw.cron === "string") job.cron = raw.cron
            return ok({ job })
          }
        }
        return json(404, { error: "no such job" })
      }
      if (path === "/api/alerts/settings" || path === "/api/alerts" || path === "/api/push/devices")
        return ok()
      return absent()
    }

    if (method === "DELETE") {
      if (path.startsWith("/api/terminals/") && path.includes("/queue/")) {
        const parts = path.split("/").filter(Boolean)
        const address = decodeURIComponent(parts[2] ?? "")
        const id = decodeURIComponent(parts[4] ?? "")
        const terminal = terminalOf(address)
        if (terminal === undefined) return json(404, { error: "no such terminal" })
        const item = terminal.queued?.find((one) => one.id === id)
        if (item === undefined) return json(409, { error: "already taken" })
        const remaining = terminal.queued?.filter((one) => one.id !== id)
        if (remaining === undefined || remaining.length === 0) delete terminal.queued
        else terminal.queued = remaining
        broadcastFleet()
        return ok({ ok: true, text: item.text })
      }
      if (path.startsWith("/api/parked/")) {
        const id = Number(restOfPath(path, "/api/parked/"))
        state.parked = state.parked.filter((one) => one.id !== id)
        return ok()
      }
      if (path.startsWith("/api/bots/")) {
        const name = restOfPath(path, "/api/bots/")
        const bot = state.bots.find((one) => one.name === name)
        if (bot === undefined) return json(404, { error: "no such bot" })
        if (bot.terminal !== null)
          state.fleet.terminals = state.fleet.terminals.filter(
            (one) => one.address !== bot.terminal,
          )
        state.bots = state.bots.filter((one) => one.name !== name)
        broadcastFleet()
        return ok()
      }
      if (path.startsWith("/api/chat/jobs/")) {
        const id = decodeURIComponent(path.slice("/api/chat/jobs/".length))
        for (const [bot, list] of Object.entries(state.jobs))
          state.jobs[bot] = list.filter((one) => one.id !== id)
        return ok()
      }
      if (path.startsWith("/api/machines/")) return ok()
      if (path.startsWith("/api/browsers/")) return ok()
      if (path.startsWith("/api/themes/")) return absent()
      if (path.startsWith("/api/subagents/")) return ok({ subagents: [], providers: [] })
      if (path.startsWith("/api/profiles/")) return ok()
      return absent()
    }

    return absent()
  }

  const realFetch = globalThis.fetch.bind(globalThis)

  const demoFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const parsed = new URL(url, window.location.origin)
    if (!parsed.pathname.startsWith("/api/")) return realFetch(input, init)
    const method = (init?.method ?? "GET").toUpperCase()
    let body: unknown
    if (typeof init?.body === "string" && init.body !== "") {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = undefined
      }
    }
    // A little delay makes the skeleton and the real answer read as a request.
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 35)
    await promise
    const reply = handle(method, parsed.pathname, parsed.searchParams, body)
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    })
  }

  class DemoEventSource {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSED = 2
    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSED = 2
    readyState = 0
    onopen: ((event: unknown) => void) | null = null
    onmessage: ((event: { data: string }) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    private readonly listeners = new Map<string, Set<(event: { data: string }) => void>>()
    private closed = false

    constructor(readonly url: string) {
      window.setTimeout(() => {
        if (this.closed) return
        this.readyState = 1
        this.onopen?.({})
        if (this.url === "/api/fleet") {
          fleetSources.add(this)
          this.emit("message", JSON.stringify(state.fleet))
        } else if (this.url === "/api/chat/stream") {
          chatSources.add(this)
          this.emit("hello", "{}")
        } else if (this.url === "/api/themes/stream") {
          this.emit("message", JSON.stringify({ themes: [], themeProblems: [] }))
        }
      }, 30)
    }

    addEventListener(name: string, fn: (event: { data: string }) => void): void {
      const set = this.listeners.get(name) ?? new Set()
      set.add(fn)
      this.listeners.set(name, set)
    }

    removeEventListener(name: string, fn: (event: { data: string }) => void): void {
      this.listeners.get(name)?.delete(fn)
    }

    emit(name: string, data: string): void {
      if (this.closed) return
      const event = { data, type: name }
      if (name === "message") this.onmessage?.(event)
      for (const fn of this.listeners.get(name) ?? []) fn(event)
    }

    close(): void {
      this.closed = true
      this.readyState = 2
      fleetSources.delete(this)
      chatSources.delete(this)
    }
  }

  const terminalScreen = (address: string): string => {
    const terminal = terminalOf(address)
    const title = terminal?.title || address
    const cwd = terminal?.cwd ?? "/home/you/work"
    const lines = [
      `\x1b[2J\x1b[H\x1b[1m lasso demo terminal · ${title}\x1b[0m`,
      `\x1b[2m ${terminal?.program ?? "shell"} · ${cwd}\x1b[0m`,
      "",
      "  This is a synthetic terminal for the interactive demo.",
      "  The chat view beside it has the session's conversation.",
      "",
      `  \x1b[36m➜\x1b[0m \x1b[1m${cwd.split("/").filter(Boolean).at(-1) ?? "app"}\x1b[0m `,
    ]
    return `${lines.join("\r\n")}\r\n`
  }

  class DemoWebSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSING = 2
    readonly CLOSED = 3
    readyState = 0
    binaryType = "blob"
    onopen: ((event: unknown) => void) | null = null
    onmessage: ((event: { data: unknown }) => void) | null = null
    onclose: ((event: unknown) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    private readonly encoder = new TextEncoder()
    private readonly url: string

    constructor(url: string) {
      this.url = url
      window.setTimeout(() => {
        this.readyState = 1
        this.onopen?.({})
        if (url.includes("/ws/term")) {
          const query = new URL(url).searchParams
          this.writeText(terminalScreen(query.get("t") ?? ""))
        }
      }, 25)
    }

    private writeText(value: string): void {
      if (this.readyState !== 1) return
      const bytes = this.encoder.encode(value)
      this.onmessage?.({ data: bytes.buffer })
    }

    send(data: string | ArrayBuffer | Uint8Array): void {
      if (this.readyState !== 1) return
      if (typeof data === "string") return
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
      const typed = new TextDecoder().decode(bytes)
      if (typed === "" || this.url.includes("/ws/docs/")) return
      if (typed.includes("\r")) return
      this.writeText(typed)
    }

    close(): void {
      if (this.readyState === 3) return
      this.readyState = 3
      this.onclose?.({})
    }
  }

  Object.assign(globalThis, {
    fetch: demoFetch,
    EventSource: DemoEventSource,
    WebSocket: DemoWebSocket,
  })
}
