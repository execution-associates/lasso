// What the Jobs pages work out from what throne answers: a run's state in
// words, a trigger in words, a job's shape laid out as its last run went,
// a card's state, the Runs tab's numbers, and the scripts a new job starts
// from. Nothing here draws; each is tested (spec.test.ts).
import { checkJobUi } from "@throne/protocol"
import { describeCron, elapsed } from "../domain/time.ts"
import type { JobStarter } from "../routes.ts"
import type {
  JobSpec,
  JobView,
  RunStatus,
  RunSummary,
  ShapeStep,
  StepRow,
  Trigger,
} from "./client.ts"

export const statusWords: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  waiting: "Waiting",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
}

/** A run's state as the status mark draws it. */
export const markOfStatus = (
  status: string,
): "working" | "needs-you" | "error" | "done" | "quiet" =>
  status === "running" || status === "queued"
    ? "working"
    : status === "waiting"
      ? "needs-you"
      : status === "failed"
        ? "error"
        : status === "succeeded"
          ? "done"
          : "quiet"

/** How a run started, in a word. */
export const triggerWord = (kind: string): string =>
  ({
    manual: "By hand",
    schedule: "Schedule",
    webhook: "Webhook",
    event: "Event",
    retry: "Retry",
    job: "Another job",
    push: "Pushed",
  })[kind] ?? kind

const eventWords: Record<string, string> = {
  agent_idle: "an agent finishes",
  run_ended: "a job's run ends",
  ask_changed: "an ask changes",
}

/** What fires a trigger, in words. */
export const triggerLine = (trigger: Pick<Trigger, "kind" | "config" | "auth">): string => {
  const config = (trigger.config ?? {}) as Record<string, unknown>
  if (trigger.kind === "webhook")
    return trigger.auth === "standard"
      ? "Webhook, signed (Standard Webhooks)"
      : trigger.auth === "github"
        ? "Webhook, signed by GitHub"
        : "Webhook"
  if (trigger.kind === "event") {
    const match = Object.entries((config.match as Record<string, string>) ?? {})
      .map(([key, value]) => `${key} ${value}`)
      .join(", ")
    return `When ${eventWords[String(config.event)] ?? String(config.event)}${match === "" ? "" : ` (${match})`}`
  }
  if (typeof config.cron === "string")
    return `${describeCron(config.cron)}, ${String(config.time_zone ?? "UTC")}`
  if (typeof config.once_at === "string")
    return `Once, ${new Date(config.once_at).toLocaleString()}`
  if (typeof config.every_seconds === "number")
    return `Every ${elapsed(config.every_seconds * 1000)}`
  return "Schedule"
}

/** A duration to read: milliseconds under a second ("640ms"), else as elapsed says. */
export const took = (ms: number): string =>
  ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : elapsed(ms)

/** How long a run or step took, or has taken so far. */
export const tookOf = (started: number, ended: number | null, now: number): string =>
  took((ended ?? now) - started)

/** A JSON text as an input: absent when blank, or why it is not JSON. */
export const inputOf = (
  text: string,
): { readonly input?: unknown } | { readonly error: string } => {
  if (text.trim() === "") return {}
  try {
    return { input: JSON.parse(text) as unknown }
  } catch {
    return { error: "That is not JSON." }
  }
}

/** The Code tab's name for a job's script, and for its UI (no file's: a path has no colon). */
export const mainFile = "main.ts"
export const uiFile = "ui:"

/** A job's files as the Code tab lists them: main.ts, those beside it, then each folder's. */
export const filePaths = (files: Readonly<Record<string, string>>): ReadonlyArray<string> => {
  const folder = (path: string) => path.slice(0, path.lastIndexOf("/") + 1)
  const others = Object.keys(files).toSorted(
    (a, b) => folder(a).localeCompare(folder(b)) || a.localeCompare(b),
  )
  return [mainFile, ...others]
}

/** What the editor reads a file as: a script, JSON, or plain text. */
export const fileLanguage = (path: string): "ts" | "json" | "text" =>
  /\.[cm]?[jt]sx?$/.test(path) ? "ts" : path.endsWith(".json") ? "json" : "text"

/** The files whose text is not what it was, as a save sends them. */
export const changedFiles = (
  files: Readonly<Record<string, string>>,
  base: Readonly<Record<string, string>>,
): Record<string, string> =>
  Object.fromEntries(Object.entries(files).filter(([path, text]) => base[path] !== text))

/** The tab a job's card opens: its own UI when it has one. */
export const cardTab = (job: Pick<JobView, "spec">): "ui" | "overview" =>
  (job.spec.ui ?? null) === null ? "overview" : "ui"

/** A job's UI as the Code tab edits it: its spec as JSON, its HTML as it is, or nothing. */
export const uiText = (ui: unknown): string =>
  typeof ui !== "object" || ui === null
    ? ""
    : "html" in ui && typeof ui.html === "string"
      ? ui.html
      : "spec" in ui
        ? JSON.stringify(readable(ui.spec), null, 2)
        : ""

const elementKeys = ["type", "props", "children", "visible", "repeat", "on", "watch"]

/**
 * A spec in reading order: root, state, then its elements from the root down
 * (the database keeps an object's keys in its own order), each element's
 * fields as json-render writes them.
 */
const readable = (spec: unknown): unknown => {
  if (typeof spec !== "object" || spec === null) return spec
  const { root, state, elements, ...rest } = spec as Record<string, unknown>
  if (typeof elements !== "object" || elements === null) return spec
  const all = elements as Record<string, Record<string, unknown>>
  const order: Array<string> = []
  const visit = (key: unknown) => {
    if (typeof key !== "string" || order.includes(key) || !Object.hasOwn(all, key)) return
    order.push(key)
    const children = all[key]?.children
    if (Array.isArray(children)) children.forEach(visit)
  }
  visit(root)
  Object.keys(all).forEach(visit)
  const tidy = (element: Record<string, unknown>) =>
    Object.fromEntries([
      ...elementKeys.filter((key) => key in element).map((key) => [key, element[key]]),
      ...Object.entries(element).filter(([key]) => !elementKeys.includes(key)),
    ])
  return {
    root,
    ...(state === undefined ? {} : { state }),
    elements: Object.fromEntries(order.map((key) => [key, tidy(all[key]!)])),
    ...rest,
  }
}

/** What the UI editor's text is written as. */
export const uiLanguage = (text: string): "json" | "html" =>
  text.trimStart().startsWith("<") ? "html" : "json"

/** The UI the editor's text saves as: null (none) for empty, an HTML document, or a spec. */
export const uiFrom = (text: string): { readonly ui: unknown } | { readonly error: string } => {
  if (text.trim() === "") return { ui: null }
  if (uiLanguage(text) === "html") return { ui: { html: text } }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { error: "The UI is not JSON (a json-render spec) nor HTML." }
  }
  const ui =
    typeof parsed === "object" && parsed !== null && !("root" in parsed) && "spec" in parsed
      ? parsed
      : { spec: parsed }
  const problem = checkJobUi(ui)
  return problem ? { error: `UI: ${problem}` } : { ui }
}

// ---- a job's shape --------------------------------------------------------

/**
 * The key a run's step row has for a call the script names (sdk/jobs.ts):
 * a step is its name; the others are prefixed with what they are.
 */
export const keyOfShape = (one: ShapeStep): string =>
  one.step ??
  (one.kind === "step"
    ? one.name
    : one.kind === "waitFor"
      ? `waitFor ${one.name}`
      : one.kind === "map"
        ? `run ${one.name}`
        : `${one.kind} ${one.name}`)

/** A step's label: what it is, in a word, when it is not a plain step. */
export const kindWord = (kind: string): string =>
  ({
    step: "",
    sleep: "sleep",
    waitFor: "wait",
    wait: "wait",
    bot: "bot",
    agent: "agent",
    run: "job",
    map: "jobs",
    push: "push",
    child: "job",
  })[kind] ?? kind

/** A node of a job's shape: what the script names, and how it went in the run drawn. */
export interface ShapeNode extends ShapeStep {
  readonly key: string
  readonly status: string | null
  readonly took: number | null
  readonly tries: number
}

/** The last try of each step of a run, by its key; repeats (#2) fold into their name. */
const lastTries = (steps: ReadonlyArray<StepRow>) => {
  const out = new Map<string, StepRow & { tries: number }>()
  for (const step of steps) {
    const key = step.step.replace(/#\d+$/, "")
    const seen = out.get(key)
    if (!seen || step.attempt >= seen.attempt || step.started_at >= seen.started_at) {
      out.set(key, { ...step, tries: Math.max(step.attempt, seen?.tries ?? 0) })
    }
  }
  return out
}

/**
 * A job's shape as columns: each column one node, or several side by side
 * when the run drawn had them going at once. Without a run, one column a node.
 */
export const shapeColumns = (
  shape: ReadonlyArray<ShapeStep>,
  steps: ReadonlyArray<StepRow>,
): ReadonlyArray<ReadonlyArray<ShapeNode>> => {
  const tries = lastTries(steps)
  // The script owns the topology. Never infer a path from checkpoint order,
  // or attach a result merely because an untracked stage shares a name.
  if (shape[0]?.kind === "stage")
    return shape.map((stage) => {
      const row = stage.step ? tries.get(stage.step) : undefined
      return [
        {
          ...stage,
          key: stage.step ?? stage.name,
          status: row?.status ?? null,
          took: row && row.ended_at !== null ? row.ended_at - row.started_at : null,
          tries: row?.tries ?? 0,
        },
      ]
    })
  const seen = new Set<string>()
  const nodes: Array<ShapeNode & { from: number | null; to: number | null }> = []
  for (const one of shape) {
    const key = keyOfShape(one)
    if (seen.has(key)) continue
    seen.add(key)
    const row = tries.get(key)
    nodes.push({
      key,
      ...one,
      status: row?.status ?? null,
      took: row && row.ended_at !== null ? row.ended_at - row.started_at : null,
      tries: row?.tries ?? 0,
      from: row?.started_at ?? null,
      to: row ? (row.ended_at ?? Number.MAX_SAFE_INTEGER) : null,
    })
  }
  // What the run did that the script does not name in so many words (a name
  // made at run time, a step in a loop) is drawn too; once a run has gone, its
  // steps go in the order they started, those it never reached after them.
  for (const [key, row] of tries) {
    if (seen.has(key)) continue
    const named = /^(bot|agent|run|sleep|waitFor) (.+)$/.exec(key)
    nodes.push({
      key,
      kind: named ? named[1]! : "step",
      name: named ? named[2]! : key,
      status: row.status,
      took: row.ended_at !== null ? row.ended_at - row.started_at : null,
      tries: row.tries,
      from: row.started_at,
      to: row.ended_at ?? Number.MAX_SAFE_INTEGER,
    })
  }
  const ran = nodes.filter((one) => one.from !== null).sort((a, b) => a.from! - b.from!)
  const ordered = [...ran, ...nodes.filter((one) => one.from === null)]
  const columns: Array<Array<(typeof nodes)[number]>> = []
  for (const node of ordered) {
    const last = columns.at(-1)
    const overlaps =
      last !== undefined &&
      node.from !== null &&
      last.some(
        (one) => one.from !== null && one.to !== null && node.from! < one.to && one.from < node.to!,
      )
    if (overlaps) last.push(node)
    else columns.push([node])
  }
  return columns.map((column) => column.map(({ from: _from, to: _to, ...node }) => node))
}

// ---- a card -------------------------------------------------------------------

export interface CardState {
  /** The card's left edge: red when its last run failed, amber while one waits. */
  readonly edge: "bad" | "warn" | null
  readonly mark: "working" | "needs-you" | "error" | "done" | "quiet"
  /** Its last line: why it failed, what it is doing, or when it runs next. */
  readonly line: string
  readonly tone: "bad" | "warn" | "muted"
  /** Lower sorts first: waiting on you, failed, running, then by next firing. */
  readonly rank: number
}

/** A service's card: how it is, not how its last start ended. */
const serviceState = (job: JobView, now: number): CardState => {
  const service = job.service
  const why = service?.last_exit?.split("\n").at(-1) ?? "it ended"
  if (!job.enabled)
    return { edge: null, mark: "quiet", line: "service · off", tone: "muted", rank: 5 }
  switch (service?.state) {
    case "failing":
    case "backing_off":
      return { edge: "bad", mark: "error", line: `restarting: ${why}`, tone: "bad", rank: 1 }
    case "unhealthy":
      return { edge: "warn", mark: "error", line: "not answering", tone: "warn", rank: 1 }
    case "stopped":
      return { edge: null, mark: "quiet", line: "service · ended", tone: "muted", rank: 5 }
    case "healthy": {
      const again = service.restarts === 0 ? "" : ` · restarted ${service.restarts}×`
      const line = `up ${tookOf(service.since, null, now)}${again}`
      return { edge: null, mark: "working", line, tone: "muted", rank: 2 }
    }
    default:
      return { edge: null, mark: "working", line: "starting", tone: "muted", rank: 2 }
  }
}

export const cardState = (job: JobView, now: number, when: (at: number) => string): CardState => {
  if (job.spec.service !== undefined) return serviceState(job, now)
  const last = job.recent[0]
  if (last?.status === "waiting")
    return {
      edge: "warn",
      mark: "needs-you",
      line: `waiting${last.step ? ` at ${last.step}` : ""}`,
      tone: "warn",
      rank: 0,
    }
  if (last?.status === "failed")
    return {
      edge: "bad",
      mark: "error",
      line: `${last.step ? `${last.step}: ` : ""}${(last.error ?? "failed").split("\n")[0]}`,
      tone: "bad",
      rank: 1,
    }
  if (last?.status === "running" || last?.status === "queued")
    return {
      edge: null,
      mark: "working",
      line: `running ${tookOf(last.started_at, null, now)}${last.step ? ` · ${last.step}` : ""}`,
      tone: "muted",
      rank: 2,
    }
  const next = job.enabled ? job.next_fire : null
  return {
    edge: null,
    mark: last ? markOfStatus(last.status) : "quiet",
    line: !job.enabled
      ? "off"
      : next !== null
        ? `next ${when(next)}`
        : last
          ? `${statusWords[last.status].toLowerCase()} · by ${job.triggers.length === 0 ? "hand" : "trigger"}`
          : "never run",
    tone: "muted",
    rank: job.enabled ? 3 + (next === null ? 1e15 : next) / 1e16 : 5,
  }
}

/** Jobs as their cards sort: those needing a look first, then the next to fire. */
export const sortCards = (
  jobs: ReadonlyArray<JobView>,
  now: number,
  when: (at: number) => string,
): ReadonlyArray<JobView> =>
  [...jobs]
    .map((job) => ({ job, rank: cardState(job, now, when).rank }))
    .sort((a, b) => a.rank - b.rank || a.job.name.localeCompare(b.job.name))
    .map(({ job }) => job)

/** Card filters: by the state shown, by what fires it, and a search. */
export type CardFilter = "any" | "attention" | "running" | "off"
export const cardMatches = (
  job: JobView,
  filter: {
    readonly state: CardFilter
    readonly trigger: "any" | Trigger["kind"] | "hand"
    readonly text: string
  },
  now: number,
): boolean => {
  const text = filter.text.trim().toLowerCase()
  if (text !== "" && !`${job.name} ${job.description}`.toLowerCase().includes(text)) return false
  if (filter.trigger === "hand" && job.triggers.length > 0) return false
  if (
    filter.trigger !== "any" &&
    filter.trigger !== "hand" &&
    !job.triggers.some((one) => one.kind === filter.trigger)
  )
    return false
  const state = cardState(job, now, () => "")
  if (filter.state === "attention") return state.edge !== null
  if (filter.state === "running") return state.mark === "working"
  if (filter.state === "off") return !job.enabled
  return true
}

// ---- the Runs tab ---------------------------------------------------------------

export interface RunStats {
  readonly total: number
  /** Of the runs that ended, the share that succeeded, 0..1; null with none ended. */
  readonly ok: number | null
  readonly failed: number
  /** Failed in the 24 hours before these, to say whether it rose. */
  readonly failedBefore: number
  /** The middle run's duration, of those that ended; null with none. */
  readonly p50: number | null
  readonly waiting: number
  /** Runs started in each of the last 24 hours, oldest first, and how many of them failed. */
  readonly hours: ReadonlyArray<{
    readonly runs: number
    readonly ok: number
    readonly failed: number
    /** Whose runs failed in the hour, each job once with how many. */
    readonly failedJobs: ReadonlyArray<readonly [string, number]>
  }>
}

export const runStats = (runs: ReadonlyArray<RunSummary>, now: number): RunStats => {
  const day = 86400_000
  const recent = runs.filter((one) => one.started_at > now - day)
  const before = runs.filter((one) => one.started_at <= now - day && one.started_at > now - 2 * day)
  const ended = recent.filter((one) => one.ended_at !== null && one.status !== "cancelled")
  const durations = recent
    .filter((one) => one.ended_at !== null)
    .map((one) => one.ended_at! - one.started_at)
    .sort((a, b) => a - b)
  const hours = Array.from({ length: 24 }, () => ({
    runs: 0,
    ok: 0,
    failed: 0,
    failedJobs: new Map<string, number>(),
  }))
  for (const one of recent) {
    const slot = 23 - Math.min(23, Math.floor((now - one.started_at) / 3600_000))
    hours[slot]!.runs++
    if (one.status === "succeeded") hours[slot]!.ok++
    if (one.status === "failed") {
      hours[slot]!.failed++
      hours[slot]!.failedJobs.set(one.job, (hours[slot]!.failedJobs.get(one.job) ?? 0) + 1)
    }
  }
  return {
    total: recent.length,
    ok:
      ended.length === 0
        ? null
        : ended.filter((one) => one.status === "succeeded").length / ended.length,
    failed: recent.filter((one) => one.status === "failed").length,
    failedBefore: before.filter((one) => one.status === "failed").length,
    p50: durations.length === 0 ? null : durations[Math.floor((durations.length - 1) / 2)]!,
    waiting: runs.filter((one) => one.status === "waiting").length,
    hours: hours.map((one) => ({ ...one, failedJobs: [...one.failedJobs] })),
  }
}

/** Runs grouped by the day they started, newest first: "Today", "Yesterday", then dates. */
export const byDay = (
  runs: ReadonlyArray<RunSummary>,
  now: number,
): ReadonlyArray<{ readonly day: string; readonly runs: ReadonlyArray<RunSummary> }> => {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  const start = midnight.getTime()
  const label = (at: number) =>
    at >= start
      ? "Today"
      : at >= start - 86400_000
        ? "Yesterday"
        : new Date(at).toLocaleDateString(undefined, {
            weekday: "short",
            month: "short",
            day: "numeric",
          })
  const out: Array<{ day: string; runs: Array<RunSummary> }> = []
  for (const run of runs) {
    const day = label(run.started_at)
    const group = out.at(-1)
    if (group?.day === day) group.runs.push(run)
    else out.push({ day, runs: [run] })
  }
  return out
}

/** The topic a waiting waitFor waits on, from its key ("waitFor go#2" → "go"). */
export const topicOf = (key: string): string | null => {
  const found = /^waitFor (.+?)(#\d+)?$/.exec(key)
  return found ? found[1]! : null
}

// ---- a job's packages -------------------------------------------------------------

export interface Dependency {
  readonly name: string
  /** As the job names it ("^3.23", "latest"), or null when it only imports it. */
  readonly wanted: string | null
  /** As its revision installed it. */
  readonly resolved: string | null
}

/** Every package a job uses: those it names, and those it imports without naming. */
export const dependenciesOf = (job: JobView): ReadonlyArray<Dependency> => {
  const named = job.spec.dependencies ?? {}
  const resolved = job.build?.resolved ?? {}
  const names = [...new Set([...Object.keys(named), ...(job.imports ?? [])])].sort()
  return names.map((name) => ({
    name,
    wanted: named[name] ?? null,
    resolved: resolved[name] ?? null,
  }))
}

// ---- new jobs ---------------------------------------------------------------------

export interface Starter {
  readonly label: string
  readonly blurb: string
  readonly name: string
  readonly spec: JobSpec
}

const header = 'import { job } from "throne/jobs"\n'

/** The scripts a new job starts from (sdk/jobs.ts is what they are written with). */
export const starters: Record<JobStarter, Starter> = {
  blank: {
    label: "Blank script",
    blurb: "A step that answers, and a log line.",
    name: "new-job",
    spec: {
      code: `${header}
export default job({
  async run({ input, step, log }) {
    const now = await step("hello", () => new Date().toISOString())
    log("hello at", now, "with", input)
    return { now }
  },
})
`,
    },
  },
  command: {
    label: "Run a command",
    blurb: "A shell command with Bun's $, its output kept.",
    name: "run-a-command",
    spec: {
      code: `${header}import { $ } from "bun"

export default job({
  async run({ step, log }) {
    const disk = await step("disk", () => $\`df -h /\`.text())
    log(disk)
    return { disk }
  },
})
`,
    },
  },
  bot: {
    label: "Message a bot",
    blurb: "Sends a bot a message, once a run.",
    name: "message-a-bot",
    spec: {
      code: `${header}
export default job({
  async run({ input, bot }) {
    const name = (input as { bot?: string } | null)?.bot ?? "stub"
    await bot(name, "Hello from a throne job.")
  },
})
`,
      settings: { input: { bot: "stub" } },
    },
  },
  agent: {
    label: "Start an agent",
    blurb: "Starts an agent with a prompt and waits until it is done.",
    name: "start-an-agent",
    spec: {
      code: `${header}
export default job({
  async run({ agent, log }) {
    const started = await agent({
      repo: "scratch",
      prompt: "Say hello, then stop.",
      title: "Hello from a job",
    })
    log("started", started.address)
    await started.done({ timeout: "1h" })
  },
})
`,
    },
  },
}

/** A job's name, made unique among those taken: "new-job", "new-job-2", … */
export const freshName = (base: string, taken: ReadonlyArray<string>): string => {
  if (!taken.includes(base)) return base
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`
}
