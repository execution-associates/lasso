import { EdgeBack } from "../ui/EdgeBack.ts"
import { PlayBackdrop } from "../ui/MovingBackdrop.ts"
import { LoadJobRuns } from "../jobs/live.ts"
import { LoadNeedsMe, LoadPlan } from "../plan/commands.ts"
import { Component } from "@effect/ui"
import { AnswerPastes } from "../now/answerFiles.ts"
import { PaintChrome } from "./chrome.ts"
import { pageMotion } from "./navigation.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { App } from "../App.ts"
import {
  AnswerAsk,
  AnswerAsks,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadMachines,
  LoadModels,
  LoadProviders,
  LoadParked,
  LoadProjects,
  LoadUiState,
  LoadSeen,
  LoadUsage,
  LoadMeeting,
  PressDialogKey,
  RenderTexture,
} from "../commands.ts"
import { blocked } from "../domain/fleet.fixtures.ts"
import { ask } from "../domain/chat.fixtures.ts"
import { AppMessage } from "../messages.ts"
import { agentsRoute, nowRoute } from "../routes.ts"
import { Dialog } from "@effect/ui-kit"
import { InboxCarousel, NowCarousel } from "./Inbox.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

// The examples scripts/example-asks.ts files on a real throne.
const examples = [
  ask("budget", 0, {
    bot: "eba",
    category: "money",
    question: "Raise the exa org's monthly isb budget from $200 to $350?",
    options: [
      { id: "raise", label: "Raise to $350" },
      { id: "cap", label: "Keep $200, stop previews" },
      { id: "later", label: "Ask me Monday" },
    ],
  }),
  ask("deploy", 120, {
    bot: "eba",
    question: "Redeploy the staging api stack with the new Postgres 17 image?",
    options: [
      { id: "yes", label: "Redeploy" },
      { id: "no", label: "Not now" },
    ],
  }),
]

const scene = (asks = examples, route = nowRoute) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route, now: 0 })
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
      .resolve(LoadAsks, AppMessage.LoadedAsks({ rev: 0, asks, now: 0 }))
      .resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
      .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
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
    // The page root painted in the theme (the iOS status bar strip).
    s.expectMount(PaintChrome({ color: "#15101d", scheme: "dark" }))
    s.expectMount(AnswerPastes({}))
    s.expectMount(EdgeBack())
    s.expectMount(PlayBackdrop())
    s.expectMount(pageMotion(route))
    // Now's cards stand on their own carousel.
    if (asks.length > 0 && route === nowRoute) s.expectMount(NowCarousel({ index: 0 }))
    return s
  })

// An agent's dialog of two questions, as the mod or omp files it.
const dialog = [0, 1].map((index) =>
  ask(`q${index}`, index, {
    bot: "",
    question: index === 0 ? "Which vaults should throne sync?" : "What happens on a change?",
    options:
      index === 0
        ? [
            { id: "o0", label: "titan + Agents" },
            { id: "o1", label: "titan only" },
          ]
        : [
            { id: "o0", label: "Write to 1Password" },
            { id: "o1", label: "Write, but ask first" },
          ],
    agent: { address: "t1", title: "Vaults", source: "hook" },
    blocking: true,
    group: { key: "omp:call", index, size: 2 },
  }),
)

describe("the Inbox", () => {
  it.effect("shows a dialog of several questions as one card, sent with one Submit", () =>
    Effect.gen(function* () {
      // Now shows it, as the Inbox does: the same card.
      const s = yield* scene(dialog)
      s.expect(HtmlLocator.role("heading", { name: "Which vaults should throne sync?" })).toExist()
      s.expect(HtmlLocator.role("heading", { name: "What happens on a change?" })).toExist()
      // A choice is held, not sent.
      s.click(button(/titan only/))
      assert.isFalse(s.pending.some((run) => run.command.name === AnswerAsk.name))
      s.expect(button(/titan only/)).toHaveAttribute("aria-pressed", "true")
      s.expect(button("Submit 2 answers to Vaults")).toBeDisabled()
      // Its number keys pick for the next question still without an answer.
      s.fireDocument("keydown", { key: "2" })
      s.expect(button(/Write, but ask first/)).toHaveAttribute("aria-pressed", "true")
      s.click(button("Submit 2 answers to Vaults")).expectHas(AnswerAsks)
      assert.deepStrictEqual(
        s.pending.find((run) => run.command.name === AnswerAsks.name)?.command.args,
        {
          answers: [
            { ask: "q0", choice: "o1", other: null },
            { ask: "q1", choice: "o1", other: null },
          ],
        },
      )
      s.resolve(
        AnswerAsks,
        AppMessage.SettledAsks({ asks: dialog.map((one) => ({ ...one, state: "answered" })) }),
      )
      s.expect(
        HtmlLocator.role("heading", { name: "Which vaults should throne sync?" }),
      ).toBeAbsent()
    }),
  )

  it.effect("presses Enter on a dialog throne cannot read, such as auto mode's notice", () =>
    Effect.gen(function* () {
      const s = yield* scene([])
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: {
            core: "devbox",
            connected: true,
            terminals: [
              {
                ...blocked("t1", 0),
                status: { state: "blocked", kind: null, msg: "dialog open" },
              },
            ],
          },
        }),
      )
      s.expectMount(NowCarousel({ index: 0 }))
      s.expect(Locator.text("A dialog is open in the agent’s terminal.")).toExist()
      s.expect(button(/Allow once|Deny/)).toBeAbsent()
      s.click(button(/Enter/))
      s.resolve(PressDialogKey, Component.noop)
    }),
  )

  it.effect("does not offer permission keys for an unmirrored omp dialog", () =>
    Effect.gen(function* () {
      const s = yield* scene([])
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: {
            core: "devbox",
            connected: true,
            terminals: [{ ...blocked("t1", 0), program: "omp" }],
          },
        }),
      )
      s.expectMount(NowCarousel({ index: 0 }))
      s.expect(Locator.text("Answer in the agent’s terminal.")).toExist()
      s.expect(button(/Allow once|Deny/)).toBeAbsent()
      s.expect(button(/Enter|Esc/)).toBeAbsent()
    }),
  )

  it.effect(
    "opens from the sidebar with its count and pages one card at a time by button, key and swipe, and closes on a press outside",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: {
              core: "devbox",
              connected: true,
              terminals: [
                blocked(
                  "t1",
                  Date.parse("2026-11-28T11:00:00Z"),
                  "answer: Tea or coffee? (Tea · Coffee)",
                ),
              ],
            },
          }),
        )
        s.click(button("Inbox, 3 need you · ⌘J"))
        s.expectMount(InboxCarousel({ index: 0 }))
        s.expect(Locator.text("1 of 3")).toExist()
        s.expect(HtmlLocator.role("heading", { name: /monthly isb budget/ })).toExist()
        s.click(button("Next"))
        s.expect(Locator.text("2 of 3")).toExist()
        s.fireDocument("keydown", { key: "ArrowRight" })
        s.expect(Locator.text("3 of 3")).toExist()
        s.expect(HtmlLocator.role("heading", { name: "Tea or coffee?" })).toExist()
        s.fireDocument("keydown", { key: "ArrowLeft" })
        s.expect(Locator.text("2 of 3")).toExist()
        // The carousel follows the model, and a swipe it settles is the model's.
        s.expectMount(InboxCarousel({ index: 1 }))
        s.mounted(InboxCarousel, 0)
        s.expect(Locator.text("1 of 3")).toExist()
        // The card's own keys answer the card on screen.
        s.fireDocument("keydown", { key: "1" }).expectHas(AnswerAsk)
        s.resolve(AnswerAsk, AppMessage.SettledAsk({ ask: { ...examples[0]!, state: "answered" } }))
        // Answering takes the card out; the next one comes into its place.
        s.expect(Locator.text("1 of 2")).toExist()
        // A press outside it, as Escape and its close button do, asks the dialog to close.
        s.childEmit(Dialog, "inbox", { _tag: "RequestedClose", reason: "outside-press" })
        s.expect(Locator.text("1 of 2")).toBeAbsent()
      }),
  )

  it.effect(
    "on Now the cards are a carousel: back from the first is the last, and a swipe it settles is the model's",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({ fleet: { core: "devbox", connected: true, terminals: [] } }),
        )
        const dot = (n: number) => button(`Card ${n}`)
        s.expect(dot(1)).toHaveAttribute("aria-current", "true")
        s.click(button("Previous card"))
        s.expectMount(NowCarousel({ index: 1 }))
        s.expect(dot(2)).toHaveAttribute("aria-current", "true")
        s.click(button("Next card"))
        s.expectMount(NowCarousel({ index: 0 }))
        s.expect(dot(1)).toHaveAttribute("aria-current", "true")
        s.mounted(NowCarousel, 1)
        s.expect(dot(2)).toHaveAttribute("aria-current", "true")
        s.expectMount(NowCarousel({ index: 1 }))
      }),
  )

  it.effect("says nothing waits only once the fleet has answered", () =>
    Effect.gen(function* () {
      const s = yield* scene([])
      s.click(button("Inbox · ⌘J"))
      // The asks are in, the fleet is not yet: waiting, not "nothing".
      s.expect(Locator.text("Loading what is waiting on you…")).toExist()
      s.expect(Locator.text("Nothing is waiting on you.")).toBeAbsent()
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({ fleet: { core: "devbox", connected: true, terminals: [] } }),
      )
      s.expect(Locator.text("Nothing is waiting on you.")).toExist()
    }),
  )

  it.effect(
    "an agent's ask shows who asked (linked to the agent); no chips filter it; it answers and dismisses through throne's own asks",
    () =>
      Effect.gen(function* () {
        const agentAsk = (id: string, seconds: number, title: string) =>
          ask(id, seconds, {
            bot: "",
            question: `Archive ${id}?`,
            agent: { address: "t7", title, page: "/agent/t7", source: "tool" },
            options: [
              { id: "archive", label: "Archive it" },
              { id: "keep", label: "Keep it" },
            ],
          })
        const s = yield* scene(
          [
            examples[0]!,
            agentAsk("aask_one", 10, "Sweep old agents"),
            agentAsk("aask_two", 20, "Docs agent"),
          ],
          agentsRoute,
        )
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({ fleet: { core: "devbox", connected: true, terminals: [] } }),
        )
        s.click(button(/^Inbox, \d+ need you · ⌘J$/))
        s.expectMount(InboxCarousel({ index: 0 }))
        s.click(button("Next"))
        s.expect(HtmlLocator.role("heading", { name: "Archive aask_one?" })).toExist()
        s.expect(HtmlLocator.role("link", { name: /Sweep old agents/ })).toHaveAttribute(
          "href",
          "/agent/t7",
        )
        // The question itself opens the agent that asked it.
        s.expect(HtmlLocator.role("link", { name: "Archive aask_one?" })).toHaveAttribute(
          "href",
          "/agent/t7",
        )
        // Every ask shows, with no chips to filter them.
        s.expect(Locator.text("2 of 3")).toExist()
        s.expect(button("all")).toBeAbsent()
        s.expect(button("Docs agent")).toBeAbsent()
        s.click(button("Next"))
        s.expect(HtmlLocator.role("heading", { name: "Archive aask_two?" })).toExist()
        s.click(button(/Archive it/)).expectHas(AnswerAsk)
        s.resolve(
          AnswerAsk,
          AppMessage.SettledAsk({
            ask: { ...agentAsk("aask_two", 20, "Docs agent"), state: "answered" },
          }),
        )
        // Answered, it leaves the rest.
        s.expect(Locator.text("2 of 2")).toExist()
      }),
  )

  it.effect(
    "on Now a long option wraps inside its card, and an ask's why draws its Markdown link",
    () =>
      Effect.gen(function* () {
        const s = yield* scene([
          ask("sweep", 0, {
            bot: "sweep",
            question: "What should happen to the studies?",
            why: "Opened [#91](https://github.com/example/site/pull/91) for the **website**.",
            options: [
              {
                id: "merge",
                label:
                  "Merge with lending and review-platform studies as drafts (ship Call Coach, Gobsmack, the website #90 and the topic API for both) — https://github.com/example/very-long-repository-name/pull/91/files#diff-0123456789abcdef0123456789abcdef",
              },
              { id: "keep", label: "Keep them apart" },
            ],
          }),
        ])
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({ fleet: { core: "devbox", connected: true, terminals: [] } }),
        )
        // Each card and its choices may shrink inside the page.
        s.expect(HtmlLocator.role("article", { name: /from sweep/ }))
          .toHaveAttribute("class", /\bmin-w-0\b/)
          .expect(button(/Merge with lending/))
          .toHaveAttribute("class", /\bwrap-anywhere\b/)
          .expect(button(/Merge with lending/))
          .toHaveAttribute("class", /\bmax-w-full\b/)
          .expect(button(/Merge with lending/))
          .toHaveAttribute("class", /^(?!.*\bwhitespace-nowrap\b)/)
          .expect(HtmlLocator.role("link", { name: "#91" }))
          .toHaveAttribute("href", "https://github.com/example/site/pull/91")
          .expect(HtmlLocator.role("article", { name: /from sweep/ }))
          .toHaveText(/^(?!.*\[#91\]).*Opened #91 for the website\./s)
      }),
  )
})
