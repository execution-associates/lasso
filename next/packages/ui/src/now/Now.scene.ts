import { Component } from "@effect/ui"
import { HtmlCommand } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { blocked, bot, done, lassos, terminal, working } from "../domain/fleet.fixtures.ts"
import type { Terminal } from "../domain/fleet.ts"
import {
  Answer,
  CloseTerminal,
  ListProjects,
  Now,
  NowEvents,
  NowMessage,
  RememberCheckout,
  RememberProject,
  StartAgent,
  TrustFolder,
} from "./Now.ts"

const question = "answer: Tea or coffee? (Tea · Coffee · Water)"
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

const scene = (terminals: ReadonlyArray<Terminal>, seen: Record<string, number> = {}) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Now, { terminals, seen, active: true })
    s.resolve(
      ListProjects,
      NowMessage.SucceededListProjects({ projects: [{ name: "app", path: "/work/app" }] }),
    )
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
        active: false,
      })
      s.resolve(ListProjects, NowMessage.FailedListProjects())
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
})
