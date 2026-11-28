import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  CreateJob,
  JobForm,
  JobFormEvents,
  JobFormMessage,
  PreviewSchedule,
  previewKey,
} from "./JobForm.ts"
import type { JobRow } from "./JobForm.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })

type Preview = { readonly cron: string; readonly zone: string }

type Scene = Effect.Success<ReturnType<typeof HtmlScene.make<typeof JobForm>>>

/** Answers every preview parley was asked for, and returns what the last one asked. */
const previews = (s: Scene): Preview | undefined => {
  let last: Preview | undefined
  while (s.pending.some((run) => run.command.name === PreviewSchedule.name)) {
    last = s.pending.find((run) => run.command.name === PreviewSchedule.name)!.command
      .args as Preview
    s.resolve(
      PreviewSchedule,
      JobFormMessage.SucceededPreviewSchedule({
        key: previewKey(last.cron, last.zone),
        times: ["2026-11-30T16:30:00.000Z", "2026-12-01T16:30:00.000Z"],
      }),
    )
  }
  return last
}

const made: JobRow = {
  id: "j1",
  bot: "stub",
  name: "Invoice watch",
  message: "Tell me about new invoices.",
  cron: "0 * * * *",
  time_zone: "Europe/Berlin",
  enabled: true,
}

describe("JobForm", () => {
  it.effect("plain words become cron, and parley says when it fires next on the job's clock", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(JobForm, { bot: "stub" })
      s.click(button("Add a job"))
      previews(s)
      s.type(field("Time zone"), "Europe/Berlin")
      assert.deepStrictEqual(previews(s), { cron: "30 8 * * 1-5", zone: "Europe/Berlin" })
      // 16:30 UTC is 17:30 in Berlin.
      s.expect(HtmlLocator.role("status"))
        .toHaveText(/30 8 \* \* 1-5.*Every weekday at 08:30, next Mon,? 30 Nov,? 17:30/s)
        .type(field("When"), "every 15 minutes")
      assert.deepStrictEqual(previews(s), { cron: "*/15 * * * *", zone: "Europe/Berlin" })
      s.type(field("When"), "whenever")
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Try “every 15 minutes”/)
      assert.strictEqual(s.pending.length, 0)
    }),
  )

  it.effect("a watch sends its command; the form closes once parley has the job", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(JobForm, { bot: "stub" })
      s.click(button("Add a job"))
      previews(s)
      s.type(field("Name"), "Invoice watch").type(field("Time zone"), "Europe/Berlin")
      previews(s)
      s.type(field("When"), "every hour")
      previews(s)
      s.type(field("Tell the bot"), "Tell me about new invoices.")
        .fire(HtmlLocator.role("checkbox"), "change", { checked: true })
        .expect(button("Add job"))
        .toBeDisabled()
        .type(field("Command, in the bot's folder"), "bin/invoices --new")
        .click(button("Add job"))
        .expectExact(CreateJob)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        bot: "stub",
        name: "Invoice watch",
        message: "Tell me about new invoices.",
        cron: "0 * * * *",
        time_zone: "Europe/Berlin",
        command: "bin/invoices --new",
      })
      s.resolve(CreateJob, JobFormMessage.FailedCreateJob({ reason: "a job named that exists" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("a job named that exists")
        .click(button("Add job"))
        .resolve(CreateJob, JobFormMessage.SucceededCreateJob({ job: made }))
        .emitted(JobFormEvents.Created({ job: made }))
        .expect(HtmlLocator.role("form", { name: "Add a job" }))
        .toBeAbsent()
    }),
  )

  it.effect("no zone this browser knows, no job", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(JobForm, { bot: "stub" })
      s.click(button("Add a job"))
      previews(s)
      s.type(field("Name"), "brief")
        .type(field("Tell the bot"), "Hello")
        .type(field("Time zone"), "Mars/Olympus")
      assert.strictEqual(s.pending.length, 0)
      s.expect(button("Add job"))
        .toBeDisabled()
        .expect(field("Time zone"))
        .toHaveAttribute("aria-invalid", "true")
        .submit(HtmlLocator.role("form", { name: "Add a job" }))
        .expectNone()
    }),
  )
})
