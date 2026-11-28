import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Job } from "../domain/parley.ts"
import {
  CreateJob,
  DeleteJob,
  JobsFace,
  JobsFaceMessage,
  ListJobs,
  PreviewSchedule,
  RunJob,
  SetJobEnabled,
} from "./JobsFace.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })
const kind = HtmlLocator.role("combobox", { name: "Schedule" })

const job = (id: string, fields: Partial<Job> = {}): Job => ({
  id,
  bot: "stub",
  name: id,
  message: "Do the thing",
  cron: "30 8 * * 1-5",
  time_zone: "America/Los_Angeles",
  enabled: true,
  next_run: "2026-11-30T16:30:00.000Z",
  ...fields,
})

const scene = (jobs: ReadonlyArray<Job> = []) =>
  Effect.map(HtmlScene.make(JobsFace, { bot: "stub" }), (s) =>
    s.resolve(ListJobs, JobsFaceMessage.SucceededListJobs({ jobs })),
  )

type Preview = { readonly cron: string; readonly zone: string }

/** Answers every preview parley was asked for, and returns what the last one asked. */
const previews = (s: Effect.Success<ReturnType<typeof scene>>): Preview | undefined => {
  let last: Preview | undefined
  while (s.pending.some((run) => run.command.name === PreviewSchedule.name)) {
    last = s.pending.find((run) => run.command.name === PreviewSchedule.name)!.command
      .args as Preview
    s.resolve(
      PreviewSchedule,
      JobsFaceMessage.SucceededPreviewSchedule({
        key: `${last.cron}\n${last.zone}`,
        times: ["2026-11-30T16:30:00.000Z", "2026-12-01T16:30:00.000Z"],
      }),
    )
  }
  return last
}

describe("JobsFace", () => {
  it.effect("lists each job with its schedule in words and its next run on the job's clock", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        job("morning"),
        job("paused", { enabled: false, cron: "*/15 * * * *", time_zone: "Europe/Berlin" }),
      ])
      s.expect(HtmlLocator.role("list", { name: "Jobs" }))
        // 16:30 UTC is 08:30 in Los Angeles, whatever zone the browser is in.
        .toHaveText(/morning.*Weekdays at 08:30 · America\/Los_Angeles.*Next Mon,? 30 Nov,? 08:30/s)
        .expect(HtmlLocator.role("list", { name: "Jobs" }))
        .toHaveText(/paused.*Every 15 minutes · Europe\/Berlin.*Paused/s)
    }),
  )

  it.effect("pause, run now, and delete after asking once", () =>
    Effect.gen(function* () {
      const s = yield* scene([job("morning")])
      s.fire(HtmlLocator.role("checkbox", { name: "morning is on" }), "change", { checked: false })
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "morning", enabled: false })
      s.resolve(
        SetJobEnabled,
        JobsFaceMessage.SucceededChangeJob({ job: job("morning", { enabled: false }) }),
      )
        .expect(HtmlLocator.role("list", { name: "Jobs" }))
        .toHaveText(/Paused/)
        .click(button("Run morning now"))
        .expectExact(RunJob)
      s.resolve(
        RunJob,
        JobsFaceMessage.SucceededRunJob({
          job: job("morning", { last_status: "dropped_offline" }),
        }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText("morning was not handed over: the bot's channel is away.")
        .click(button("Delete morning"))
        .expectNone()
      s.click(button("Keep")).expectNone()
      s.click(button("Delete morning")).click(button("Delete")).expectExact(DeleteJob)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "morning" })
      s.resolve(DeleteJob, JobsFaceMessage.SucceededDeleteJob({ id: "morning" }))
        .expect(HtmlLocator.role("list", { name: "Jobs" }))
        .toBeAbsent()
    }),
  )

  it.effect("the form previews the schedule from parley, then creates the job", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("New job"))
      previews(s)
      s.type(field("Name"), "brief")
        .type(field("Prompt"), "What is on today?")
        .type(field("Time zone"), "Europe/Berlin")
      previews(s)
      s.change(kind, "weekdays")
      previews(s)
      s.type(field("At"), "08:30")
      assert.deepStrictEqual(previews(s), { cron: "30 8 * * 1-5", zone: "Europe/Berlin" })
      s.expect(HtmlLocator.role("list", { name: "The next five runs" }))
        // The times are shown on the job's clock: 16:30 UTC is 17:30 in Berlin.
        .toHaveText(/Mon,? 30 Nov,? 17:30.*Tue,? 1 Dec,? 17:30/s)
        .click(button("Create job"))
        .expectExact(CreateJob)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        bot: "stub",
        name: "brief",
        message: "What is on today?",
        cron: "30 8 * * 1-5",
        time_zone: "Europe/Berlin",
      })
      s.resolve(
        CreateJob,
        JobsFaceMessage.FailedCreateJob({ reason: "a job named brief exists already" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("a job named brief exists already")
        .click(button("Create job"))
        .resolve(
          CreateJob,
          JobsFaceMessage.SucceededCreateJob({ job: job("brief", { time_zone: "Europe/Berlin" }) }),
        )
        .expect(HtmlLocator.role("status"))
        .toHaveText("brief is scheduled.")
        .expect(HtmlLocator.role("form", { name: "New job" }))
        .toBeAbsent()
    }),
  )

  it.effect("a job without a time zone cannot be submitted", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("New job"))
      previews(s)
      s.type(field("Name"), "brief").type(field("Prompt"), "Hello").type(field("Time zone"), "")
      // Nothing to preview, and nothing to press.
      assert.strictEqual(s.pending.length, 0)
      s.expect(button("Create job"))
        .toBeDisabled()
        .submit(HtmlLocator.role("form", { name: "New job" }))
        .expectNone()
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/A job needs a time zone/)
        .expect(field("Time zone"))
        .toHaveAttribute("aria-invalid", "true")
      // A zone nobody knows is no zone either.
      s.type(field("Time zone"), "Mars/Olympus")
        .submit(HtmlLocator.role("form", { name: "New job" }))
        .expectNone()
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Mars/Olympus is not a time zone this browser knows.")
    }),
  )

  it.effect("each preset asks parley about its own cron", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("New job"))
      previews(s)
      s.type(field("Time zone"), "UTC")
      previews(s)
      s.change(kind, "minutes")
      assert.deepStrictEqual(previews(s), { cron: "*/15 * * * *", zone: "UTC" })
      s.change(kind, "hours")
      previews(s)
      s.type(field("Hours apart"), "6")
      assert.deepStrictEqual(previews(s), { cron: "0 */6 * * *", zone: "UTC" })
      s.change(kind, "daily")
      previews(s)
      s.type(field("At"), "23:05")
      assert.deepStrictEqual(previews(s), { cron: "5 23 * * *", zone: "UTC" })
      s.change(kind, "cron").type(field("Cron"), "0 9 1 * *")
      assert.deepStrictEqual(previews(s), { cron: "0 9 1 * *", zone: "UTC" })
      // A cron that is not five fields is said so, and parley is not asked.
      s.type(field("Cron"), "0 9")
      assert.strictEqual(s.pending.length, 0)
    }),
  )
})
