import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { JobForm, JobFormEvents, type JobRow } from "../bot/JobForm.ts"
import { epoch } from "../domain/chat.fixtures.ts"
import {
  DeleteJob,
  JobsFace,
  JobsFaceEvents,
  JobsFaceMessage,
  ListJobs,
  RunJob,
  SetJobEnabled,
} from "./JobsFace.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const table = HtmlLocator.role("table", { name: "Jobs" })

export const job = (id: string, fields: Partial<JobRow> = {}): JobRow => ({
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

const scene = (jobs: ReadonlyArray<JobRow> = [], running = true) =>
  Effect.map(HtmlScene.make(JobsFace, { bot: "stub", running, now: epoch }), (s) =>
    s.resolve(ListJobs, JobsFaceMessage.SucceededListJobs({ jobs })),
  )

describe("JobsFace", () => {
  it.effect(
    "a row per job: its schedule in words, its next run on its own clock, its last result",
    () =>
      Effect.gen(function* () {
        const s = yield* scene([
          job("morning", {
            last_status: "ok · 11 items",
            last_run: new Date(epoch - 9 * 3600_000).toISOString(),
          }),
          job("watch", { command: "bin/invoices --new", cron: "0 * * * *" }),
          job("paused", { enabled: false, cron: "*/15 * * * *", time_zone: "Europe/Berlin" }),
          job("bills", { last_status: "failed · timed out" }),
        ])
        s.expect(table)
          // 16:30 UTC is 08:30 in Los Angeles, whatever zone the browser is in.
          .toHaveText(
            /morning.*Do the thing.*Every weekday at 08:30.*Mon,? 30 Nov,? 08:30.*ok · 11 items.*9 h ago/s,
          )
          .expect(table)
          .toHaveText(/watch.*Watch.*bin\/invoices --new.*Every hour/s)
          .expect(table)
          .toHaveText(/paused.*Every 15 minutes.*Europe\/Berlin.*Off/s)
          .expect(table)
          .toHaveText(/bills.*failed · timed out.*Retry/s)
          .expect(Locator.text("Jobs"))
          .toExist()
      }),
  )

  it.effect("a one-off says when it runs once, and once it has fired, that it is done", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        job("call-dana", {
          cron: "",
          once_at: "2026-12-03T17:00:00.000Z",
          done: false,
          next_run: "2026-12-03T17:00:00.000Z",
        }),
        {
          id: "reminded",
          bot: "stub",
          name: "reminded",
          message: "Do the thing",
          cron: "",
          once_at: "2026-11-29T17:00:00.000Z",
          done: true,
          time_zone: "America/Los_Angeles",
          enabled: true,
          last_status: "queued",
          last_run: new Date(epoch - 2 * 3600_000).toISOString(),
        },
      ])
      s.expect(table)
        .toHaveText(/call-dana.*Once.*Once, Thu,? 3 Dec,? 09:00.*next Thu,? 3 Dec,? 09:00/s)
        .expect(table)
        .toHaveText(/reminded.*Once, Sun,? 29 Nov,? 09:00.*Done.*Handed over.*2 h ago/s)
        .click(button("Edit reminded"))
        .childEmit(
          JobForm,
          "edit:reminded",
          JobFormEvents.Saved({ job: job("reminded", { message: "Call Dana at noon." }) }),
        )
        .emitted(JobsFaceEvents.Noticed({ text: "Saved job reminded." }))
        .expect(table)
        .toHaveText(/Call Dana at noon/)
    }),
  )

  it.effect("a stopped bot's jobs do not fire, so nothing runs now", () =>
    Effect.gen(function* () {
      const s = yield* scene([job("morning")], false)
      s.expect(table)
        .toHaveText(/Bot stopped/)
        .expect(button("Run morning now"))
        .toBeDisabled()
    }),
  )

  it.effect("switch off, run now, and delete after asking once, each said at the foot", () =>
    Effect.gen(function* () {
      const s = yield* scene([job("morning")])
      s.fire(HtmlLocator.role("switch", { name: "morning on" }), "change", { checked: false })
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        bot: "stub",
        id: "morning",
        enabled: false,
      })
      s.resolve(
        SetJobEnabled,
        JobsFaceMessage.SucceededChangeJob({ job: job("morning", { enabled: false }) }),
      )
        .expect(table)
        .toHaveText(/Off/)
        .click(button("Run morning now"))
        .expectExact(RunJob)
      s.resolve(
        RunJob,
        JobsFaceMessage.SucceededRunJob({
          job: job("morning", { last_status: "dropped_offline" }),
        }),
      ).emitted(
        JobsFaceEvents.Noticed({ text: "morning was not handed over: stub's channel is away." }),
      )
      s.click(button("Delete morning")).expectNone()
      s.click(button("Keep")).expectNone()
      s.click(button("Delete morning")).click(button("Delete")).expectExact(DeleteJob)
      assert.deepStrictEqual(s.pending[0]?.command.args, { bot: "stub", id: "morning" })
      s.resolve(DeleteJob, JobsFaceMessage.SucceededDeleteJob({ id: "morning" }))
        .emitted(JobsFaceEvents.Noticed({ text: "Deleted job morning." }))
        .expect(table)
        .toBeAbsent()
        .expect(Locator.text("No jobs yet"))
        .toExist()
    }),
  )

  it.effect("a job the form added joins the table and is said at the foot", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.childEmit(JobForm, "stub", JobFormEvents.Created({ job: job("brief") }))
        .emitted(JobsFaceEvents.Noticed({ text: "Added job brief." }))
        .expect(table)
        .toHaveText(/brief/)
    }),
  )

  it.effect("a refused change says why", () =>
    Effect.gen(function* () {
      const s = yield* scene([job("morning")])
      s.click(button("Run morning now"))
        .resolve(RunJob, JobsFaceMessage.FailedJob({ reason: "the bot's channel is away" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the bot's channel is away")
    }),
  )
})
