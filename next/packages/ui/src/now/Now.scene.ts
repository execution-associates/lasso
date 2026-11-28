import { Component } from "@effect/ui"
import { HtmlCommand } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { blocked, bot, done, lassos, terminal, working } from "../domain/fleet.fixtures.ts"
import type { Terminal } from "../domain/fleet.ts"
import { ask, epoch } from "../domain/parley.fixtures.ts"
import type { Parked } from "../domain/parked.ts"
import { TerminalMenu, TerminalMenuEvents } from "../deck/TerminalMenu.ts"
import { AskCard, AskCardEvents } from "../parley/AskCard.ts"
import {
  Answer,
  CloseTerminal,
  ForgetParked,
  ListParked,
  ListProjects,
  Now,
  NowEvents,
  NowMessage,
  ParkQuiet,
  ParkTerminal,
  RememberCheckout,
  RememberProject,
  ResumeParked,
  StartAgent,
  TrustFolder,
} from "./Now.ts"

const question = "answer: Tea or coffee? (Tea · Coffee · Water)"
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

/** When the parked list was read, in every scene. */
const now = 10_000_000

const listed = (parked: ReadonlyArray<Parked>) => NowMessage.SucceededListParked({ parked, now })

const parkedAgent = (id: number, title: string, minutesAgo: number): Parked => ({
  id,
  title,
  cwd: `/work/${title}`,
  machine: null,
  labels: { "lasso.kind": "agent", "lasso.project": "app" },
  summary: `${title} is done`,
  parkedMs: now - minutesAgo * 60_000,
})

const scene = (
  terminals: ReadonlyArray<Terminal>,
  seen: Record<string, number> = {},
  parked: ReadonlyArray<Parked> = [],
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Now, { terminals, seen, asks: [], active: true })
    s.resolve(
      ListProjects,
      NowMessage.SucceededListProjects({ projects: [{ name: "app", path: "/work/app" }] }),
    ).resolve(ListParked, listed(parked))
    return s
  })

describe("Now", () => {
  it.effect("an option button answers with its place in the dialog and the question as shown", () =>
    Effect.gen(function* () {
      const s = yield* scene([blocked("t1", 1, question), done("t2", 2)])
      s.click(button(/Coffee/)).expectExact(Answer)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        terminal: "t1",
        choice: 2,
        expect: question,
      })
      s.resolve(Answer, NowMessage.FailedAnswer({ reason: "the question is gone" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the question is gone")
    }),
  )

  it.effect("a digit presses that option of the first question card", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        blocked("permission", 1),
        blocked("later", 9, "answer: Ship it? (Yes · No)"),
        blocked("first", 5, question),
      ])
      s.fireDocument("keydown", { key: "3" }).expectExact(Answer)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        terminal: "first",
        choice: 3,
        expect: question,
      })
      s.resolve(Answer, NowMessage.FailedAnswer({ reason: "refused" }))
      s.fireDocument("keydown", { key: "4" })
      assert.strictEqual(s.pending.length, 0)
    }),
  )

  it.effect("Enter opens the first card and d dismisses the first finished one", () =>
    Effect.gen(function* () {
      const s = yield* scene([done("d1", 1), blocked("b1", 7, question)])
      s.fireDocument("keydown", { key: "Enter" })
        .emitted(NowEvents.RequestedOpen({ address: "b1" }))
        .fireDocument("keydown", { key: "d" })
        .emitted(NowEvents.RequestedDismiss({ address: "d1" }))
    }),
  )

  it.effect("the keys are off while Now is behind a terminal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Now, {
        terminals: [blocked("b1", 1, question)],
        seen: {},
        asks: [],
        active: false,
      })
      s.resolve(ListProjects, NowMessage.FailedListProjects()).resolve(
        ListParked,
        NowMessage.FailedListParked(),
      )
      assert.throws(() => s.fireDocument("keydown", { key: "1" }))
    }),
  )

  it.effect("Close is offered only for terminals lasso started", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        done("mine-done", 1, { labels: lassos }),
        done("theirs-done", 2),
        terminal("mine-quiet", { labels: lassos }),
        terminal("theirs-quiet", { labels: { where: "stephan / foo" } }),
        blocked("mine-asking", 3, question),
        { ...working("mine-working"), labels: lassos },
      ])
      s.expect(button("Close mine-done"))
        .toExist()
        .expect(button("Close mine-quiet"))
        .toExist()
        .expect(button("Close theirs-done"))
        .toBeAbsent()
        .expect(button("Close theirs-quiet"))
        .toBeAbsent()
        .expect(button("Close mine-asking"))
        .toBeAbsent()
        .expect(button("Close mine-working"))
        .toBeAbsent()
        .click(button("Close mine-quiet"))
        .expectExact(CloseTerminal)
      assert.deepStrictEqual(s.pending[0]?.command.args, { terminal: "mine-quiet" })
      s.resolve(CloseTerminal, NowMessage.FailedCloseTerminal({ reason: "could not close" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("could not close")
    }),
  )

  it.effect("Park is offered only for lasso's own agents that are not working", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        done("mine-done", 1, { labels: lassos }),
        done("theirs-done", 2),
        terminal("mine-quiet", { labels: lassos }),
        terminal("theirs-quiet", { labels: { where: "stephan / foo" } }),
        terminal("a-shell", { labels: { "lasso.kind": "shell" } }),
        { ...blocked("mine-asking", 3, question), labels: lassos },
        { ...working("mine-working"), labels: lassos },
        bot("stub", "b1", done("b1", 4)),
      ])
      for (const name of ["mine-done", "mine-quiet"]) {
        s.expect(button(`Park ${name}`)).toExist()
      }
      for (const name of [
        "theirs-done",
        "theirs-quiet",
        "a-shell",
        "mine-asking",
        "mine-working",
        "stub",
      ]) {
        s.expect(button(`Park ${name}`)).toBeAbsent()
      }
      s.click(button("Park mine-quiet")).expectExact(ParkTerminal)
      assert.deepStrictEqual(s.pending[0]?.command.args, { terminal: "mine-quiet" })
      s.resolve(ParkTerminal, NowMessage.FailedParkTerminal({ reason: "it is working" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("it is working")
      // A park that lands reads the list again, and the heading counts it.
      s.click(button("Park mine-done"))
        .resolve(ParkTerminal, NowMessage.SucceededParkTerminal())
        .resolve(ListParked, listed([parkedAgent(1, "mine-done", 0)]))
        .expect(button("Parked · 1"))
        .toHaveAttribute("aria-expanded", "false")
    }),
  )

  it.effect("a right click on a row opens its menu, which parks or closes as the buttons do", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        terminal("mine-quiet", { labels: lassos }),
        terminal("theirs-quiet"),
        bot("stub", "b1"),
      ])
      const open = (row: RegExp) => s.fire(button(row), "contextmenu", { x: 30, y: 80 })
      // Nothing to offer, so the browser's own menu is left alone.
      for (const row of [/^app · theirs-quiet/, /^bots · stub/]) {
        open(row).expectIgnored()
        assert.isFalse(s.defaultPrevented)
        assert.throws(() => s.childEmit(TerminalMenu, "menu-1", TerminalMenuEvents.Dismissed()))
      }
      open(/^app · mine-quiet/).expectDefaultPrevented()
      // Another right click opens a new menu in its place, and the old one's word is late.
      open(/^app · mine-quiet/)
      assert.throws(() => s.childEmit(TerminalMenu, "menu-1", TerminalMenuEvents.Dismissed()))
      s.childEmit(TerminalMenu, "menu-2", TerminalMenuEvents.Chose({ item: "park" })).expectExact(
        ParkTerminal,
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, { terminal: "mine-quiet" })
      s.resolve(ParkTerminal, NowMessage.SucceededParkTerminal()).resolve(ListParked, listed([]))
      assert.throws(() => s.childEmit(TerminalMenu, "menu-2", TerminalMenuEvents.Dismissed()))
      // Close keeps its word on a worktree that still holds work.
      open(/^app · mine-quiet/)
      s.childEmit(TerminalMenu, "menu-3", TerminalMenuEvents.Chose({ item: "close" })).expectExact(
        CloseTerminal,
      )
      s.resolve(CloseTerminal, NowMessage.SucceededCloseTerminal({ kept: "it has changes" }))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Worktree kept: it has changes")
      // A menu dismissed is gone.
      open(/^app · mine-quiet/)
      s.childEmit(TerminalMenu, "menu-4", TerminalMenuEvents.Dismissed())
      assert.throws(() => s.childEmit(TerminalMenu, "menu-4", TerminalMenuEvents.Dismissed()))
    }),
  )

  it.effect("Park all quiet parks lasso's quiet agents and says how many", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        terminal("q1", { labels: lassos }),
        terminal("q2", { labels: lassos }),
        terminal("theirs"),
        { ...working("busy"), labels: lassos },
        done("finished", 1, { labels: lassos }),
      ])
      s.click(button("Park all quiet")).expectExact(ParkQuiet)
      assert.deepStrictEqual(s.pending[0]?.command.args, { terminals: ["q1", "q2"] })
      s.resolve(ParkQuiet, NowMessage.CompletedParkQuiet({ parked: 2, refused: 0, reason: null }))
        .resolve(ListParked, listed([parkedAgent(1, "q1", 0), parkedAgent(2, "q2", 0)]))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Parked 2 agents.")
    }),
  )

  it.effect("Park all quiet is not offered when no quiet terminal is lasso's agent", () =>
    Effect.gen(function* () {
      const s = yield* scene([terminal("theirs"), { ...working("busy"), labels: lassos }])
      s.expect(button("Park all quiet")).toBeAbsent()
    }),
  )

  it.effect("the parked list is folded with its count, and a resumed agent leaves it", () =>
    Effect.gen(function* () {
      const s = yield* scene([], {}, [parkedAgent(1, "tidy", 5), parkedAgent(2, "report", 180)])
      const list = HtmlLocator.role("list", { name: "Parked agents" })
      s.expect(button("Parked · 2"))
        .toHaveAttribute("aria-expanded", "false")
        .expect(list)
        .toBeAbsent()
        .click(button("Parked · 2"))
        .expect(list)
        .toHaveText(/app · tidy.*tidy is done.*5 min ago.*app · report.*report is done.*3 h ago/s)
      s.click(button("Resume tidy")).expectExact(ResumeParked)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: 1 })
      // One at a time: a second press while the first is on its way does nothing.
      s.keepPending(ResumeParked).click(button("Resume report"))
      assert.strictEqual(s.pending.length, 1)
      s.resolve(ResumeParked, NowMessage.SucceededResumeParked({ id: 1, address: "t9" }))
        .emitted(NowEvents.ResumedAgent({ address: "t9" }))
        .expect(button("Parked · 1"))
        .toExist()
        .expect(button("Resume tidy"))
        .toBeAbsent()
        .expect(button("Resume report"))
        .toExist()
    }),
  )

  it.effect("a resume the server refuses says why and keeps the agent parked", () =>
    Effect.gen(function* () {
      const s = yield* scene([], {}, [parkedAgent(1, "tidy", 5)])
      s.click(button("Parked · 1"))
        .click(button("Resume tidy"))
        .resolve(ResumeParked, NowMessage.FailedResumeParked({ reason: "its folder is gone" }))
        .resolve(ListParked, listed([parkedAgent(1, "tidy", 5)]))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("its folder is gone")
        .expect(button("Resume tidy"))
        .toExist()
    }),
  )

  it.effect("Forget asks once, inline, before it forgets", () =>
    Effect.gen(function* () {
      const s = yield* scene([], {}, [parkedAgent(1, "tidy", 5)])
      s.click(button("Parked · 1")).click(button("Forget tidy")).expectNone()
      s.expect(HtmlLocator.role("list", { name: "Parked agents" })).toHaveText(
        /Forget tidy\? Its conversation stays in its folder\./,
      )
      s.click(button("Keep")).expectNone()
      s.click(button("Forget tidy")).click(button("Forget")).expectExact(ForgetParked)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: 1 })
      s.resolve(ForgetParked, NowMessage.CompletedForgetParked({ reason: null }))
        .resolve(ListParked, listed([]))
        .expect(button(/Parked/))
        .toBeAbsent()
    }),
  )

  it.effect("the checkout choice is remembered per project and goes with the request", () =>
    Effect.gen(function* () {
      const prompt = HtmlLocator.role("textbox", { name: "Prompt for a new agent" })
      const inRepo = HtmlLocator.role("radio", { name: "In the repo" })
      const worktree = HtmlLocator.role("radio", { name: "Own worktree" })
      const s = yield* scene([terminal("t1", { cwd: "/work/app" })])
      s.expect(worktree).toHaveAttribute("aria-checked", "true")
      s.click(inRepo).expectExact(RememberCheckout)
      assert.deepStrictEqual(s.pending[0]?.command.args, { path: "/work/app", checkout: "none" })
      s.resolve(RememberCheckout, Component.noop)
        .expect(inRepo)
        .toHaveAttribute("aria-checked", "true")
        .expect(worktree)
        .toHaveAttribute("aria-checked", "false")
      s.type(prompt, "tidy up").submit(prompt).expectExact(StartAgent)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        cwd: "/work/app",
        prompt: "tidy up",
        checkout: "none",
      })
      s.resolve(StartAgent, NowMessage.FailedStartAgent({ reason: "no such folder" }))
    }),
  )

  it.effect("a close that leaves the worktree behind says why, quietly", () =>
    Effect.gen(function* () {
      const s = yield* scene([terminal("mine", { labels: lassos })])
      s.click(button("Close mine"))
        .resolve(
          CloseTerminal,
          NowMessage.SucceededCloseTerminal({ kept: "2 uncommitted file(s)" }),
        )
        .expect(HtmlLocator.role("status"))
        .toHaveText("Worktree kept: 2 uncommitted file(s)")
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
    }),
  )

  it.effect("a folder-trust dialog is a card of its own, and Trust answers it", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        terminal("t1", {
          cwd: "/work/unknown",
          status: { state: "blocked", kind: "permission", msg: "trust this folder" },
          statusMs: 1,
        }),
      ])
      const card = HtmlLocator.role("article")
      s.expect(card)
        .toHaveText(/Trust this folder\?/)
        .expect(card)
        .toHaveText(/\/work\/unknown/)
      s.click(button("Trust")).expectExact(TrustFolder)
      assert.deepStrictEqual(s.pending[0]?.command.args, { terminal: "t1" })
      s.resolve(TrustFolder, NowMessage.FailedTrustFolder({ reason: "the dialog is gone" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the dialog is gone")
        .click(button(/Open/))
        .emitted(NowEvents.RequestedOpen({ address: "t1" }))
    }),
  )

  it.effect("any other permission prompt shows its message and opens the terminal", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        terminal("t1", {
          status: { state: "blocked", kind: "permission", msg: "Run rm -rf build?" },
          statusMs: 1,
        }),
      ])
      s.expect(HtmlLocator.role("article"))
        .toHaveText(/Run rm -rf build\?/)
        .expect(button("Trust"))
        .toBeAbsent()
        .click(button(/Open/))
        .emitted(NowEvents.RequestedOpen({ address: "t1" }))
    }),
  )

  it.effect("bots have a list of their own, and one that asks still raises a card", () =>
    Effect.gen(function* () {
      const s = yield* scene([
        bot("asker", "b1", blocked("b1", 1, question)),
        bot("busy", "b2", working("b2")),
        bot("ended", "b3", done("b3", 2)),
        working("w1"),
        terminal("q1"),
      ])
      const heading = (name: string) => HtmlLocator.role("heading", { name })
      s.expect(heading("Needs you · 1"))
        .toExist()
        .expect(HtmlLocator.role("article"))
        .toHaveText(/bots · asker.*Tea or coffee\?/s)
        .expect(heading("Working · 1"))
        .toExist()
        .expect(heading("Quiet · 1"))
        .toExist()
        .expect(heading("Bots · 2"))
        .toExist()
        .click(button(/bots · busy/))
        .emitted(NowEvents.RequestedOpen({ address: "b2" }))
        // Its question answers from the card like any other.
        .click(button(/Coffee/))
        .expectExact(Answer)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        terminal: "b1",
        choice: 2,
        expect: question,
      })
      s.resolve(Answer, Component.noop)
    }),
  )

  it.effect("with no bot running there is no Bots list", () =>
    Effect.gen(function* () {
      const s = yield* scene([terminal("q1")])
      s.expect(HtmlLocator.role("heading", { name: /Bots/ })).toBeAbsent()
    }),
  )

  it.effect("a seen finished terminal has no card", () =>
    Effect.gen(function* () {
      const s = yield* scene([done("d1", 1)], { d1: 1 })
      s.expect(HtmlLocator.role("heading", { name: "Nothing needs you" }))
        .toExist()
        .expect(HtmlLocator.role("article"))
        .toBeAbsent()
    }),
  )

  it.effect("starts an agent in the picked project and reports its terminal", () =>
    Effect.gen(function* () {
      const project = HtmlLocator.role("combobox", { name: "Project" })
      const prompt = HtmlLocator.role("textbox", { name: "Prompt for a new agent" })
      const s = yield* scene([terminal("t1", { cwd: "/somewhere/else" })])
      s.expect(project).toHaveValue("/somewhere/else")
      s.fire(project, "focus").type(project, "ap").keydown(project, "Enter")
      assert.isTrue(s.defaultPrevented)
      s.resolve(RememberProject, Component.noop).resolve(HtmlCommand.Focus, { found: true })
      s.expect(project).toHaveValue("app")
      s.type(prompt, "fix the build").submit(prompt).expectExact(StartAgent)
      // A project nobody chose for starts in a worktree of its own.
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        cwd: "/work/app",
        prompt: "fix the build",
        checkout: "worktree",
      })
      s.resolve(StartAgent, NowMessage.SucceededStartAgent({ address: "t7" }))
        .emitted(NowEvents.StartedAgent({ address: "t7" }))
        .expect(prompt)
        .toHaveValue("")
    }),
  )

  it.effect("a bot's ask is a card in the same queue, and what it settles goes up", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Now, {
        terminals: [blocked("t1", epoch + 30_000, question), done("t2", 2)],
        seen: {},
        asks: [ask("a1", 10), ask("a2", 300)],
        active: true,
      })
      s.resolve(ListProjects, NowMessage.FailedListProjects()).resolve(
        ListParked,
        NowMessage.FailedListParked(),
      )
      s.expect(HtmlLocator.role("heading", { name: "Needs you · 4" })).toExist()
      const answered = ask("a1", 10, { state: "answered", revision: 2 })
      s.childEmit(AskCard, "a1", AskCardEvents.Settled({ ask: answered })).emitted(
        NowEvents.SettledAsk({ ask: answered }),
      )
      // The first card is the ask, so Enter opens its thread.
      s.fireDocument("keydown", { key: "Enter" }).emitted(
        NowEvents.RequestedOpenThread({ bot: "stub", thread: "t_main" }),
      )
      // Its options are the digits' too, so they are not the terminal's.
      s.fireDocument("keydown", { key: "1" })
      assert.strictEqual(s.pending.length, 0)
    }),
  )

  it.effect("the digits are the terminal's when its question waits longest", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Now, {
        terminals: [blocked("t1", epoch, question)],
        seen: {},
        asks: [ask("a1", 100)],
        active: true,
      })
      s.resolve(ListProjects, NowMessage.FailedListProjects()).resolve(
        ListParked,
        NowMessage.FailedListParked(),
      )
      s.fireDocument("keydown", { key: "2" }).expectExact(Answer)
      s.resolve(Answer, NowMessage.FailedAnswer({ reason: "refused" }))
    }),
  )
})
