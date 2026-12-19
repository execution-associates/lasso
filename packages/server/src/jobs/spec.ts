// What a job is: its steps, in order, and what may fire it. A job is saved
// as a spec (JSON); each run runs the spec of the revision it started on, so
// editing a job never changes a run that is going (DBOS replays a run's steps
// by their order, and a changed spec would replay wrong).
//
// Strings in a step may name what the run knows, as {{...}}:
//   {{input}}            the run's input (JSON), {{input.path.to.field}}
//   {{steps.NAME}}       a finished step's output (its stdout, or its JSON),
//                        {{steps.NAME.field}}
//   {{run.id}}, {{job.name}}
// A secret is never a template: a step names the secrets it needs, and they
// reach it only as environment variables (shell) or a header (http).
import { Schema } from "effect"
import { envNameRule } from "../fnox.ts"

const S = Schema
const optional = Schema.optionalKey

const Name = S.String.annotate({ description: "The step's name, unique in its job." })
const Secrets = S.Array(S.String).annotate({
  description:
    "Secrets for agents (Settings › Secrets) this step reads, by name; a shell step gets each as an environment variable of that name.",
})
const Retries = S.Number.annotate({ description: "Tries after the first, 0 to 10." })

export const ShellStep = S.Struct({
  kind: S.Literal("shell"),
  name: Name,
  command: S.String.annotate({ description: "Run by /bin/sh -c on lasso's machine." }),
  cwd: optional(S.String),
  secrets: optional(Secrets),
  timeout_seconds: optional(S.Number),
  retries: optional(Retries),
  backoff_seconds: optional(S.Number),
})

export const HttpStep = S.Struct({
  kind: S.Literal("http"),
  name: Name,
  url: S.String,
  method: optional(S.String),
  headers: optional(S.Record(S.String, S.String)),
  body: optional(S.String),
  /** A header set from a secret: `{secret}` in `template` is replaced by its value. */
  secret_header: optional(
    S.Struct({ header: S.String, secret: S.String, template: optional(S.String) }),
  ),
  timeout_seconds: optional(S.Number),
  retries: optional(Retries),
  backoff_seconds: optional(S.Number),
})

export const BotStep = S.Struct({
  kind: S.Literal("bot"),
  name: Name,
  bot: S.String,
  message: S.String,
})

export const AgentStep = S.Struct({
  kind: S.Literal("agent"),
  name: Name,
  /** A repo as list_repos names it, or "scratch". */
  repo: S.String,
  prompt: S.String,
  title: optional(S.String),
  /** Wait for the agent to go idle (herdr-core says so) before the next step. */
  wait: optional(S.Boolean),
  timeout_seconds: optional(S.Number),
})

export const WaitStep = S.Struct({
  kind: S.Literal("wait"),
  name: Name,
  seconds: S.Number,
})

export const WaitEventStep = S.Struct({
  kind: S.Literal("wait_event"),
  name: Name,
  /** What to wait for: send_run_event with this topic wakes it. */
  topic: S.String,
  timeout_seconds: S.Number,
})

export const ChildJobStep = S.Struct({
  kind: S.Literal("job"),
  name: Name,
  job: S.String.annotate({ description: "Another job's name." }),
  input: optional(S.String),
})

export const ForEachStep = S.Struct({
  kind: S.Literal("for_each"),
  name: Name,
  /** A JSON array, usually a template: {{steps.list}}. */
  items: S.String,
  job: S.String,
  concurrency: optional(S.Number),
})

export const LeafStep = S.Union([
  ShellStep,
  HttpStep,
  BotStep,
  AgentStep,
  WaitStep,
  WaitEventStep,
  ChildJobStep,
  ForEachStep,
])
export type LeafStep = typeof LeafStep.Type

/** Steps run side by side; the job goes on when every one has finished. */
export const ParallelStep = S.Struct({
  kind: S.Literal("parallel"),
  name: Name,
  steps: S.Array(LeafStep),
})

export const Step = S.Union([LeafStep, ParallelStep])
export type Step = typeof Step.Type

export const JobSpec = S.Struct({
  steps: S.Array(Step),
  /** A new run is refused while one is going. */
  one_at_a_time: optional(S.Boolean),
  timeout_seconds: optional(S.Number),
})
export type JobSpec = typeof JobSpec.Type

export const ScheduleConfig = S.Union([
  S.Struct({ cron: S.String, time_zone: S.String }),
  S.Struct({ once_at: S.String }),
  S.Struct({ every_seconds: S.Number }),
])
export type ScheduleConfig = typeof ScheduleConfig.Type

/** Which of lasso's events fires a job, and on what of it. */
export const EventKinds = ["agent_idle", "run_ended", "bot_message", "webhook"] as const
export const EventConfig = S.Struct({
  event: S.Literals(["agent_idle", "run_ended", "bot_message"]),
  /** Only events whose fields equal these: repo, bot, job, status. */
  match: optional(S.Record(S.String, S.String)),
})
export type EventConfig = typeof EventConfig.Type

export const TriggerKind = S.Literals(["schedule", "webhook", "event"])
export type TriggerKind = typeof TriggerKind.Type

export class SpecError extends Error {}

const stepName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

const checkLeaf = (step: LeafStep, names: Set<string>) => {
  if (!stepName.test(step.name)) {
    throw new SpecError(`${JSON.stringify(step.name)} is no step name: letters, digits, _ and -`)
  }
  if (names.has(step.name)) throw new SpecError(`two steps are named ${step.name}`)
  names.add(step.name)
  if (
    "retries" in step &&
    step.retries !== undefined &&
    !(step.retries >= 0 && step.retries <= 10)
  ) {
    throw new SpecError(`${step.name}: retries are 0 to 10`)
  }
  if ("secrets" in step) {
    for (const secret of step.secrets ?? []) {
      if (!envNameRule.test(secret))
        throw new SpecError(`${step.name}: ${secret} is no secret's name`)
    }
  }
  switch (step.kind) {
    case "shell":
      if (step.command.trim() === "") throw new SpecError(`${step.name}: a command is required`)
      return
    case "http":
      if (!/^https?:\/\//.test(step.url) && !step.url.includes("{{")) {
        throw new SpecError(`${step.name}: the url is http:// or https://`)
      }
      return
    case "bot":
      if (step.message.trim() === "") throw new SpecError(`${step.name}: a message is required`)
      return
    case "wait":
      if (!(step.seconds > 0 && step.seconds <= 30 * 86400)) {
        throw new SpecError(`${step.name}: a wait is 1 second to 30 days`)
      }
      return
    case "wait_event":
      if (!(step.timeout_seconds > 0 && step.timeout_seconds <= 30 * 86400)) {
        throw new SpecError(`${step.name}: a wait for an event times out in 1 second to 30 days`)
      }
      return
    case "for_each":
      if (step.concurrency !== undefined && !(step.concurrency >= 1 && step.concurrency <= 32)) {
        throw new SpecError(`${step.name}: concurrency is 1 to 32`)
      }
      return
    default:
      return
  }
}

/** Refuses a spec a run could not carry out: names, limits, empty steps. */
export function checkSpec(spec: JobSpec): JobSpec {
  if (spec.steps.length === 0) throw new SpecError("a job needs a step")
  if (spec.steps.length > 100) throw new SpecError("a job has at most 100 steps")
  const names = new Set<string>()
  for (const step of spec.steps) {
    if (step.kind === "parallel") {
      if (step.steps.length < 2) throw new SpecError(`${step.name}: a parallel step runs 2 or more`)
      if (!stepName.test(step.name)) throw new SpecError(`${step.name}: no step name`)
      if (names.has(step.name)) throw new SpecError(`two steps are named ${step.name}`)
      names.add(step.name)
      for (const branch of step.steps) checkLeaf(branch, names)
    } else checkLeaf(step, names)
  }
  return spec
}

/** Every secret a job's steps read, each once. */
export function secretsOf(spec: JobSpec): ReadonlyArray<string> {
  const all = new Set<string>()
  const add = (step: LeafStep) => {
    if ("secrets" in step) for (const one of step.secrets ?? []) all.add(one)
    if (step.kind === "http" && step.secret_header) all.add(step.secret_header.secret)
  }
  for (const step of spec.steps) {
    if (step.kind === "parallel") step.steps.forEach(add)
    else add(step)
  }
  return [...all]
}

/** What a template can read. */
export interface Scope {
  readonly input: unknown
  readonly steps: Readonly<Record<string, unknown>>
  readonly run: { readonly id: string }
  readonly job: { readonly name: string }
}

const at = (value: unknown, path: ReadonlyArray<string>): unknown => {
  let here = value
  for (const key of path) {
    if (here === null || typeof here !== "object") return undefined
    here = (here as Record<string, unknown>)[key]
  }
  return here
}

const shown = (value: unknown): string =>
  value === undefined || value === null
    ? ""
    : typeof value === "string"
      ? value
      : JSON.stringify(value)

/** A value as one shell word: single-quoted, its own quotes escaped. */
export const shellWord = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

/**
 * Fills a string's {{...}} from the run; an unknown name becomes "". A shell
 * command's are each quoted as one word (`quote`), so what a step wrote or a
 * webhook sent is never read as shell.
 */
export function fill(template: string, scope: Scope, quote?: (value: string) => string): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_, expression: string) => {
    const [root, ...path] = expression.split(".")
    const value =
      root === "input"
        ? shown(at(scope.input, path))
        : root === "steps"
          ? shown(at(scope.steps, path))
          : root === "run"
            ? shown(at(scope.run, path))
            : root === "job"
              ? shown(at(scope.job, path))
              : ""
    return quote ? quote(value) : value
  })
}
