// Jobs as actions (/api/jobs… and the tools of the same names): jobs, their
// triggers, and their runs with steps and logs. A webhook's key or secret is
// answered once, when it is made, rotated or given another auth kind, and
// never listed.
import { jobUiHelp, type JobUi } from "@throne/protocol"
import { randomBytes } from "node:crypto"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "../actions.ts"
import { AlertRule, type JobAlerts } from "./alerts.ts"
import { type JobRunner, runLog } from "./runner.ts"
import type { Services } from "./services.ts"
import { shapeOf, type ShapeStep } from "./shape.ts"
import {
  checkSpec,
  type Edit,
  editFiles,
  EventConfig,
  filesOf,
  hooksOf,
  importsOf,
  JobSettings,
  type JobSpec,
  mainFile,
  ScheduleConfig,
  secretsOf,
  ServiceSpec,
  SpecError,
  starterScript,
} from "./spec.ts"
import { type HookDeps, serveJobHook, signedHeaders } from "./hook.ts"
import {
  type HookAuth,
  type Job,
  JobError,
  type JobStore,
  type OwnerKind,
  type RunStatus,
} from "./store.ts"

const S = Schema
const optional = Schema.optionalKey

// A GET's arguments come as the query's strings.
const Count = S.Union([S.Number, S.String])
const Flag = S.Union([S.Boolean, S.String])
const count = (value: number | string | undefined) =>
  value === undefined || value === "" ? undefined : Number(value)
const flag = (value: boolean | string | undefined) => value === true || value === "true"

const refused = (error: unknown): never => {
  if (error instanceof JobError) throw new ActionError(error.message, error.status)
  if (error instanceof SpecError) throw new ActionError(error.message, 400)
  throw error
}

const guarded =
  <A, R>(run: (args: A) => Promise<R>) =>
  async (args: A): Promise<R> => {
    try {
      return await run(args)
    } catch (error) {
      return refused(error)
    }
  }

const scriptHelp =
  'For Shape, import type { Workflow } from "throne/jobs" and export const workflow = [{id:"read", description:"Read notes"}, {id:"save", description:"Record totals", step:"window"}] satisfies Workflow. This literal array is display only. Link step to a real replay key for timing. Omit next to continue, set next:{} to stop, or next:{"More":"read","Done":"save"} to branch or loop. ' +
  'Use a short, literal description on each SDK call, e.g. step("window", {description: "Record delivery totals"}, fn). Shape shows this instead of the replay key. For sleep and waitFor use the second argument, bot, run and map the third, and agent its options. ' +
  'A job is a Bun script, main.ts: `import { job } from "throne/jobs"; export default job({ async run({ input, step, sleep, waitFor, bot, agent, run, map, hooks, secrets, log, self }) { ... } })`. step(name, [{retries, backoff_seconds, timeout_seconds}], fn) runs fn once per run and keeps its answer (JSON, up to 1 MB): a replay (after a sleep, a wait, a restart) answers it without running it again, so keep what touches the world in steps, and code outside them the same on every replay. Steps may run side by side (Promise.all) and share names; when branches begin with other work than a step, or take from one queue, use map, and make a step branches share before them. map(items, async (item, index) => ..., {concurrency, max}) runs a function over an array however long it turns out to be, concurrency (4) at a time, its steps kept each on its own: read the items in a step first; past max items it fails before any starts. sleep("2h") and waitFor(topic, {timeout: "1d"}) wait with the script stopped (send_run_event wakes a waitFor); bot(name, text) messages a bot once; agent({repo, prompt}) starts an agent, .done() waits until it stops working; run(job, input) and map(job, items, {concurrency}) run other jobs and wait for them. hooks.NAME.push(text or {id, title, from, text, note, data, facts}) pushes to a webhook its settings bind as NAME, which takes it to a bot, an agent, Duet, a Claude project or the log: no key or address, sent once, and the same id is taken once (note: what the target reads in place of a long text). secrets.NAME has each secret its settings name; their values are cut out of everything throne keeps. Bun\'s own `$` runs shell commands. It takes no npm packages, only its own files and the modules Bun and Node come with. It runs on this machine as throne\'s user. A restart of throne never fails a run: the part it cut off runs again when throne starts. step\'s retries try one step again; settings.retries runs a whole failed run again.'

const triggerHelp =
  'schedule: {cron: "30 7 * * 1-5", time_zone: "America/Los_Angeles"} | {once_at: ISO time} | {every_seconds}; webhook: {} (answers its key or secret once; auth says how callers prove themselves); event: {event: "agent_idle" | "run_ended" | "ask_changed", match?: {repo, title, job, status, kind, source, state, asker, ask_id}}; an ask_changed run\'s input carries the change\'s ask_id, kind (raised, revised, answered, dismissed, reopened, expired, withdrawn), source (agent or bot), state, asker and the whole ask (alert: true on throne\'s own notices, which take no answer)'

export function jobActions(deps: {
  readonly store: JobStore
  readonly runner: JobRunner
  /** What keeps the service jobs running. */
  readonly services?: Services
  readonly alerts?: JobAlerts
  /** Who is making a job: an agent's terminal, else the person. */
  readonly owner?: () => { kind: OwnerKind; name: string }
  /** What the webhooks are served with (hook.ts): test_webhook sends through it. */
  readonly hooks?: HookDeps
  /** The webhooks a job names, each by its id: made when it says how and there is none, else refused. */
  readonly bind?: (
    given: NonNullable<JobSettings["hooks"]>,
    /** The ids it is bound to already: one whose webhook is gone does not stop another change. */
    had: ReadonlyArray<string>,
    /** The job, when there is one already: a webhook that starts it is refused. */
    job?: { readonly id: string; readonly name: string },
  ) => Promise<Record<string, string>>
  /** What the webhooks with these ids are called now; one that is gone is left out. */
  readonly hookNames?: (ids: ReadonlyArray<string>) => Promise<ReadonlyMap<string, string>>
}): ReadonlyArray<ThroneAction> {
  const { store, runner, services } = deps
  const Auth = S.Literals(["bearer", "standard", "github"]).annotate({
    description:
      "A webhook's auth kind. bearer (the default): POST with authorization: Bearer <key>. standard: Standard Webhooks, signed with its whsec_ secret (webhook-id, webhook-timestamp within 5 minutes, webhook-signature v1,<base64 HMAC-SHA256 of id.timestamp.body>); a webhook-id seen before is refused (409). github: GitHub's X-Hub-Signature-256 (sha256=<hex HMAC-SHA256 of the body>) with its secret, set as the GitHub webhook's secret; an X-GitHub-Delivery seen before is refused (409).",
  })
  /** A webhook's key or secret as it is answered, this once. */
  const answered = (id: string, key: string, auth: HookAuth) => ({
    webhook: { path: `/hooks/jobs/${id}`, key, auth },
  })
  const owner = deps.owner ?? (() => ({ kind: "person" as const, name: "you" }))
  // The index polls every job. Parse a revision once, retaining no source or AST.
  const shapes = new Map<string, readonly ShapeStep[]>()
  const shape = (id: string, revision: number, code: string) => {
    const key = `${id}:${revision}`
    const cached = shapes.get(key)
    if (cached) return cached
    const steps = shapeOf(code)
    if (shapes.size >= 256) shapes.delete(shapes.keys().next().value!)
    shapes.set(key, steps)
    return steps
  }
  /** Settings as they are kept: each webhook by its id. */
  const bound = async <T extends JobSettings | undefined>(settings: T, job?: Job): Promise<T> => {
    const was = job?.spec
    if (settings?.hooks === undefined) return settings
    if (!deps.bind) throw new JobError("webhooks cannot be bound yet", 503)
    return {
      ...settings,
      hooks: await deps.bind(settings.hooks, was ? hooksOf(was).map(([, id]) => id) : [], job),
    }
  }
  const hooksView = async (spec: JobSpec) => {
    const hooks = hooksOf(spec)
    if (hooks.length === 0) return []
    const names = (await deps.hookNames?.(hooks.map(([, id]) => id))) ?? new Map<string, string>()
    return hooks.map(([as, id]) => ({ as, id, name: names.get(id) ?? null }))
  }
  const serviceView = async (job: Job) =>
    job.spec.service ? { service: (await services?.views())?.get(job.id) ?? null } : {}
  const jobView = async (ref: string) => {
    const job = await store.must(ref)
    const view = (await store.list()).find((one) => one.id === job.id)!
    return {
      job: {
        ...view,
        secrets: secretsOf(view.spec),
        hooks: await hooksView(view.spec),
        shape: shape(view.id, view.revision, view.spec.code),
        imports: importsOf(view.spec.code),
        build: (await store.buildOf(job.id, job.revision)) ?? null,
        ...(await serviceView(view)),
      },
    }
  }
  /**
   * Waits for a service to come up as it now is. One that does not says why,
   * with the end of its log; when it ran well before (`back`), that revision
   * is made live again.
   */
  const cameUp = async (jobId: string, back?: number) => {
    const job = await store.must(jobId)
    if (!services || !job.spec.service || !job.enabled) return {}
    const how = await services.settled(job.id, job.revision)
    if (how === undefined || how.ok) return {}
    const failed = job.revision
    // The run that failed: by now the service may have started the next.
    const run = how.run ?? (await store.runs({ job: job.id, limit: 1 }))[0]?.id
    const log = run ? (await store.readLog(run, runLog)).split("\n").slice(-40).join("\n") : ""
    if (back === undefined) return { unhealthy: { error: how.error, log } }
    // Put back as a new revision, so the live one is always the newest.
    const rejected = await release(job, await store.specAt(job.id, back))
    if (rejected) return { unhealthy: { error: how.error, log } }
    await services.settled(job.id, (await store.must(job.id)).revision)
    return { rolled_back: { revision: failed, to: back, error: how.error, log } }
  }
  /** Saved and built: a revision whose packages did not install says why, and runs fail until fixed. */
  const saved = async (id: string) => {
    const job = await store.must(id)
    await runner.build(job.id, job.revision)
    const up = await cameUp(job.id)
    return { ...(await jobView(job.id)), ...up }
  }
  /** Builds a new revision and makes it live; when it does not build, the job stays as it was. */
  const release = async (current: Job, spec: JobSpec) => {
    const revision = await store.draft(current.id, spec, current.revision)
    try {
      const build = await runner.build(current.id, revision)
      if (!build.ok) {
        await store.discard(current.id, revision)
        return { error: build.error ?? "it did not build" }
      }
      await store.promote(current.id, revision, current.revision)
      return undefined
    } catch (error) {
      await store.discard(current.id, revision).catch(() => undefined)
      throw error
    }
  }
  /** Refuses what a job cannot become: a service with triggers, or on another's port. */
  const fits = async (current: Job, spec: JobSpec) => {
    if (spec.service && !current.spec.service) {
      const { triggers } = (await store.list()).find((one) => one.id === current.id)!
      if (triggers.length > 0) {
        throw new JobError("nothing fires a service: remove its triggers first", 409)
      }
    }
    await services?.checkPort(spec.service?.port, current.id)
  }
  /** Whether it is a service that runs well now: then a change that does not is undone. */
  const well = async (current: Job) =>
    current.enabled && (await services?.views())?.get(current.id)?.state === "healthy"
  /** What a job's files become: code is main.ts, a null file goes, edits come last. */
  const written = (
    had: Readonly<Record<string, string>>,
    code: string | undefined,
    files: Readonly<Record<string, string | null>> | undefined,
    edits: ReadonlyArray<Edit> = [],
  ): Pick<JobSpec, "code" | "files"> => {
    if (code !== undefined && files?.[mainFile] !== undefined) {
      throw new JobError(`give ${mainFile} in code or in files, not both`)
    }
    const next: Record<string, string> = {
      ...had,
      ...(code === undefined ? {} : { [mainFile]: code }),
    }
    for (const [path, text] of Object.entries(files ?? {})) {
      if (text === null) delete next[path]
      else next[path] = text
    }
    const { [mainFile]: main, ...others } = editFiles(next, edits)
    if (main === undefined) throw new JobError(`a job needs its ${mainFile}`)
    return { code: main, ...(Object.keys(others).length === 0 ? {} : { files: others }) }
  }
  const checked = async (spec: JobSpec) => {
    const { ok, error } = await runner.check(checkSpec(spec))
    return { check: { ok, ...(error === undefined ? {} : { error }) } }
  }
  const Files = S.Record(S.String, S.NullOr(S.String)).annotate({
    description:
      'Its files by path, {"main.ts": ..., "lib/read.ts": ...}, up to 2 MB together; import them as "./lib/read.ts". Only those given change, and null removes one. code is the same as main.ts.',
  })
  const Dependencies = S.Record(S.String, S.String).annotate({
    description: "npm packages by name and version. A job takes none yet: any is refused.",
  })
  const Check = S.Boolean.annotate({
    description:
      "Only build it and answer check: {ok, error}, saving nothing. It finds syntax errors and imports that do not resolve, not type errors.",
  })
  const Settings = JobSettings.annotate({
    description:
      'secrets: names of Settings › Connections › Secrets it reads; hooks: the webhooks it pushes to, each under the name its script has for it, {"ORDERS": "shop-orders"} by the webhook\'s name (list_webhooks), or {"ORDERS": {"name": "shop-orders", "to": {"duet": "Claude"}}} (or {"project": "<Claude project>"}, {"bot": ...}, {"agent": ...}) to make it when there is none; input: the input a run gets when none is given; one_at_a_time; timeout_seconds; retries: 0 to 10, how many times a failed run runs again by itself, as a new run (trigger_kind retry, forked_from the one that failed, attempt one more), a restart in between or not (not a cancelled or timed-out run, nor one another run started); retry_backoff_seconds: 0 to 86400, seconds before the first retry, doubled for each after (30 by default). A retry waits while a one_at_a_time job has a run going; a failed-run alert is sent only when the last try fails.',
  })
  const Service = ServiceSpec.annotate({
    description:
      'Makes it a service: a program kept running, not one that runs and ends. The default export of main.ts has fetch (as a Hono app has, served on 127.0.0.1 at port), run({ secrets, input, hooks, decide, bot, log, ... }) that keeps going, or both; or there is none and the script just keeps running. port: "auto" (kept once chosen) or a number, needed for fetch; health: {http: "/healthz"} by default when it has a port, asked every 10 seconds; env: plain values; restart: "always" (default), "on_failure" or "never". It gets PORT and STATE_DIR, a folder of its own that outlives revisions. In it step only runs its fn, sleep waits, and waitFor, run and triggers are not there. enabled starts and stops it, restart_service starts it again. Saving waits until it is healthy: when an update is not, the revision before is put back and rolled_back says why, with its log.',
  })
  const Ui = S.NullOr(S.Unknown).annotate({
    description:
      "The job's UI tab: {spec: a json-render spec} or {html: a whole document}; null removes it (update_job).",
  })
  return [
    action({
      name: "list_jobs",
      description:
        "Throne's jobs: each one's name, whether it is on, its script, its triggers with when each next fires, its last five runs, and how a service is (service: state, since, port, restarts, last_exit).",
      method: "GET",
      path: "jobs",
      run: async () => {
        const up = await services?.views()
        const jobs = (await store.list()).map((job) => ({
          ...job,
          ...(job.spec.service ? { service: up?.get(job.id) ?? null } : {}),
          shape: shape(job.id, job.revision, job.spec.code),
        }))
        return { jobs }
      },
    }),
    action({
      name: "get_job",
      description:
        "One job by its name or id: its script, its shape (the steps it names), its packages and how they installed, triggers, secrets and last runs.",
      method: "GET",
      path: "jobs/:job",
      input: S.Struct({ job: S.String }),
      run: guarded(({ job }) => jobView(job)),
    }),
    action({
      name: "create_job",
      description: `Make a job. name: 1 to 64 letters, digits, spaces, _, . and -. code: its script (a starter when left out). ${scriptHelp} Saving builds it; build says how that went. Add what fires it with add_trigger; run_job runs it now. ${jobUiHelp}`,
      method: "POST",
      path: "jobs",
      input: S.Struct({
        name: S.String,
        description: optional(S.String),
        code: optional(S.String),
        files: optional(Files),
        dependencies: optional(Dependencies),
        settings: optional(Settings),
        service: optional(Service),
        ui: optional(Ui),
        enabled: optional(S.Boolean),
        check: optional(Check),
      }),
      run: guarded(async ({ code, files, dependencies, settings, service, ui, check, ...rest }) => {
        const who = owner()
        const text = written({ [mainFile]: starterScript }, code, files)
        const spec: JobSpec = {
          ...text,
          ...(dependencies === undefined ? {} : { dependencies }),
          ...(settings === undefined ? {} : { settings }),
          ...(service === undefined ? {} : { service }),
          ...(ui === undefined || ui === null ? {} : { ui: ui as JobUi }),
        }
        if (check === true) return checked(spec)
        await services?.checkPort(service?.port)
        const job = await store.create({
          ...rest,
          spec: settings === undefined ? spec : { ...spec, settings: await bound(settings) },
          owner_kind: who.kind,
          owner: who.name,
        })
        return saved(job.id)
      }),
    }),
    action({
      name: "update_job",
      description:
        "Change a job: its name, description, whether it is on (enabled), or its code, files, settings or ui. For a small change give edits. A change to what it runs is a new revision, built before it goes live: when it does not build, nothing changes and rejected says why. Runs going keep the revision they started on. " +
        jobUiHelp,
      method: "PATCH",
      path: "jobs/:job",
      input: S.Struct({
        job: S.String,
        name: optional(S.String),
        description: optional(S.String),
        enabled: optional(S.Boolean),
        code: optional(S.String),
        files: optional(Files),
        dependencies: optional(Dependencies),
        edits: optional(
          S.Array(S.Struct({ file: optional(S.String), old: S.String, new: S.String })).annotate({
            description:
              "Replacements made in turn, after code and files: old must occur exactly once in file (main.ts when left out).",
          }),
        ),
        revision: optional(
          S.Number.annotate({
            description:
              "The revision this change was written against (get_job's): refused when the job has a newer one.",
          }),
        ),
        settings: optional(Settings),
        service: optional(Service),
        ui: optional(Ui),
        check: optional(Check),
      }),
      run: guarded(
        async ({
          job,
          code,
          files,
          dependencies,
          edits,
          revision,
          settings,
          service,
          ui,
          check,
          ...patch
        }) => {
          const current = await store.must(job)
          const base = revision ?? current.revision
          if (base !== current.revision) {
            throw new JobError(
              `${current.name} is at revision ${current.revision}, not ${base}: read it again`,
              409,
            )
          }
          const text = written(filesOf(current.spec), code, files, edits)
          const bot = current.spec.bot
          if (bot && (text.code !== current.spec.code || text.files !== undefined)) {
            throw new JobError("a bot job's script is throne's: it fires its bot", 422)
          }
          const changes = [code, files, dependencies, edits, settings, service, ui].some(
            (one) => one !== undefined,
          )
          const { files: _files, ui: hadUi, ...kept } = current.spec
          const nextUi = ui === undefined ? hadUi : ui === null ? undefined : (ui as JobUi)
          const next = {
            ...kept,
            ...text,
            ...(dependencies === undefined ? {} : { dependencies }),
            ...(settings === undefined ? {} : { settings }),
            ...(service === undefined ? {} : { service }),
            ...(nextUi === undefined ? {} : { ui: nextUi }),
          }
          if (check === true) return checked(next)
          if (patch.name !== undefined) await store.checkName(current, patch.name)
          await fits(current, next)
          const good = changes && (await well(current))
          if (changes) {
            const hooks = await bound(settings, current)
            const rejected = await release(
              current,
              hooks === undefined ? next : { ...next, settings: hooks },
            )
            if (rejected) return { ...(await jobView(current.id)), rejected }
          }
          if (Object.keys(patch).length > 0) await store.update(current.id, patch)
          const up =
            changes || (patch.enabled === true && !current.enabled)
              ? await cameUp(current.id, good ? current.revision : undefined)
              : {}
          return { ...(await jobView(current.id)), ...up }
        },
      ),
    }),
    action({
      name: "list_job_revisions",
      description:
        "A job's revisions, newest first: when each was saved, whether it built, and which is live. Give revision for that one's files and settings.",
      method: "GET",
      path: "jobs/:job/revisions",
      input: S.Struct({ job: S.String, revision: optional(Count) }),
      run: guarded(async ({ job, revision }) => {
        const found = await store.must(job)
        const one = count(revision)
        if (one !== undefined) {
          const { code: _code, files: _files, ...rest } = await store.specAt(found.id, one)
          const files = filesOf(await store.specAt(found.id, one))
          return { revision: one, live: one === found.revision, files, ...rest }
        }
        return {
          revisions: (await store.revisions(found.id)).map(({ build, ...row }) => ({
            ...row,
            live: row.revision === found.revision,
            ok: build?.ok ?? null,
            ...(build?.error === undefined ? {} : { error: build.error }),
          })),
        }
      }),
    }),
    action({
      name: "restore_job_revision",
      description:
        "Put a job back to an earlier revision: its files, settings and UI, as a new revision. Its name, triggers and whether it is on stay.",
      method: "POST",
      path: "jobs/:job/revisions/:revision/restore",
      input: S.Struct({ job: S.String, revision: Count }),
      run: guarded(async ({ job, revision }) => {
        const current = await store.must(job)
        const spec = await store.specAt(current.id, Number(revision))
        await fits(current, spec)
        const back = (await well(current)) ? current.revision : undefined
        const rejected = await release(current, spec)
        const up = rejected ? { rejected } : await cameUp(current.id, back)
        return { ...(await jobView(current.id)), ...up }
      }),
    }),
    action({
      name: "delete_job",
      description:
        "Delete a job with its triggers and its runs' history, and a service's data. Refused while a run is going or a service is on.",
      method: "DELETE",
      path: "jobs/:job",
      input: S.Struct({ job: S.String }),
      run: guarded(async ({ job }) => {
        const found = await store.must(job)
        if (found.spec.service && found.enabled) {
          throw new JobError(`${found.name} is a service that is on: turn it off first`, 409)
        }
        await store.remove(job)
        await services?.forget(found.id)
        return { deleted: job }
      }),
    }),
    action({
      name: "restart_service",
      description:
        "Stop a service job and start it again, and wait until it is healthy; a changed secret takes effect so. unhealthy says why when it does not come up.",
      method: "POST",
      path: "jobs/:job/restart",
      input: S.Struct({ job: S.String }),
      run: guarded(async ({ job }) => {
        if (!services) throw new JobError("this throne does not run services", 503)
        const { id } = await services.restart(job)
        const up = await cameUp(id)
        return { ...(await jobView(id)), ...up }
      }),
    }),
    action({
      name: "run_job",
      description:
        "Run a job now, by hand, even one turned off. input: what its script gets as input (any JSON; its settings' input when left out). Answers the run; get_run follows it.",
      method: "POST",
      path: "jobs/:job/runs",
      input: S.Struct({ job: S.String, input: optional(S.Unknown) }),
      run: guarded(async ({ job, input }) => ({
        run: await runner.startRun(job, { trigger_kind: "manual", input }),
      })),
    }),
    action({
      name: "list_runs",
      description:
        "Runs, newest first: those going (live), or of one job, in one state (queued, running, waiting, succeeded, failed, cancelled), since a time (epoch ms). Up to limit (100).",
      method: "GET",
      path: "runs",
      input: S.Struct({
        job: optional(S.String),
        status: optional(
          S.Literals(["queued", "running", "waiting", "succeeded", "failed", "cancelled"]),
        ),
        since: optional(Count),
        limit: optional(Count),
        live: optional(Flag.annotate({ description: "Only runs going or waiting, oldest first." })),
      }),
      run: async ({ live, job, status, since, limit }) => {
        if (flag(live)) return { runs: await store.live() }
        const filter: Parameters<JobStore["runs"]>[0] = {
          ...(job === undefined ? {} : { job }),
          ...(status === undefined ? {} : { status: status as RunStatus }),
          ...(count(since) === undefined ? {} : { since: count(since)! }),
          ...(count(limit) === undefined ? {} : { limit: count(limit)! }),
        }
        return { runs: await store.runs(filter) }
      },
    }),
    action({
      name: "get_run",
      description:
        "One run: how it stands (attempt: which try; retry_at: when a failed run runs again by itself; retries: its job's settings.retries), its input and output, each step's tries with their answers and errors (secret values cut out as ••••), the runs it started, and its revision's script. read_run_log has its log.",
      method: "GET",
      path: "runs/:run",
      input: S.Struct({ run: S.String }),
      run: guarded(async ({ run }) => {
        const found = await store.run(run)
        if (!found) throw new JobError(`no run ${run}`, 404)
        const spec = await store.specAt(found.job_id, found.revision)
        const job = await store.get(found.job_id)
        return {
          run: found,
          // What decides a retry is the job's settings now, not the revision's.
          retries: job?.spec.settings?.retries ?? 0,
          input: await store.runInput(run),
          output: (await store.runOutput(run)) ?? null,
          steps: await store.steps(run),
          children: await store.children(run),
          code: spec.code,
          shape: shape(found.job_id, found.revision, spec.code),
        }
      }),
    }),
    action({
      name: "read_run_log",
      description:
        "A run's log: what its script printed (console.log, log, stdout and stderr), every part of it in order, or one part (each part is the script from the top, after a sleep or a wait). Kept up to 1 MB a part; secret values cut out as ••••.",
      method: "GET",
      path: "runs/:run/log",
      input: S.Struct({
        run: S.String.annotate({ description: "A run's id, or a job's name for its latest run." }),
        part: optional(Count),
        tail: optional(Count.annotate({ description: "Only this many of the last lines." })),
      }),
      run: guarded(async ({ run, part, tail }) => {
        const id = (await store.run(run))?.id ?? (await store.runs({ job: run, limit: 1 }))[0]?.id
        const log = id === undefined ? "" : await store.readLog(id, runLog, count(part))
        const lines = count(tail)
        if (lines === undefined) return { log }
        return { log: log.trimEnd().split("\n").slice(-Math.max(1, lines)).join("\n") }
      }),
    }),
    action({
      name: "cancel_run",
      description:
        "Stop a run that is going: its script is killed, and the runs it started are cancelled. On a failed run due to run again (its retry_at, settings.retries), drops that retry.",
      method: "POST",
      path: "runs/:run/cancel",
      input: S.Struct({ run: S.String }),
      run: guarded(async ({ run }) => ({ run: await runner.cancel(run) })),
    }),
    action({
      name: "retry_run",
      description:
        "Run an ended run again, as a new run with the same input and revision, its tries (settings.retries) counted from 1 again; a retry the run had due is dropped. from_step: a step's name as get_run lists it; the steps that ended before it began keep their answers and are not run again. Without it, the whole script again.",
      method: "POST",
      path: "runs/:run/retry",
      input: S.Struct({ run: S.String, from_step: optional(S.String) }),
      run: guarded(async ({ run, from_step }) => ({ run: await runner.retry(run, from_step) })),
    }),
    action({
      name: "send_run_event",
      description:
        "An event for a run's waitFor(topic), handing it value; kept until a waitFor on that topic takes it, so it may come before the script waits.",
      method: "POST",
      path: "runs/:run/events",
      input: S.Struct({ run: S.String, topic: S.String, value: optional(S.Unknown) }),
      run: guarded(async ({ run, topic, value }) => {
        await runner.send(run, topic, value ?? null)
        return { sent: topic }
      }),
    }),
    action({
      name: "add_trigger",
      description: `Make something start a job by itself. kind and config: ${triggerHelp}. A webhook answers its path and its key (bearer) or secret (standard, github) once; a POST to it with the body (up to 1 MiB) as the run's input answers 202 {run_id}. Each webhook takes 60 requests a minute, 20 at once (429 with Retry-After past that).`,
      method: "POST",
      path: "jobs/:job/triggers",
      input: S.Struct({
        job: S.String,
        kind: S.Literals(["schedule", "webhook", "event"]),
        config: optional(S.Union([ScheduleConfig, EventConfig, S.Struct({})])),
        auth: optional(Auth),
      }),
      run: guarded(async ({ job, kind, config, auth }) => {
        if (auth !== undefined && kind !== "webhook") {
          throw new JobError("only a webhook has an auth kind")
        }
        const made = await store.addTrigger(job, kind, (config ?? {}) as never, auth)
        return {
          trigger: made.trigger,
          ...(made.key === undefined ? {} : answered(made.trigger.id, made.key, made.trigger.auth)),
        }
      }),
    }),
    action({
      name: "update_trigger",
      description:
        "Turn a trigger on or off, change a schedule's or an event's config, or change a webhook's auth kind: a new kind gets a new key or secret, answered this once, and the old one stops working at once.",
      method: "PATCH",
      path: "triggers/:trigger",
      input: S.Struct({
        trigger: S.String,
        enabled: optional(S.Boolean),
        config: optional(S.Union([ScheduleConfig, EventConfig])),
        auth: optional(Auth),
      }),
      run: guarded(async ({ trigger, ...patch }) => {
        const changed = await store.updateTrigger(trigger, patch)
        return {
          trigger: changed.trigger,
          ...(changed.key === undefined
            ? {}
            : answered(changed.trigger.id, changed.key, changed.trigger.auth)),
        }
      }),
    }),
    action({
      name: "remove_trigger",
      description: "Remove a trigger; its job stays.",
      method: "DELETE",
      path: "triggers/:trigger",
      input: S.Struct({ trigger: S.String }),
      run: guarded(async ({ trigger }) => {
        await store.removeTrigger(trigger)
        return { removed: trigger }
      }),
    }),
    action({
      name: "rotate_webhook",
      description:
        "A webhook trigger's new key (bearer) or secret (standard, github), of the kind it has, answered once; the old one stops working at once.",
      method: "POST",
      path: "triggers/:trigger/rotate",
      input: S.Struct({ trigger: S.String }),
      run: guarded(async ({ trigger }) => {
        const { key, auth } = await store.rotateWebhook(trigger)
        return answered(trigger, key, auth)
      }),
    }),
    ...(deps.hooks === undefined ? [] : [testWebhook(store, deps.hooks)]),
    ...(deps.alerts === undefined ? [] : alertRuleActions(deps.alerts)),
  ]
}

/**
 * `test_webhook`: a POST to a webhook made by throne as its callers make it,
 * signed with its secret (standard, github), through the same handler the
 * listeners serve, so it is checked, limited and started as theirs are. A
 * bearer webhook's key is kept only as its hash, so throne vouches for its own.
 */
function testWebhook(store: JobStore, hooks: HookDeps): ThroneAction {
  return action({
    name: "test_webhook",
    description:
      "Send a webhook trigger a test POST, keyed or signed as its auth kind says, through the webhook's own handler: it starts a run as a caller's would. body: the JSON to send ({test: true, sent_at} when left out). Answers the status and the answer the webhook gave (202 {run_id} when it started a run).",
    method: "POST",
    path: "triggers/:trigger/test",
    input: S.Struct({ trigger: S.String, body: optional(S.Unknown) }),
    run: guarded(async ({ trigger, body }) => {
      const found = await store.trigger(trigger)
      if (!found || found.kind !== "webhook") throw new JobError(`no webhook ${trigger}`, 404)
      const bytes = new TextEncoder().encode(
        JSON.stringify(body ?? { test: true, sent_at: new Date().toISOString() }),
      )
      const headers: Record<string, string> = { "content-type": "application/json" }
      if (found.auth !== "bearer") {
        const secret = await store.hookSecret(found.id)
        if (secret === undefined) throw new JobError("this webhook's secret cannot be read", 503)
        Object.assign(
          headers,
          signedHeaders(found.auth, secret, bytes, `msg_test_${randomBytes(12).toString("hex")}`),
        )
      }
      const answer = await serveJobHook(
        new Request(`http://throne/hooks/jobs/${found.id}`, {
          method: "POST",
          headers,
          body: bytes,
        }),
        found.id,
        hooks,
        found.auth === "bearer",
      )
      const text = await answer.text()
      let response: unknown = text
      try {
        response = JSON.parse(text)
      } catch {}
      return { status: answer.status, response }
    }),
  })
}

function alertRuleActions(alerts: JobAlerts): ReadonlyArray<ThroneAction> {
  return [
    action({
      name: "list_job_alerts",
      description:
        "The rules that send jobs' alerts to alert channels (list_alert_channels): each one's job (none: every job), when it sends, its channels, and when it last sent.",
      method: "GET",
      path: "job-alerts",
      run: async () => ({ rules: await alerts.rules() }),
    }),
    action({
      name: "add_job_alert",
      description:
        'Send an alert to channels (ids from list_alert_channels) when: {when: "failed"} a run fails; {when: "no_success", hours} a job has not succeeded in that long; {when: "longer_than", minutes} a run goes on that long. job: one job; leave it out for every job. Each is sent once for what it is about.',
      method: "POST",
      path: "job-alerts",
      input: S.Struct({
        job: optional(S.String),
        rule: AlertRule,
        channel_ids: S.Array(S.Number),
      }),
      run: guarded(async (input) => ({ rule: await alerts.add(input) })),
    }),
    action({
      name: "remove_job_alert",
      description: "Remove a job alert rule.",
      method: "DELETE",
      path: "job-alerts/:rule",
      input: S.Struct({ rule: S.String }),
      run: guarded(async ({ rule }) => {
        await alerts.remove(rule)
        return { removed: rule }
      }),
    }),
  ]
}
