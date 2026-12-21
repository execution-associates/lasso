// What a job is: a Bun script (main.ts) on lasso's SDK (`lasso/jobs`, sdk/),
// the packages it imports, and its settings. Each save is a revision, and a
// run runs the revision it started on, its packages pinned by that
// revision's bun.lock (build.ts), so editing a job never changes a run that
// is going.
import { checkJobUi, type JobUi } from "@lasso/protocol"
import { Schema } from "effect"
import { envNameRule } from "../fnox.ts"
import { shapeOf } from "./shape.ts"

const S = Schema
const optional = Schema.optionalKey

export const JobSettings = S.Struct({
  /** Secrets for agents (Settings › Secrets) the script reads, as `secrets.NAME`. */
  secrets: optional(S.Array(S.String)),
  /** The input a run gets when none is given (by hand, a schedule). */
  input: optional(S.Unknown),
  /** A new run is refused while one is going. */
  one_at_a_time: optional(S.Boolean),
  /** A run is stopped after this long, all its waiting included. */
  timeout_seconds: optional(S.Number),
  /**
   * How many times a failed run is run again by itself, 0 to 10: a new run of
   * the same input and revision. Not a cancelled or timed-out run, nor one
   * another run started (its parent's retries cover it).
   */
  retries: optional(S.Number),
  /** Seconds before the first of those, doubled for each after; 30 by default. */
  retry_backoff_seconds: optional(S.Number),
})
export type JobSettings = typeof JobSettings.Type

export const JobSpec = S.Struct({
  /** main.ts: `export default job({ run })`, from "lasso/jobs". */
  code: S.String,
  /** npm packages it imports, by name: a version or range ("^3.23"), pinned at save. */
  dependencies: optional(S.Record(S.String, S.String)),
  settings: optional(JobSettings),
  /** Its own UI tab: a json-render spec or an HTML document (@lasso/protocol's jobui.ts). */
  ui: optional(S.Unknown),
})
export type JobSpec = Omit<typeof JobSpec.Type, "ui"> & { readonly ui?: JobUi }

export const ScheduleConfig = S.Union([
  S.Struct({ cron: S.String, time_zone: S.String }),
  S.Struct({ once_at: S.String }),
  S.Struct({ every_seconds: S.Number }),
])
export type ScheduleConfig = typeof ScheduleConfig.Type

/** Which of lasso's events fires a job, and on what of it. */
export const EventConfig = S.Struct({
  event: S.Literals(["agent_idle", "run_ended", "ask_changed"]),
  /**
   * Only events whose fields equal these: agent_idle's repo and title,
   * run_ended's job and status, ask_changed's kind, source, state, asker and ask_id.
   */
  match: optional(S.Record(S.String, S.String)),
})
export type EventConfig = typeof EventConfig.Type

export const TriggerKind = S.Literals(["schedule", "webhook", "event"])
export type TriggerKind = typeof TriggerKind.Type

export class SpecError extends Error {}

const packageName = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const packageVersion = /^[A-Za-z0-9^~<>=*.+|\- :/@#]{1,100}$/

/** Refuses a spec a run could not carry out. */
export function checkSpec(spec: JobSpec): JobSpec {
  if (spec.code.trim() === "") throw new SpecError("a job needs its script")
  if (spec.code.length > 512 * 1024) throw new SpecError("a script is at most 512 KB")
  // Bun runs prebuilt bundles as JavaScript even when the file is main.ts.
  // Check before advancing the live revision, not just during installation.
  const bundled = /^(?:\uFEFF)?(?:#![^\n]*\n)?\s*\/\/[ \t]*@bun\b/.test(spec.code)
  if (bundled || spec.code.includes("workflow"))
    shapeOf(
      spec.code,
      (message) => {
        throw new SpecError(message)
      },
      bundled,
    )
  for (const [name, version] of Object.entries(spec.dependencies ?? {})) {
    if (!packageName.test(name) || name === "lasso") {
      throw new SpecError(`${JSON.stringify(name)} is no package lasso installs`)
    }
    if (!packageVersion.test(version)) {
      throw new SpecError(`${name}: ${JSON.stringify(version)} is no version`)
    }
  }
  for (const secret of spec.settings?.secrets ?? []) {
    if (!envNameRule.test(secret)) throw new SpecError(`${secret} is no secret's name`)
  }
  const timeout = spec.settings?.timeout_seconds
  if (timeout !== undefined && !(timeout >= 1 && timeout <= 30 * 86400)) {
    throw new SpecError("timeout_seconds is 1 second to 30 days")
  }
  const retries = spec.settings?.retries
  if (retries !== undefined && !(Number.isInteger(retries) && retries >= 0 && retries <= 10)) {
    throw new SpecError("retries is a whole number, 0 to 10")
  }
  if (spec.ui !== undefined) {
    const problem = checkJobUi(spec.ui)
    if (problem) throw new SpecError(`ui: ${problem}`)
  }
  const backoff = spec.settings?.retry_backoff_seconds
  if (backoff !== undefined && !(backoff >= 0 && backoff <= 86400)) {
    throw new SpecError("retry_backoff_seconds is 0 to a day (86400)")
  }
  return spec
}

/** Seconds before a run's retry when the try that failed was `attempt` (1 for the first). */
export function retryDelaySeconds(settings: JobSettings, attempt: number): number {
  const first = settings.retry_backoff_seconds ?? 30
  return Math.min(first * 2 ** Math.max(attempt - 1, 0), 86400)
}

export const secretsOf = (spec: JobSpec): ReadonlyArray<string> => spec.settings?.secrets ?? []

const scanner = new Bun.Transpiler({ loader: "ts" })

/** Ask Bun which modules the script loads. Diagram labels aren't imports. */
export function importsOf(code: string): ReadonlyArray<string> {
  const names = new Set<string>()
  let imports
  try {
    imports = scanner.scanImports(code)
  } catch (error) {
    // Invalid drafts still open in the editor; build.ts reports the syntax error.
    if (error instanceof BuildMessage || error instanceof AggregateError) return []
    throw error
  }
  for (const { path: spec, kind } of imports) {
    if (kind !== "import-statement" && kind !== "dynamic-import") continue
    if (/^(\.|\/|node:|bun(:|$))/.test(spec)) continue
    const parts = spec.split("/")
    const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!
    if (name !== "lasso") names.add(name)
  }
  return [...names]
}

/** A new job's script, when create_job is given none. */
export const starterScript = `import { job } from "lasso/jobs"

export default job({
  async run({ input, step, log }) {
    const now = await step("hello", { description: "Record the current time" }, () => new Date().toISOString())
    log("hello at", now, "with", input)
  },
})
`
