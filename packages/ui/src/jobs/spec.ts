// A job's spec as the UI reads and edits it. The server's shape
// (packages/server/src/jobs/spec.ts) is steps in order, a parallel step
// holding steps side by side. The editor keeps them flat instead: each draft
// step names the parallel group it sits in, and steps in one group sit next
// to each other. specOf folds them back.
import { Schema } from "effect"
import { describeCron, elapsed } from "../domain/time.ts"
import type { RunStatus, Trigger } from "./client.ts"

export const stepKinds = [
  "shell",
  "http",
  "bot",
  "agent",
  "wait",
  "wait_event",
  "job",
  "for_each",
] as const
export const StepKind = Schema.Literals(stepKinds)
export type StepKind = typeof StepKind.Type

/** What each kind is called on screen. */
export const kindLabels: Record<StepKind, string> = {
  shell: "Shell command",
  http: "HTTP request",
  bot: "Message a bot",
  agent: "Start an agent",
  wait: "Wait",
  wait_event: "Wait for an event",
  job: "Run another job",
  for_each: "For each item",
}

export interface LeafStep {
  readonly kind: StepKind
  readonly name: string
  readonly [field: string]: unknown
}
export interface ParallelStep {
  readonly kind: "parallel"
  readonly name: string
  readonly steps: ReadonlyArray<LeafStep>
}
export type Step = LeafStep | ParallelStep
export interface JobSpec {
  readonly steps: ReadonlyArray<Step>
  readonly one_at_a_time?: boolean
  readonly timeout_seconds?: number
}

/** A spec as it came, read with care: anything that is not one is no steps. */
export const specFrom = (raw: unknown): JobSpec => {
  const spec = raw as Partial<JobSpec> | null
  return spec && Array.isArray(spec.steps) ? (spec as JobSpec) : { steps: [] }
}

/** The steps of a spec in run order, a parallel group's beside one another. */
export const leavesOf = (spec: JobSpec): ReadonlyArray<LeafStep> =>
  spec.steps.flatMap((step) => (step.kind === "parallel" ? step.steps : [step]))

// ---- drafts ----------------------------------------------------------------

export const DraftStep = Schema.Struct({
  /** Its key in the list, kept as it moves. */
  key: Schema.String,
  kind: StepKind,
  name: Schema.String,
  /** The parallel step it is part of, by name; "" for none. */
  group: Schema.String,
  /** Its kind's fields, each as typed. */
  fields: Schema.Record(Schema.String, Schema.String),
})
export type DraftStep = typeof DraftStep.Type

/** The fields a kind takes, in order: name, label, what it holds. */
export interface FieldSpec {
  readonly field: string
  readonly label: string
  readonly type: "text" | "code" | "area" | "number" | "flag" | "list" | "select"
  readonly placeholder?: string
  readonly options?: ReadonlyArray<string>
  readonly hint?: string
}

const retryFields: ReadonlyArray<FieldSpec> = [
  { field: "retries", label: "Retries", type: "number", placeholder: "0" },
  { field: "backoff_seconds", label: "Backoff (s)", type: "number", placeholder: "10" },
  { field: "timeout_seconds", label: "Timeout (s)", type: "number", placeholder: "3600" },
]

export const fieldsOf: Record<StepKind, ReadonlyArray<FieldSpec>> = {
  shell: [
    {
      field: "command",
      label: "Command",
      type: "code",
      placeholder: "rclone copy ./dump r2:backups/",
    },
    { field: "cwd", label: "Folder", type: "text", placeholder: "~ (lasso's home)" },
    {
      field: "secrets",
      label: "Secrets",
      type: "list",
      placeholder: "none (e.g. R2_KEY, R2_SECRET)",
      hint: "Names from Settings › Secrets, each set as an environment variable of that name.",
    },
    ...retryFields,
  ],
  http: [
    { field: "url", label: "URL", type: "text", placeholder: "https://api.example.com/hook" },
    {
      field: "method",
      label: "Method",
      type: "select",
      options: ["", "GET", "POST", "PUT", "PATCH", "DELETE"],
    },
    {
      field: "headers",
      label: "Headers",
      type: "area",
      placeholder: "Content-Type: application/json",
    },
    {
      field: "body",
      label: "Body",
      type: "area",
      placeholder: '{"text": "{{steps.build.stdout}}"}',
    },
    { field: "secret_name", label: "Secret", type: "text", placeholder: "API_TOKEN" },
    { field: "secret_header", label: "Secret header", type: "text", placeholder: "Authorization" },
    {
      field: "secret_template",
      label: "Header value",
      type: "text",
      placeholder: "Bearer {secret}",
    },
    ...retryFields,
  ],
  bot: [
    { field: "bot", label: "Bot", type: "text", placeholder: "stub" },
    {
      field: "message",
      label: "Message",
      type: "area",
      placeholder: "Backup done: {{steps.upload.stdout}}",
    },
  ],
  agent: [
    { field: "repo", label: "Repository", type: "text", placeholder: "lasso, or scratch" },
    {
      field: "prompt",
      label: "Prompt",
      type: "area",
      placeholder: "Review the PR in {{input.url}}",
    },
    { field: "title", label: "Title", type: "text", placeholder: "pr-review: {{input.number}}" },
    { field: "wait", label: "Wait until done", type: "flag" },
    { field: "timeout_seconds", label: "Timeout (s)", type: "number", placeholder: "3600" },
  ],
  wait: [{ field: "seconds", label: "Seconds", type: "number", placeholder: "60" }],
  wait_event: [
    { field: "topic", label: "Topic", type: "text", placeholder: "approved" },
    { field: "timeout_seconds", label: "Timeout (s)", type: "number", placeholder: "86400" },
  ],
  job: [
    { field: "job", label: "Job", type: "text", placeholder: "nightly-backup" },
    { field: "input", label: "Input (JSON)", type: "area", placeholder: "{{input}}" },
  ],
  for_each: [
    {
      field: "items",
      label: "Items (JSON array)",
      type: "area",
      placeholder: "{{steps.list.json}}",
    },
    { field: "job", label: "Job per item", type: "text", placeholder: "process-one" },
    { field: "concurrency", label: "At a time", type: "number", placeholder: "4" },
  ],
}

const shown = (value: unknown): string =>
  value === undefined || value === null
    ? ""
    : typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : JSON.stringify(value)

/** A leaf step's fields as the editor holds them, strings all. */
const fieldsFrom = (step: LeafStep): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const { field } of fieldsOf[step.kind] ?? []) {
    if (field === "secrets") out[field] = ((step.secrets as Array<string>) ?? []).join(", ")
    else if (field === "headers")
      out[field] = Object.entries((step.headers as Record<string, string>) ?? {})
        .map(([key, value]) => `${key}: ${value}`)
        .join("\n")
    else if (field === "wait") out[field] = step.wait === true ? "true" : ""
    else if (field.startsWith("secret_")) {
      const header = step.secret_header as
        | { header?: string; secret?: string; template?: string }
        | undefined
      out[field] =
        field === "secret_name"
          ? (header?.secret ?? "")
          : field === "secret_header"
            ? (header?.header ?? "")
            : (header?.template ?? "")
    } else out[field] = shown(step[field])
  }
  return out
}

/** A spec's steps as drafts, keyed in order. */
export const draftsOf = (spec: JobSpec): ReadonlyArray<DraftStep> => {
  let n = 0
  return spec.steps.flatMap((step) =>
    step.kind === "parallel"
      ? step.steps.map((one) => ({
          key: `s${n++}`,
          kind: one.kind,
          name: one.name,
          group: step.name,
          fields: fieldsFrom(one),
        }))
      : [
          {
            key: `s${n++}`,
            kind: step.kind,
            name: step.name,
            group: "",
            fields: fieldsFrom(step),
          },
        ],
  )
}

/** A name not taken yet, from `base`: shell, shell-2, shell-3… */
export const freshName = (base: string, taken: ReadonlyArray<string>): string => {
  if (!taken.includes(base)) return base
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`
}

const namesOf = (drafts: ReadonlyArray<DraftStep>) => [
  ...drafts.map((one) => one.name),
  ...drafts.map((one) => one.group).filter((one) => one !== ""),
]

/** A new step of `kind` at the end, named so no other step has its name. */
export const addStep = (
  drafts: ReadonlyArray<DraftStep>,
  kind: StepKind,
  key: string,
): ReadonlyArray<DraftStep> => [
  ...drafts,
  {
    key,
    kind,
    name: freshName(kind.replace("_", "-"), namesOf(drafts)),
    group: "",
    fields: {},
  },
]

/** Takes a step out; a group left with one step is no group. */
export const removeStep = (
  drafts: ReadonlyArray<DraftStep>,
  key: string,
): ReadonlyArray<DraftStep> => lonelyOut(drafts.filter((one) => one.key !== key))

/** Moves a step one place up (-1) or down (+1). Its group goes with it only while it stays beside it. */
export const moveStep = (
  drafts: ReadonlyArray<DraftStep>,
  key: string,
  by: -1 | 1,
): ReadonlyArray<DraftStep> => {
  const at = drafts.findIndex((one) => one.key === key)
  const to = at + by
  if (at < 0 || to < 0 || to >= drafts.length) return drafts
  const next = [...drafts]
  const [moved] = next.splice(at, 1)
  next.splice(to, 0, moved!)
  // Moved out of its group's run: it leaves the group.
  const here = next[to]!
  const before = next[to - 1]
  const after = next[to + 1]
  const beside = here.group !== "" && (before?.group === here.group || after?.group === here.group)
  return lonelyOut(
    here.group === "" || beside
      ? next
      : next.map((one) => (one.key === key ? { ...one, group: "" } : one)),
  )
}

/** Puts a step beside the one above it: in that one's group, or a new group of the two. */
export const joinAbove = (
  drafts: ReadonlyArray<DraftStep>,
  key: string,
): ReadonlyArray<DraftStep> => {
  const at = drafts.findIndex((one) => one.key === key)
  if (at <= 0) return drafts
  const above = drafts[at - 1]!
  const group = above.group !== "" ? above.group : freshName("parallel", namesOf(drafts))
  return drafts.map((one, i) => (i === at || i === at - 1 ? { ...one, group } : one))
}

/** Takes a step out of its group; it then runs after the group. */
export const leaveGroup = (
  drafts: ReadonlyArray<DraftStep>,
  key: string,
): ReadonlyArray<DraftStep> => {
  const step = drafts.find((one) => one.key === key)
  if (!step || step.group === "") return drafts
  const rest = drafts.filter((one) => one.key !== key)
  const last = rest.map((one) => one.group).lastIndexOf(step.group)
  const next = [...rest]
  next.splice(last + 1, 0, { ...step, group: "" })
  return lonelyOut(next)
}

/** A group's new name, on every step in it. */
export const renameGroup = (
  drafts: ReadonlyArray<DraftStep>,
  from: string,
  to: string,
): ReadonlyArray<DraftStep> =>
  drafts.map((one) => (one.group === from ? { ...one, group: to } : one))

const lonelyOut = (drafts: ReadonlyArray<DraftStep>): ReadonlyArray<DraftStep> => {
  const count = new Map<string, number>()
  drafts.forEach((one, i) => {
    if (one.group === "") return
    // Only a run of neighbours counts as a group.
    const joined = drafts[i - 1]?.group === one.group || drafts[i + 1]?.group === one.group
    if (joined) count.set(one.group, (count.get(one.group) ?? 0) + 1)
  })
  return drafts.map((one) =>
    one.group !== "" && (count.get(one.group) ?? 0) < 2 ? { ...one, group: "" } : one,
  )
}

const num = (text: string | undefined): number | undefined => {
  const trimmed = (text ?? "").trim()
  if (trimmed === "") return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : Number.NaN
}

/** A draft step as the server takes it, or why not. */
const leafOf = (draft: DraftStep): LeafStep | string => {
  const f = draft.fields
  const out: Record<string, unknown> = { kind: draft.kind, name: draft.name.trim() }
  for (const spec of fieldsOf[draft.kind]) {
    const raw = f[spec.field] ?? ""
    if (spec.field.startsWith("secret_")) continue
    if (spec.type === "number") {
      const value = num(raw)
      if (value === undefined) continue
      if (Number.isNaN(value)) return `${draft.name}: ${spec.label} is a number`
      out[spec.field] = value
    } else if (spec.type === "flag") {
      if (raw === "true") out[spec.field] = true
    } else if (spec.type === "list") {
      const items = raw
        .split(/[,\s]+/)
        .map((one) => one.trim())
        .filter((one) => one !== "")
      if (items.length > 0) out[spec.field] = items
    } else if (spec.field === "headers") {
      const headers: Record<string, string> = {}
      for (const line of raw.split("\n")) {
        if (line.trim() === "") continue
        const colon = line.indexOf(":")
        if (colon <= 0) return `${draft.name}: a header is Name: value`
        headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
      }
      if (Object.keys(headers).length > 0) out.headers = headers
    } else if (raw.trim() !== "") out[spec.field] = raw
  }
  if (draft.kind === "http" && (f.secret_name ?? "").trim() !== "") {
    out.secret_header = {
      header: (f.secret_header ?? "").trim() || "Authorization",
      secret: (f.secret_name ?? "").trim(),
      ...((f.secret_template ?? "").trim() === ""
        ? {}
        : { template: (f.secret_template ?? "").trim() }),
    }
  }
  const missing: Partial<Record<StepKind, ReadonlyArray<string>>> = {
    shell: ["command"],
    http: ["url"],
    bot: ["bot", "message"],
    agent: ["repo", "prompt"],
    wait: ["seconds"],
    wait_event: ["topic", "timeout_seconds"],
    job: ["job"],
    for_each: ["items", "job"],
  }
  for (const field of missing[draft.kind] ?? []) {
    if (out[field] === undefined) {
      const label = fieldsOf[draft.kind].find((one) => one.field === field)?.label ?? field
      return `${draft.name || kindLabels[draft.kind]}: ${label} is needed`
    }
  }
  return out as LeafStep
}

export interface Settings {
  readonly oneAtATime: boolean
  /** As typed: seconds, or "" for none. */
  readonly timeout: string
}

/** The drafts folded back into a spec, or the first thing wrong with them. */
export const specOf = (
  drafts: ReadonlyArray<DraftStep>,
  settings: Settings,
): { readonly spec: JobSpec } | { readonly error: string } => {
  if (drafts.length === 0) return { error: "A job needs a step." }
  const steps: Array<Step> = []
  let group: { name: string; steps: Array<LeafStep> } | null = null
  for (const draft of drafts) {
    const leaf = leafOf(draft)
    if (typeof leaf === "string") return { error: leaf }
    if (draft.group === "") {
      group = null
      steps.push(leaf)
    } else if (group !== null && group.name === draft.group) {
      group.steps.push(leaf)
    } else {
      group = { name: draft.group, steps: [leaf] }
      steps.push({ kind: "parallel", name: draft.group, steps: group.steps })
    }
  }
  const timeout = num(settings.timeout)
  if (timeout !== undefined && (Number.isNaN(timeout) || timeout <= 0))
    return { error: "The timeout is a number of seconds." }
  return {
    spec: {
      steps,
      ...(settings.oneAtATime ? { one_at_a_time: true } : {}),
      ...(timeout === undefined ? {} : { timeout_seconds: timeout }),
    },
  }
}

// ---- words -----------------------------------------------------------------

/** One line saying what a step does. */
export const stepLine = (step: LeafStep): string => {
  const text = (field: string) => (typeof step[field] === "string" ? (step[field] as string) : "")
  switch (step.kind) {
    case "shell":
      return text("command")
    case "http":
      return `${text("method") || (step.body === undefined ? "GET" : "POST")} ${text("url")}`
    case "bot":
      return `${text("bot")}: ${text("message")}`
    case "agent":
      return `${text("repo")}: ${text("prompt")}`
    case "wait":
      return `for ${elapsed(Number(step.seconds ?? 0) * 1000)}`
    case "wait_event":
      return `for “${text("topic")}”, up to ${elapsed(Number(step.timeout_seconds ?? 0) * 1000)}`
    case "job":
      return `runs ${text("job")}`
    case "for_each":
      return `runs ${text("job")} per item${step.concurrency === undefined ? "" : `, ${shown(step.concurrency)} at a time`}`
    default:
      return ""
  }
}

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
    for_each: "For each",
  })[kind] ?? kind

const eventWords: Record<string, string> = {
  agent_idle: "an agent finishes",
  run_ended: "a job's run ends",
  bot_message: "a bot gets a message",
}

/** What fires a trigger, in words. */
export const triggerLine = (trigger: Pick<Trigger, "kind" | "config">): string => {
  const config = (trigger.config ?? {}) as Record<string, unknown>
  if (trigger.kind === "webhook") return "Webhook"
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

/** How long a run or step took, or has taken so far. */
export const tookOf = (started: number, ended: number | null, now: number): string =>
  elapsed(Math.max(0, (ended ?? now) - started))

/** A JSON text as the run's input: absent when blank, or why it is not JSON. */
export const inputOf = (
  text: string,
): { readonly input?: unknown } | { readonly error: string } => {
  if (text.trim() === "") return {}
  try {
    return { input: JSON.parse(text) as unknown }
  } catch {
    return { error: "The input is not JSON." }
  }
}
