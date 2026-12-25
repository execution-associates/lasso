import { EdgeBack } from "../ui/EdgeBack.ts"
import { PlayBackdrop } from "../ui/MovingBackdrop.ts"
import { LoadJobRuns } from "../jobs/live.ts"
import { LoadNeedsMe, LoadPlan } from "../plan/commands.ts"
import { Component } from "@effect/ui"
import { AnswerPastes } from "./answerFiles.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Parked } from "@throne/protocol"
import { App } from "../App.ts"
import {
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadMachines,
  LoadModels,
  LoadParked,
  LoadProjects,
  LoadProviders,
  LoadSeen,
  LoadUiState,
  LoadUsage,
  LoadMeeting,
  RenderTexture,
  ReopenAskNow,
  ResumeParked,
} from "../commands.ts"
import { ask, at, epoch } from "../domain/chat.fixtures.ts"
import type { Ask } from "../domain/chat.ts"
import { AppMessage } from "../messages.ts"
import { nowRoute } from "../routes.ts"
import { PaintChrome } from "../shell/chrome.ts"
import { pageMotion } from "../shell/navigation.ts"
import { NowCarousel } from "../shell/Inbox.ts"

const now = epoch + 3600_000

const parked = (id: number, title: string, ms: number): Parked => ({
  id,
  title,
  cwd: "/home/you/app",
  machine: null,
  labels: { "throne.project": "app" },
  summary: "Shipped the release notes",
  parkedMs: ms,
})

/** Asks settled a while ago: jessica's withdrawn one, a dismissal still undoable, an agent's answered one. */
const closed: ReadonlyArray<Ask> = [
  ask("ask_w", 1, {
    bot: "jessica",
    question: "Send JT the schema takeaways?",
    state: "withdrawn",
    resolution: "Superseded: you asked for the fuller draft.",
    closed_at: at(3000),
  }),
  ask("ask_d", 1, {
    question: "Rotate the key tonight?",
    state: "dropped",
    reopen_until: new Date(now + 60_000).toISOString(),
    closed_at: at(3500),
  }),
  ask("aask_a", 1, {
    bot: "",
    question: "Archive the old agent?",
    agent: { address: "t7", title: "Sweep old agents", page: "/agent/t7", source: "tool" },
    state: "answered",
    answer: { choice: "yes", label: "Archive it" },
    closed_at: at(2000),
  }),
]

const scene = () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route: nowRoute, now })
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
      .resolve(LoadAsks, AppMessage.LoadedAsks({ rev: 0, asks: [], closed, now }))
      .resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
      .resolve(
        LoadParked,
        AppMessage.LoadedParked({ parked: [parked(1, "Release notes", now - 600_000)] }),
      )
      .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
      .resolve(LoadUiState, AppMessage.LoadedUiState({ folded: {}, agentOrder: null }))
      .resolve(LoadModels, Component.noop)
      .resolve(LoadProviders, Component.noop)
      .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
      .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
      .resolve(LoadMeeting, AppMessage.LostMeeting({ absent: true }))
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
      .resolve(LoadPlan, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
      .resolve(LoadNeedsMe, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
      .resolve(LoadJobRuns, AppMessage.LoadedJobRuns({ live: [], failed: 0 }))
    if (s.pending.some((run) => run.command.name === RenderTexture.name))
      s.resolve(RenderTexture, Component.noop)
    s.expectMount(PaintChrome({ color: "#15101d", scheme: "dark" }))
    s.expectMount(AnswerPastes({}))
    s.expectMount(EdgeBack())
    s.expectMount(PlayBackdrop())
    s.expectMount(pageMotion(nowRoute))
    return s
  })

const rail = HtmlLocator.role("navigation", { name: "Throne" })
const page = Locator.tag("main")
const done = HtmlLocator.role("region", { name: "Done" })
const onNow = (locator: Locator.Locator) => Locator.inside(page, locator)

describe("Done", () => {
  it.effect(
    "Now and the sidebar list the agents marked done and the settled asks, newest first, each with its way back",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.expect(onNow(done))
          .toHaveText(
            /Done.*4.*Rotate the key tonight\?.*Dismissed.*Release notes.*Shipped the release notes.*Send JT the schema takeaways\?.*jessica.*Withdrawn by jessica · Superseded: you asked for the fuller draft\..*Archive the old agent\?.*Answered · Archive it/s,
          )
          // A jessica ask goes back to jessica, an agent's to the agent.
          .expect(onNow(HtmlLocator.role("link", { name: "Open jessica's chat" })))
          .toHaveAttribute("href", "/bot/jessica")
          .expect(onNow(HtmlLocator.role("link", { name: "Open Sweep old agents" })))
          .toHaveAttribute("href", "/agent/t7")
          // Nothing is called parked any more.
          .expect(Locator.text("Parked"))
          .toBeAbsent()
          .expect(HtmlLocator.role("button", { name: /^Park/ }))
          .toBeAbsent()
        // The sidebar's Done holds the same, at the foot of the rail.
        s.expect(Locator.inside(rail, done)).toHaveText(
          /Done.*4.*Rotate the key tonight\?.*Release notes.*Send JT.*Archive the old agent\?/s,
        )
        s.click(onNow(HtmlLocator.role("button", { name: "Resume Release notes" }))).expectExact(
          ResumeParked,
        )
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          id: 1,
          title: "Release notes",
          message: "",
        })
        s.resolve(ResumeParked, AppMessage.Answered({ text: "Not resumed: test", error: true }))
        // A dismissal inside its undo comes back with Undo.
        s.click(
          onNow(HtmlLocator.role("button", { name: "Undo dismissing stub's question" })),
        ).expectExact(ReopenAskNow)
        assert.deepStrictEqual(s.pending[0]?.command.args, { id: "ask_d" })
        s.resolve(
          ReopenAskNow,
          AppMessage.SettledAsk({ ask: ask("ask_d", 1, { question: "Rotate the key tonight?" }) }),
        )
          // Open again, it leaves Done for Now's cards.
          .expect(onNow(done))
          .toHaveText(/^(?!.*Rotate the key).*$/s)
          .expect(HtmlLocator.role("heading", { name: "Rotate the key tonight?" }))
          .toExist()
        s.expectMount(NowCarousel({ index: 0 }))
      }),
  )
})
