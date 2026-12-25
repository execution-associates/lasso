// Throne's API as the UI calls it: one function per request, each decoding
// its answer at the boundary. Every request is same-origin (the server's
// guard refuses cross-site ones). Functions marked OWED call an endpoint the
// server does not have yet; they answer `absent` (a 404) until it does, and
// the screen that asked says "not available yet".
import {
  Bot,
  Changes,
  Fleet,
  Machine,
  Meeting,
  ModelSettings,
  Parked,
  Project,
  Provider,
} from "@throne/protocol"
import { Schema } from "effect"
import { type Answer, reasonOf, request } from "./api.ts"
import { Ask, AsksAnswer, askPath } from "./domain/chat.ts"
import { TranscriptPage } from "./domain/transcript.ts"
import { UsageProvider, HostStats } from "./domain/world.ts"

export { reasonOf, request }

/** What a read came back as: the value, nothing because the server has no such endpoint, or why not. */
export type Read<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly absent: boolean; readonly reason: string }

/** What a change came back as: done, or why not. `absent` when the server has no such endpoint yet. */
export type Done<A = unknown> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly absent: boolean; readonly reason: string }

const refused = (answer: Answer & { ok: false }) => ({
  ok: false as const,
  absent: answer.status === 404,
  reason: answer.status === 404 ? "not available yet" : answer.reason,
})

const read =
  <A>(decode: (body: unknown) => A) =>
  async (method: string, path: string, body?: unknown, keepalive = false): Promise<Read<A>> => {
    const answer = await request(method, path, body, keepalive)
    if (!answer.ok) return refused(answer)
    try {
      return { ok: true, value: decode(answer.body) }
    } catch {
      return { ok: false, absent: false, reason: "throne's answer made no sense" }
    }
  }

const done = async (method: string, path: string, body?: unknown): Promise<Done> => {
  const answer = await request(method, path, body)
  return answer.ok ? { ok: true, value: answer.body } : refused(answer)
}

const path = (name: string) => encodeURIComponent(name)

// ------------------------------------------------------------------ reads

export const readFleet = read(Schema.decodeUnknownSync(Fleet))

const editorReply = read(
  Schema.decodeUnknownSync(
    Schema.Struct({
      status: Schema.Literals(["ok", "conflict", "unavailable"]),
      text: Schema.String,
      cursor: Schema.Number,
    }),
  ),
)
export const editorDraft = (
  terminal: string,
  change?: { expected: string; text: string; cursor: number },
) => editorReply("POST", `/api/draft/${path(terminal)}`, change ?? {})

const seenOf = Schema.decodeUnknownSync(
  Schema.Struct({ seen: Schema.Record(Schema.String, Schema.Number) }),
)
export const loadSeen = () => read((body) => seenOf(body).seen)("GET", "/api/seen")
export const markSeen = (terminal: string, turn: number) =>
  read((body) => seenOf(body).seen)("POST", "/api/seen", { terminal, turn })

const pinsOf = Schema.decodeUnknownSync(Schema.Struct({ pins: Schema.Array(Schema.String) }))
/** What is pinned to the sidebar, in the person's order: terminals by address, bots as bot:<name>. */
export const loadPins = () => read((body) => pinsOf(body).pins)("GET", "/api/pins")
export const pinTerminal = (terminal: string, pinned: boolean) =>
  read((body) => pinsOf(body).pins)("POST", "/api/pins", { terminal, pinned })
export const pinBot = (name: string, pinned: boolean) =>
  read((body) => pinsOf(body).pins)("POST", "/api/pins/bot", { name, pinned })
/** Stores the pins' order for every device (reorder_pins); answers the pins in it. */
export const reorderPins = (pins: ReadonlyArray<string>) =>
  read((body) => pinsOf(body).pins)("PUT", "/api/pins", { pins })

const botsOf = Schema.decodeUnknownSync(Schema.Struct({ bots: Schema.Array(Bot) }))
export const loadBots = () => read((body) => botsOf(body).bots)("GET", "/api/bots")

const parkedOf = Schema.decodeUnknownSync(Schema.Struct({ parked: Schema.Array(Parked) }))
export const loadParked = () => read((body) => parkedOf(body).parked)("GET", "/api/parked")

const projectsOf = Schema.decodeUnknownSync(Schema.Struct({ projects: Schema.Array(Project) }))
/** What the new-agent dialog starts on, kept by throne so every browser and agent sees the same. */
export const AgentDefaults = Schema.Struct({
  kind: Schema.optionalKey(Schema.Literals(["git", "scratch", "terminal"])),
  project: Schema.optionalKey(Schema.String),
  machine: Schema.optionalKey(Schema.String),
  profile: Schema.optionalKey(Schema.String),
  /** What the agent runs (absent: claude), and omp's default model and thinking level (set by hand). */
  harness: Schema.optionalKey(Schema.Literals(["claude", "omp", "claude-sdk"])),
  ompModel: Schema.optionalKey(Schema.String),
  ompEffort: Schema.optionalKey(Schema.String),
  /** omp's model preset picked last. */
  ompPreset: Schema.optionalKey(Schema.String),
  /** Claude Code's default model and thinking effort (set by hand). */
  claudeModel: Schema.optionalKey(Schema.String),
  claudeEffort: Schema.optionalKey(Schema.String),
  /** The extra CLI flags typed last, and whether Settings names new agents from their prompt. */
  extraArgs: Schema.optionalKey(Schema.String),
  autoTitle: Schema.optionalKey(Schema.Boolean),
  /** Each project's own: what its worktrees start from, what its branches are prefixed with. */
  projects: Schema.Record(
    Schema.String,
    Schema.Struct({
      base: Schema.optionalKey(Schema.String),
      prefix: Schema.optionalKey(Schema.String),
    }),
  ),
})
export type AgentDefaults = typeof AgentDefaults.Type

/** A change to them: a string sets, null clears, absent keeps; base and prefix are `for_project`'s. */
export const AgentDefaultsChange = Schema.Struct({
  kind: Schema.optionalKey(Schema.Literals(["git", "scratch", "terminal"])),
  project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  machine: Schema.optionalKey(Schema.NullOr(Schema.String)),
  profile: Schema.optionalKey(Schema.NullOr(Schema.String)),
  harness: Schema.optionalKey(Schema.NullOr(Schema.Literals(["claude", "omp", "claude-sdk"]))),
  ompModel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ompEffort: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ompPreset: Schema.optionalKey(Schema.NullOr(Schema.String)),
  claudeModel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  claudeEffort: Schema.optionalKey(Schema.NullOr(Schema.String)),
  extraArgs: Schema.optionalKey(Schema.NullOr(Schema.String)),
  for_project: Schema.optionalKey(Schema.String),
  base: Schema.optionalKey(Schema.NullOr(Schema.String)),
  prefix: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type AgentDefaultsChange = typeof AgentDefaultsChange.Type

const decodeDefaults = Schema.decodeUnknownSync(AgentDefaults)
export const loadAgentDefaults = () => read(decodeDefaults)("GET", "/api/agents/defaults")
export const saveAgentDefaults = (change: AgentDefaultsChange) =>
  read(decodeDefaults)("POST", "/api/agents/defaults", change)

/** What an agent can run: Claude Code, and omp with its thinking levels and that machine's models. */
export const Harness = Schema.Struct({
  id: Schema.Literals(["claude", "omp", "claude-sdk"]),
  label: Schema.String,
  effortLevels: Schema.Array(Schema.String),
  models: Schema.Array(Schema.String),
  aliases: Schema.Record(Schema.String, Schema.String),
  /** omp's model presets on that machine; none for another harness. */
  presets: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type Harness = typeof Harness.Type
const harnessesOf = Schema.decodeUnknownSync(Schema.Struct({ harnesses: Schema.Array(Harness) }))
export const loadHarnesses = (machine: string) =>
  read((body) => harnessesOf(body).harnesses)(
    "GET",
    machine === "" ? "/api/harnesses" : `/api/harnesses?machine=${encodeURIComponent(machine)}`,
  )

const ompModelsOf = Schema.decodeUnknownSync(
  Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        selector: Schema.String,
        name: Schema.String,
        provider: Schema.String,
        contextWindow: Schema.Number,
      }),
    ),
    /** Why omp's list could not be read; models is then empty. */
    error: Schema.optionalKey(Schema.String),
  }),
)
/** Every model a machine's omp can run ("" is this machine); `refresh` reads it again there. */
export const loadOmpModels = (machine: string, refresh: boolean) => {
  const query = new URLSearchParams({
    ...(machine === "" ? {} : { machine }),
    ...(refresh ? { refresh: "true" } : {}),
  }).toString()
  return read(ompModelsOf)("GET", query === "" ? "/api/omp-models" : `/api/omp-models?${query}`)
}

export const loadProjects = () => read((body) => projectsOf(body).projects)("GET", "/api/projects")

export const loadModels = () => read(Schema.decodeUnknownSync(ModelSettings))("GET", "/api/models")

const providersOf = Schema.decodeUnknownSync(Schema.Struct({ providers: Schema.Array(Provider) }))
export const loadProviders = () =>
  read((body) => providersOf(body).providers)("GET", "/api/providers")

const machinesOf = Schema.decodeUnknownSync(Schema.Struct({ machines: Schema.Array(Machine) }))
export const loadMachines = () => read((body) => machinesOf(body).machines)("GET", "/api/machines")

export const loadChanges = (address: string) =>
  read(Schema.decodeUnknownSync(Changes))("GET", `/api/changes?t=${encodeURIComponent(address)}`)

const asksOf = Schema.decodeUnknownSync(AsksAnswer)
/**
 * Chat's asks (the bots') and throne's own (the agents'): the open ones, and
 * those settled lately for Done, when chat answers for them.
 */
export const loadAsks = async (): Promise<
  Read<{ readonly open: ReadonlyArray<Ask>; readonly closed?: ReadonlyArray<Ask> }>
> => {
  const asks = read((body) => asksOf(body).asks)
  const [bots, agents, botsClosed, agentsClosed] = await Promise.all([
    asks("GET", "/api/chat/asks"),
    asks("GET", "/api/agent-asks"),
    asks("GET", "/api/chat/asks?state=closed&limit=100"),
    asks("GET", "/api/agent-asks?state=closed&days=7&limit=100"),
  ])
  if (!bots.ok) return bots
  const open = [...bots.value, ...(agents.ok ? agents.value : [])]
  return botsClosed.ok
    ? {
        ok: true,
        value: {
          open,
          closed: [...botsClosed.value, ...(agentsClosed.ok ? agentsClosed.value : [])],
        },
      }
    : { ok: true, value: { open } }
}

/**
 * OWED: `GET /api/usage` answers `{providers: UsageProvider[]}`. The footer shows Claude Code's windows
 * only (`name: "Claude Code"`: the 5-hour block and the weekly limits), and
 * `host`, the server machine's CPU, RAM and disk.
 */
const usageOf = Schema.decodeUnknownSync(
  Schema.Struct({
    providers: Schema.Array(UsageProvider),
    host: Schema.optionalKey(HostStats),
  }),
)
export const loadUsage = () => read(usageOf)("GET", "/api/usage")

/** `GET /api/calendar/next`: `{meeting}`, null when nothing is coming; 404 when no calendar is set up. */
const meetingOf = Schema.decodeUnknownSync(Schema.Struct({ meeting: Schema.NullOr(Meeting) }))
export const loadMeeting = () =>
  read((body) => meetingOf(body).meeting)("GET", "/api/calendar/next")

/**
 * OWED: `GET /api/terminals/<address>/transcript?after=<cursor>` answers
 * `{records, cursor}`: the JSONL records of the Claude Code session running
 * in that terminal (~/.claude/projects/<encoded cwd>/<session>.jsonl on the
 * terminal's machine), parsed but otherwise as written, after `cursor`
 * (from the start when empty), at most a page at a time; `cursor` is where
 * the next read starts. A new session in the terminal (/clear) starts its
 * records again with a cursor the UI has not seen.
 */
export const loadTranscript = (address: string, after: string) =>
  read(Schema.decodeUnknownSync(TranscriptPage))(
    "GET",
    // `parked:<id>` is a parked agent's kept session, read without resuming it.
    `${
      address.startsWith("parked:")
        ? `/api/parked/${address.slice("parked:".length)}`
        : `/api/terminals/${encodeURIComponent(address)}`
    }/transcript${after === "" ? "?tail=1" : `?after=${encodeURIComponent(after)}`}`,
  )

/** Where one image of a chat is (a ref its transcript page carries), for an <img>. */
export const transcriptImageSrc = (address: string, ref: string) =>
  `${
    address.startsWith("parked:")
      ? `/api/parked/${address.slice("parked:".length)}`
      : `/api/terminals/${encodeURIComponent(address)}`
  }/transcript/image?ref=${encodeURIComponent(ref)}`

/** The page of a transcript before `before` (a page's `older`): a chat scrolled back. */
export const loadOlderTranscript = (address: string, before: string) =>
  read(Schema.decodeUnknownSync(TranscriptPage))(
    "GET",
    `${
      address.startsWith("parked:")
        ? `/api/parked/${address.slice("parked:".length)}`
        : `/api/terminals/${encodeURIComponent(address)}`
    }/transcript?before=${encodeURIComponent(before)}`,
  )

/**
 * OWED: `POST /api/terminals/<address>/send {text}` types a message into the
 * session: a bracketed paste of the text, then Enter, as today's throne's
 * chatSubmit does. Answers `{ok}`.
 */
export const sendToTerminal = (address: string, text: string, fromChat: boolean) =>
  done("POST", `/api/terminals/${encodeURIComponent(address)}/send`, { text, fromChat })

/** Holds a message for a working agent: it takes it at its next step or once idle (server chat-queue.ts). */
export const queueToTerminal = (address: string, text: string) =>
  done("POST", `/api/terminals/${encodeURIComponent(address)}/queue`, { text })

/** Takes a queued message back before the agent has it: its text, or refused (409) when the agent already took it. */
export const unqueueFromTerminal = (address: string, id: string) =>
  done("DELETE", `/api/terminals/${encodeURIComponent(address)}/queue/${encodeURIComponent(id)}`)

/** OWED: `POST /api/terminals/<address>/interrupt` presses Escape once, while the session works. */
export const interruptTerminal = (address: string) =>
  done("POST", `/api/terminals/${encodeURIComponent(address)}/interrupt`)

// ---------------------------------------------------------------- changes

export const startAgent = (body: {
  readonly cwd: string
  readonly prompt: string
  readonly checkout: "none" | "worktree"
  // OWED, additive: the server reads only cwd, prompt and checkout today.
  readonly title?: string
  readonly machine?: string | null
  readonly profile?: string | null
  readonly branch?: string | null
  readonly base?: string | null
  /** Fast-forward the local branch it starts from to its upstream first. */
  readonly updateBase?: boolean
  readonly scratch?: boolean
  /** What it runs: claude (absent) or omp, with omp's model and thinking level. */
  readonly harness?: "claude" | "omp" | "claude-sdk"
  readonly model?: string
  readonly effort?: string
  readonly preset?: string
  /** Advanced: plan mode, auto-titling when it differs from Settings', extra flags, attachments. */
  readonly planMode?: boolean
  /** Tell it to archive itself once its task is done. */
  readonly archiveWhenFinished?: boolean
  readonly autoTitle?: boolean
  readonly extraArgs?: string
  readonly attachments?: ReadonlyArray<string>
  /** The scheme the creating screen shows, for Claude Code's theme. */
  readonly scheme?: "light" | "dark"
  /** The creating browser's id, for repainting its agents' omp palettes on a scheme switch. */
  readonly screen?: string
}) =>
  read(
    Schema.decodeUnknownSync(
      Schema.Struct({
        address: Schema.NullOr(Schema.String),
        checkout: Schema.optional(Schema.String),
      }),
    ),
  )("POST", "/api/agents", body)

/**
 * A new agent from a fork of an agent's session (create_agent's fork), nested
 * under it, in its folder, on its harness. It waits for a prompt. Answers its address.
 */
export const forkAgent = (parent: string) =>
  read(
    Schema.decodeUnknownSync(
      Schema.Struct({
        address: Schema.NullOr(Schema.String),
        checkout: Schema.optional(Schema.String),
      }),
    ),
  )("POST", "/api/agents", { fork: true, parent })

/**
 * OWED: `POST /api/terminals {cwd, command, title?, machine?, parent?}`
 * starts a plain terminal (a login shell when `command` is empty), labelled
 * `throne.kind=terminal`, `throne.command`, and `throne.parent` and `throne.by=you`
 * when it is a child of `parent`, a tab beside it. Answers `{address}`.
 */
export const startTerminal = (body: {
  readonly cwd: string
  readonly command: string
  readonly title: string
  readonly machine: string | null
  readonly parent: string | null
}) =>
  read(Schema.decodeUnknownSync(Schema.Struct({ address: Schema.NullOr(Schema.String) })))(
    "POST",
    "/api/terminals",
    body,
  )

export const answerQuestion = (terminal: string, choice: number, expect: string) =>
  done("POST", "/api/answer", { terminal, choice, expect })

/**
 * OWED: `POST /api/answer {terminal, text, expect}`: the person's own words,
 * typed after Claude Code's last option ("Type something.").
 */
export const answerQuestionText = (terminal: string, text: string, expect: string) =>
  done("POST", "/api/answer", { terminal, text, expect })

/**
 * OWED: `POST /api/answers {terminal, answers: string[][], expect}`: every
 * question of a multi-question dialog at once, each its picks or words.
 */
export const answerQuestions = (
  terminal: string,
  answers: ReadonlyArray<ReadonlyArray<string>>,
  expect: string,
) => done("POST", "/api/answers", { terminal, answers, expect })

/** OWED: `POST /api/permission {terminal, allow, expect}`: Allow once or Deny on a permission dialog. */
export const answerPermission = (terminal: string, allow: boolean, expect: string) =>
  done("POST", "/api/permission", { terminal, allow, expect })

/** `POST /api/dialog-key {terminal, key, expect}`: Enter or Esc on a dialog throne has no answer of its own for. */
export const pressDialogKey = (terminal: string, key: "enter" | "esc", expect: string) =>
  done("POST", "/api/dialog-key", { terminal, key, expect })

export const trustFolder = (terminal: string) => done("POST", "/api/trust", { terminal })

export interface Closed {
  /** Why its worktree stayed, when it did. */
  readonly kept: string | null
}

export const renameTerminal = (terminal: string, title: string): Promise<Done> =>
  done("POST", "/api/terminals/rename", { terminal, title })

/** The naming model titles it from its conversation (a shell: its program); answers `{ title }`. */
export const nameTerminal = (terminal: string): Promise<Done> =>
  done("POST", "/api/terminals/name", { terminal })

/** Deletes it, its worktree too (the person confirmed it in the Delete dialog). */
export const closeTerminal = async (terminal: string): Promise<Done<Closed>> => {
  const answer = await done("POST", "/api/terminals/close", { terminal, folder: "delete" })
  if (!answer.ok) return answer
  const checkout = (answer.value as { readonly checkout?: { removed?: unknown; reason?: unknown } })
    .checkout
  return {
    ok: true,
    value: {
      kept:
        checkout && checkout.removed === false
          ? typeof checkout.reason === "string" && checkout.reason !== ""
            ? checkout.reason
            : "it could not be removed"
          : null,
    },
  }
}

/** Archives an agent; one that is working has its turn interrupted first. */
export const parkTerminal = (terminal: string) =>
  done("POST", "/api/terminals/park", { terminal, interrupt: true })

const resumedOf = Schema.decodeUnknownSync(
  Schema.Struct({ address: Schema.optional(Schema.NullOr(Schema.String)) }),
)
export const resumeParked = (id: number, message = "") =>
  read((body) => resumedOf(body).address ?? null)(
    "POST",
    `/api/parked/${id}/resume`,
    message === "" ? undefined : { message },
  )
/** A finished agent's conversation, in a new terminal in its folder (resume_agent). */
export const resumeAgent = (agent: string) =>
  read((body) => resumedOf(body).address ?? null)("POST", "/api/agents/resume", { agent })
/** Ends a running agent and starts its conversation again (restart_agent). */
export const restartAgent = (agent: string) =>
  read((body) => resumedOf(body).address ?? null)("POST", "/api/agents/restart", { agent })
export const renameParked = (id: number, title: string) =>
  done("POST", `/api/parked/${id}/rename`, { title })
/** The naming model titles it from its conversation; answers `{ parked }`. */
export const nameParked = (id: number) => done("POST", `/api/parked/${id}/name`, {})
export const forgetParked = (id: number) => done("DELETE", `/api/parked/${id}`)

export const startBot = (name: string) => done("POST", `/api/bots/${path(name)}/start`)
export const stopBot = (name: string) => done("POST", `/api/bots/${path(name)}/stop`)
/** DELETE /api/bots/:name (delete_bot): stops it first; its folder, fnox store and chat inbox stay. */
export const deleteBot = (name: string) => done("DELETE", `/api/bots/${path(name)}`)

const askOf = Schema.decodeUnknownSync(Schema.Struct({ ask: Ask }))
// keepalive: an option that opens a link (Messages, Mail) may take the page
// away as the answer is sent, and the answer must still arrive.
export const answerAsk = (id: string, answer: { choice: string } | { other: string }) =>
  read((body) => askOf(body).ask)("POST", `${askPath(id)}/answer`, answer, true)
const groupAsksOf = Schema.decodeUnknownSync(Schema.Struct({ asks: Schema.Array(Ask) }))
/** Every question of an agent's dialog of several at once: throne answers all of them or none. */
export const answerAsks = (
  answers: ReadonlyArray<{ ask: string; choice: string } | { ask: string; other: string }>,
) => read((body) => groupAsksOf(body).asks)("POST", "/api/agent-asks/answers", { answers }, true)
export const dropAsk = (id: string) =>
  read((body) => askOf(body).ask)("POST", `${askPath(id)}/drop`)
export const reopenAsk = (id: string) =>
  read((body) => askOf(body).ask)("POST", `${askPath(id)}/reopen`)

// ---------------------------------------------------------------- settings

export const saveModels = (settings: ModelSettings) =>
  read(Schema.decodeUnknownSync(ModelSettings))("PUT", "/api/models", settings)

export const saveProviders = (providers: ReadonlyArray<Provider>) =>
  read((body) => providersOf(body).providers)("PUT", "/api/providers", { providers })

export const addMachine = (target: string, name?: string) =>
  done("POST", "/api/machines", name ? { target, name } : { target })
export const removeMachine = (name: string) => done("DELETE", `/api/machines/${path(name)}`)

/** The folders throne looks in for repositories: `GET|PUT /api/projects/roots`. */
const rootsOf = (body: unknown) =>
  Schema.decodeUnknownSync(Schema.Struct({ roots: Schema.Array(Schema.String) }))(body).roots
export const loadProjectRoots = () => read(rootsOf)("GET", "/api/projects/roots")
export const setProjectRoots = (roots: ReadonlyArray<string>) =>
  read(rootsOf)("PUT", "/api/projects/roots", { roots })

const newAgentViewOf = (body: unknown): "chat" | "terminal" =>
  (body as { newAgentView?: unknown }).newAgentView === "terminal" ? "terminal" : "chat"
/** What an agent opens on until it is switched (Settings › Agents), kept in throne's UI state. */
export const loadNewAgentView = () => read(newAgentViewOf)("GET", "/api/ui-state")
export const setNewAgentView = (view: "chat" | "terminal") =>
  read(newAgentViewOf)("PATCH", "/api/ui-state", { newAgentView: view })
