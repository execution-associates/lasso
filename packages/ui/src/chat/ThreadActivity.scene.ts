import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { ChatEvent } from "../domain/transcript.ts"
import { OrbSpin } from "../ui/Orb.ts"
import { ThreadActivity, ThreadActivityEvents, type ThreadActivityProps } from "./ThreadActivity.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const t0 = 1_800_000_000_000

const work: ReadonlyArray<ChatEvent> = [
  {
    kind: "tool",
    name: "Bash",
    input: JSON.stringify({ command: "rg -n reladraw ~/.claude/projects" }),
    output: "3 matches",
    done: true,
    at: t0 + 5_000,
  },
  {
    kind: "tool",
    name: "Grep",
    input: JSON.stringify({ pattern: "reladraw", path: "transcripts" }),
    at: t0 + 9_000,
  },
]

const props: ThreadActivityProps = {
  bot: "jessica",
  state: "working",
  since: t0,
  quietSince: t0 + 9_000,
  now: t0 + 213_000,
  work,
  status: null,
  waiting: null,
  busyWith: null,
  sessionHref: "/bot/jessica",
  terminalHref: "/bot/jessica/terminal",
}

describe("ThreadActivity", () => {
  it.effect(
    "busy on this thread: elapsed, counts, the step it is on, and its steps on demand",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadActivity, props)
        s.expectMount(OrbSpin())
          .expect(button(/Working/))
          .toHaveText("Working 3m 33s · ran 1 command, searched 1 time")
          .expect(button(/Working/))
          .toHaveAttribute("aria-expanded", "false")
          .expect(Locator.text("Searching"))
          .toExist()
          .expect(Locator.text("reladraw"))
          .toExist()
          .expect(HtmlLocator.role("alert"))
          .toBeAbsent()
          .click(button(/Working/))
          .expect(HtmlLocator.role("list", { name: "This turn's steps" }))
          .toHaveText(/Ran.*rg -n reladraw.*Searching.*reladraw/s)
      }),
  )

  it.effect(
    "quiet for more than three minutes: says it may be stuck, and interrupts on confirm",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadActivity, {
          ...props,
          state: "stalled",
          now: t0 + 9_000 + 4 * 60_000 + 5_000,
        })
        s.expect(HtmlLocator.role("alert"))
          .toHaveText(/No activity for 4m — may be stuck/)
          .expect(HtmlLocator.role("link", { name: "Open terminal" }))
          .toHaveAttribute("href", "/bot/jessica/terminal")
          .click(button("Interrupt…"))
          .expect(Locator.text("Interrupt jessica's turn?"))
          .toExist()
          .click(button("Keep going"))
          .expect(button("Interrupt…"))
          .toExist()
          .click(button("Interrupt…"))
          .click(button("Interrupt"))
          .emitted(ThreadActivityEvents.Interrupted())
      }),
  )

  it.effect("blocked on a dialog: waiting for you, its text, the way to answer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadActivity, {
        ...props,
        state: "blocked",
        waiting: "Send JT the takeaways now?",
      })
      s.expect(HtmlLocator.role("status"))
        .toHaveText(/Waiting for you.*Send JT the takeaways now\?.*Answer in jessica's session/s)
        .expect(HtmlLocator.role("link", { name: "Answer in jessica's session" }))
        .toHaveAttribute("href", "/bot/jessica")
        .expect(button(/Working/))
        .toBeAbsent()
    }),
  )

  it.effect("busy with another thread or a job: one quiet line", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadActivity, {
        ...props,
        state: "elsewhere",
        busyWith: "the job “morning-brief”",
      })
      s.expect(HtmlLocator.role("status"))
        .toHaveText("jessica is busy with the job “morning-brief”")
        .expect(button(/Working/))
        .toBeAbsent()
    }),
  )

  it.effect('an origin nobody knows: the working row, never "something else"', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadActivity, {
        ...props,
        state: "elsewhere",
        busyWith: null,
        work: [],
      })
      s.expectMount(OrbSpin())
        .expect(button(/Working/))
        .toExist()
        .expect(Locator.text("busy with"))
        .toBeAbsent()
    }),
  )
})
