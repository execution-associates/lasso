// What a job is: a Bun script (main.ts) on throne's SDK (`throne/jobs`, sdk/),
// the packages it imports, and its settings. Each save is a revision, and a
// run runs the revision it started on, its packages pinned by that
// revision's bun.lock (build.ts), so editing a job never changes a run that
// is going.
import { checkJobUi, FORMER_NAME, type JobUi } from "@throne/protocol"
import { Schema } from "effect"
import { isBuiltin } from "node:module"
import { envNameRule } from "../fnox.ts"
import { sdkNames } from "./former-name.ts"
import { shapeOf } from "./shape.ts"

const S = Schema
const optional = Schema.optionalKey

export const JobSettings = S.Struct({
  /** Secrets for agents (Settings › Connections › Secrets) the script reads, as `secrets.NAME`. */
  secrets: optional(S.Array(S.String)),
  /**
   * The webhooks it pushes to, by the name its script has for each
   * (`hooks.ORDERS.push`). Given by the webhook's name or id, or as one to make
   * when there is none of that name; kept by its id, so it may be renamed.
   */
  hooks: optional(
    S.Record(
      S.String,
      S.Union([
        S.String,
        S.Struct({
          name: S.String,
          to: optional(S.Record(S.String, S.String)),
          instructions: optional(S.String),
        }),
      ]),
    ),
  ),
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

/**
 * A job that fires a bot (bot-target.ts): each run hands the bot its prompt,
 * or for a watch runs its command in the bot's folder where the bot runs and
 * hands the bot what it printed. Its script is always `botTargetCode`.
 */
export const BotTarget = S.Struct({
  /** The bot's name. */
  bot: S.String,
  /** The job's name as the bot knows it (job_list). */
  name: S.String,
  /** The prompt; with a command, the context shown above its output. */
  message: S.String,
  /** The zone the bot's line stamps its times in, and its cron is read in. */
  time_zone: S.String,
  /** A watch's shell line, run in the bot's folder. */
  command: optional(S.String),
  /** A watch's: seconds before its command is killed (1 to 900). */
  timeout_seconds: optional(S.Number),
  /** Who made it: one of the bot's owners, or the bot itself (job_create). */
  created_by: optional(S.Literals(["owner", "bot"])),
})
export type BotTarget = typeof BotTarget.Type

/** The script shown for a job that fires a bot. Throne does what it says itself (runner.ts's firePart). */
export const botTargetCode = `// Fires the bot its spec's bot names: its prompt, or its watch's command's output.
import { job } from "throne/jobs"

export default job({ run: (ctx) => ctx.botJob() })
`

/**
 * A job that is a program kept running (services.ts), not one that runs and
 * ends: its default export has `fetch`, `run` or both, or it only keeps going.
 */
export const ServiceSpec = S.Struct({
  /** The loopback port its `fetch` is served on; "auto" picks one and keeps it. */
  port: optional(S.Union([S.Number, S.Literal("auto")])),
  /** What answers 2xx while it is well: /healthz when it has a port. */
  health: optional(S.Struct({ http: S.String })),
  /** Plain values for its environment; secrets go in settings.secrets. */
  env: optional(S.Record(S.String, S.String)),
  /** When it is started again after it ends. */
  restart: optional(S.Literals(["always", "on_failure", "never"])),
})
export type ServiceSpec = typeof ServiceSpec.Type

export const JobSpec = S.Struct({
  /** main.ts: `export default job({ run })`, from "throne/jobs". */
  code: S.String,
  /** Its other files, by their path beside main.ts. */
  files: optional(S.Record(S.String, S.String)),
  /** A job that fires a bot: its code is then botTargetCode. */
  bot: optional(BotTarget),
  /** npm packages it imports, by name: a version or range ("^3.23"), pinned at save. */
  dependencies: optional(S.Record(S.String, S.String)),
  settings: optional(JobSettings),
  /** Kept running, instead of run and ended. */
  service: optional(ServiceSpec),
  /** Its own UI tab: a json-render spec or an HTML document (@throne/protocol's jobui.ts). */
  ui: optional(S.Unknown),
})
export type JobSpec = Omit<typeof JobSpec.Type, "ui"> & { readonly ui?: JobUi }

export const ScheduleConfig = S.Union([
  S.Struct({ cron: S.String, time_zone: S.String }),
  S.Struct({ once_at: S.String }),
  S.Struct({ every_seconds: S.Number }),
])
export type ScheduleConfig = typeof ScheduleConfig.Type

/** Which of throne's events fires a job, and on what of it. */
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

/** The file `code` is. */
export const mainFile = "main.ts"
const filesCap = 2 * 1024 * 1024

/** Every file a job is written as, main.ts first. */
export const filesOf = (spec: Pick<JobSpec, "code" | "files">): Record<string, string> => ({
  [mainFile]: spec.code,
  ...spec.files,
})

/** A path inside the job's folder that throne does not write itself. */
function checkPath(path: string): void {
  const parts = path.split("/")
  const plain = parts.every((part) => /^[A-Za-z0-9_@[\]-][A-Za-z0-9_.@[\]-]*$/.test(part))
  if (!plain || path.length > 200) {
    throw new SpecError(`${JSON.stringify(path)} is no path for a job's file (such as lib/read.ts)`)
  }
  const own = [mainFile, "package.json", "tsconfig.json", "bun.lock", "bunfig.toml"]
  if (own.includes(path) || parts.includes("node_modules")) {
    throw new SpecError(`${path} is throne's to write`)
  }
}

export interface Edit {
  readonly file?: string
  readonly old: string
  readonly new: string
}

/** The files with each edit made in turn; its `old` must be there exactly once. */
export function editFiles(
  files: Readonly<Record<string, string>>,
  edits: ReadonlyArray<Edit>,
): Record<string, string> {
  const next = { ...files }
  for (const [index, edit] of edits.entries()) {
    const file = edit.file ?? mainFile
    const text = next[file]
    if (text === undefined) throw new SpecError(`edit ${index + 1}: there is no ${file}`)
    const found = edit.old === "" ? 0 : text.split(edit.old).length - 1
    if (found !== 1) {
      throw new SpecError(`edit ${index + 1}: old is in ${file} ${found} times, not once`)
    }
    // A function, or a "$&" in the new text would be read as a pattern.
    next[file] = text.replace(edit.old, () => edit.new)
  }
  return next
}

/** Refuses a spec a run could not carry out. */
function checkBotTarget(target: BotTarget): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(target.bot)) {
    throw new SpecError(`bot: ${JSON.stringify(target.bot)} is no bot's name`)
  }
  if (target.name.trim() === "" || target.name.length > 64) {
    throw new SpecError("bot.name is 1 to 64 characters")
  }
  if (target.message.length > 16000) throw new SpecError("bot.message is at most 16000 characters")
  if (target.time_zone.trim() === "") throw new SpecError("bot.time_zone is an IANA zone")
  const command = target.command
  if (command !== undefined && (command.trim() === "" || command.length > 4000)) {
    throw new SpecError("bot.command is 1 to 4000 characters")
  }
  if (command === undefined && target.message.trim() === "") {
    throw new SpecError("a bot's job needs a message (its prompt) or a command")
  }
  const timeout = target.timeout_seconds
  if (timeout !== undefined && !(Number.isInteger(timeout) && timeout >= 1 && timeout <= 900)) {
    throw new SpecError("bot.timeout_seconds is 1 to 900")
  }
}

/** What throne sets itself, under either of its names. */
const taken = new RegExp(`^(THRONE|${FORMER_NAME})_|^(PORT|HOST|STATE_DIR|PATH|HOME)$`, "i")

function checkService(spec: JobSpec): void {
  const { service, settings } = spec
  if (service === undefined) return
  if (spec.bot !== undefined) throw new SpecError("a bot's job is no service")
  for (const name of ["timeout_seconds", "retries", "one_at_a_time"] as const) {
    if (settings?.[name]) throw new SpecError(`a service keeps running: it takes no ${name}`)
  }
  const { port, health, env } = service
  if (typeof port === "number" && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) {
    throw new SpecError('service.port is "auto" or 1024 to 65535')
  }
  if (health !== undefined && port === undefined) {
    throw new SpecError("service.health needs a port to ask")
  }
  if (health !== undefined && !health.http.startsWith("/")) {
    throw new SpecError('service.health.http is a path, such as "/healthz"')
  }
  for (const [name, value] of Object.entries(env ?? {})) {
    if (!envNameRule.test(name) || taken.test(name)) {
      throw new SpecError(`service.env: ${name} is throne's, or no variable's name`)
    }
    if (/^(op:\/\/|env:)/.test(value)) {
      throw new SpecError(`service.env: ${name} is a secret; name it in settings.secrets`)
    }
  }
}

export function checkSpec(spec: JobSpec): JobSpec {
  checkService(spec)
  if (spec.bot !== undefined) {
    checkBotTarget(spec.bot)
    spec = { ...spec, code: botTargetCode }
  }
  if (spec.code.trim() === "") throw new SpecError("a job needs its script")
  if (spec.code.length > 512 * 1024) throw new SpecError("a script is at most 512 KB")
  let size = spec.code.length
  for (const [path, text] of Object.entries(spec.files ?? {})) {
    checkPath(path)
    size += text.length
  }
  const paths = [mainFile, ...Object.keys(spec.files ?? {})]
  const folder = paths.find((path) => paths.some((other) => other.startsWith(`${path}/`)))
  if (folder !== undefined) throw new SpecError(`${folder} is both a file and a folder`)
  if (size > filesCap) throw new SpecError("a job's files are at most 2 MB together")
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
    if (!packageName.test(name) || sdkNames.includes(name)) {
      throw new SpecError(`${JSON.stringify(name)} is no package throne installs`)
    }
    if (!packageVersion.test(version)) {
      throw new SpecError(`${name}: ${JSON.stringify(version)} is no version`)
    }
  }
  const packages = [
    ...Object.keys(spec.dependencies ?? {}),
    ...Object.entries(filesOf(spec)).flatMap(([path, text]) =>
      /\.[cm]?[jt]sx?$/.test(path) ? importsOf(text) : [],
    ),
  ]
  if (packages.length > 0) {
    throw new SpecError(
      `it runs unsandboxed, so it takes no npm packages: ${[...new Set(packages)].join(", ")}`,
    )
  }
  for (const secret of spec.settings?.secrets ?? []) {
    if (!envNameRule.test(secret)) throw new SpecError(`${secret} is no secret's name`)
  }
  for (const name of Object.keys(spec.settings?.hooks ?? {})) {
    if (!/^[A-Za-z_$][\w$]{0,63}$/.test(name))
      throw new SpecError(`${JSON.stringify(name)} is no name a script can call a webhook by`)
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

/** A job's webhooks as they are kept: each binding's name with the webhook's id. */
export const hooksOf = (spec: JobSpec): ReadonlyArray<readonly [string, string]> =>
  Object.entries(spec.settings?.hooks ?? {}).flatMap(([name, ref]) =>
    typeof ref === "string" ? [[name, ref] as const] : [],
  )

const scanner = new Bun.Transpiler({ loader: "ts" })

/** The npm packages a script imports: not Bun's and Node's own modules, `fs` as much as `node:fs`. */
export const importsOf = (code: string): ReadonlyArray<string> =>
  importNames(code).filter((name) => !isBuiltin(name))

/** Ask Bun which modules the script loads. Diagram labels aren't imports. */
export function importNames(code: string): ReadonlyArray<string> {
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
    if (!sdkNames.includes(name)) names.add(name)
  }
  return [...names]
}

/** A new job's script, when create_job is given none. */
export const starterScript = `import { job } from "throne/jobs"

export default job({
  async run({ input, step, log }) {
    const now = await step("hello", { description: "Record the current time" }, () => new Date().toISOString())
    log("hello at", now, "with", input)
  },
})
`
