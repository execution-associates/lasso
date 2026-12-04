import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { ask, at } from "../domain/chat.fixtures.ts"
import { askRoute, href } from "../routes.ts"
import { askPath, type Ask } from "../domain/chat.ts"
import { Router } from "@effect/ui"
import {
  AnswerAsk,
  AskCard,
  AskCardEvents,
  AskCardMessage,
  DropAsk,
  OpenAskThread,
  ReopenAsk,
} from "./AskCard.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

/** The card's head: its kind, who asks, Dismiss and its time. */
const cardHead: Locator.Locator = {
  description: "card-head",
  all: (root) =>
    Locator.elements(root).filter((one) =>
      (one.attrs?.class ?? "").split(" ").includes("card-head"),
    ),
}

const scene = (shown: Ask, keyed = false, linked = true) =>
  HtmlScene.make(AskCard, { ask: shown, first: true, keyed, linked })

/** The card as its thread keeps it once settled. */
const record = (shown: Ask) =>
  HtmlScene.make(AskCard, { ask: shown, first: false, keyed: false, linked: false, closed: true })

describe("AskCard", () => {
  it.effect("an option answers with its id, and the card reports what chat said", () =>
    Effect.gen(function* () {
      const shown = ask("a1", 1, { why: "It unblocks the invoice." })
      const s = yield* scene(shown)
      s.expect(HtmlLocator.role("article"))
        .toHaveText(/Ask.*stub.*Question a1\?.*It unblocks the invoice\./s)
        .expect(HtmlLocator.role("link", { name: "stub" }))
        .toHaveAttribute("href", href(askRoute({ bot: "stub" })))
        .click(button("No"))
        .expectExact(AnswerAsk)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "a1", choice: "no", other: null })
      const answered = { ...shown, state: "answered" as const, revision: 2 }
      s.resolve(AnswerAsk, AskCardMessage.SucceededAnswerAsk({ ask: answered })).emitted(
        AskCardEvents.Settled({ ask: answered }),
      )
    }),
  )

  it.effect(
    "its labels show where it is listed, not inside a conversation; Dismiss sits in its head, left of its time",
    () =>
      Effect.gen(function* () {
        const labelled = ask("a1", 1, { labels: ["isb", "walkthrough"] })
        const listed = yield* scene(labelled)
        listed.expect(Locator.text("walkthrough")).toExist()
        listed.expect(Locator.inside(cardHead, button("Dismiss stub's question"))).toExist()
        const inline = yield* scene(labelled, false, false)
        inline.expect(Locator.text("walkthrough")).toBeAbsent()
        inline.expect(Locator.inside(cardHead, button("Dismiss stub's question"))).toExist()
      }),
  )

  it.effect("the digits press the options of the keyed card only", () =>
    Effect.gen(function* () {
      const s = yield* scene(ask("a1", 1), true)
      s.fireDocument("keydown", { key: "1" }).expectExact(AnswerAsk)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "a1", choice: "yes", other: null })
      s.resolve(AnswerAsk, AskCardMessage.FailedAnswerAsk({ reason: "the ask is closed" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the ask is closed")
      // No third option, so nothing is sent.
      s.fireDocument("keydown", { key: "3" })
      assert.strictEqual(s.pending.length, 0)
      const unkeyed = yield* scene(ask("a2", 1))
      assert.throws(() => unkeyed.fireDocument("keydown", { key: "1" }))
    }),
  )

  it.effect(
    "the own-words line answers in the person's words; inside its thread the card sits inline",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(ask("a1", 1), false, false)
        const line = HtmlLocator.role("textbox", { name: "Answer stub in your own words" })
        s.expect(HtmlLocator.role("article"))
          .toHaveText(/stub asks/)
          .expect(HtmlLocator.role("link"))
          .toBeAbsent()
          .expect(button("Send"))
          .toBeDisabled()
          .type(line, "  Thursday instead  ")
          .submit(Locator.tag("form"))
          .keepPending(AnswerAsk)
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
          id: "a1",
          choice: null,
          other: "Thursday instead",
        })
        s.resolve(AnswerAsk, AskCardMessage.FailedAnswerAsk({ reason: "refused" }))
          // Cmd+Enter sends it as well as the form's Enter.
          .fire(line, "keydown", { key: "Enter", metaKey: true })
          .keepPending(AnswerAsk)
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
          id: "a1",
          choice: null,
          other: "Thursday instead",
        })
        s.resolve(AnswerAsk, AskCardMessage.FailedAnswerAsk({ reason: "refused" }))
        const closed = yield* scene(ask("a2", 1, { allow_other: false }))
        closed.expect(line).toBeAbsent()
      }),
  )

  it.effect("Drop leaves one quiet line, and Undo brings the ask back", () =>
    Effect.gen(function* () {
      const shown = ask("a1", 1)
      const s = yield* scene(shown)
      s.click(button("Dismiss stub's question")).expectExact(DropAsk)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "a1" })
      const dropped: Ask = { ...shown, state: "dropped", revision: 2, reopen_until: at(61) }
      s.resolve(DropAsk, AskCardMessage.SucceededDropAsk({ ask: dropped })).emitted(
        AskCardEvents.Settled({ ask: dropped }),
      )
      // The owner of the asks hands the dropped one back.
      s.props({ ask: dropped, first: false, keyed: false, linked: true })
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Dismissed\..*Undo.*stub: Question a1\?/s)
        .expect(HtmlLocator.role("article"))
        .toBeAbsent()
        .click(button("Undo"))
        .expectExact(ReopenAsk)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "a1" })
      const reopened: Ask = { ...shown, revision: 3 }
      s.resolve(ReopenAsk, AskCardMessage.SucceededReopenAsk({ ask: reopened })).emitted(
        AskCardEvents.Settled({ ask: reopened }),
      )
    }),
  )

  it.effect("the Undo line goes once chat no longer takes the drop back", () =>
    Effect.gen(function* () {
      const dropped = ask("a1", 1, { state: "dropped", reopen_until: at(61) })
      const s = yield* scene(dropped)
      s.subscription(`undo:"5 seconds"`, AskCardMessage.Ticked({ now: Date.parse(at(30)) }))
        .expect(button("Undo"))
        .toExist()
        .subscription(`undo:"5 seconds"`, AskCardMessage.Ticked({ now: Date.parse(at(62)) }))
        .expect(button("Undo"))
        .toBeAbsent()
    }),
  )

  it.effect("a permission ask shows the tool and its input as text, never as markup", () =>
    Effect.gen(function* () {
      const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>'
      const s = yield* scene(
        ask("p1", 1, {
          category: "permission",
          question: "Allow Bash?",
          allow_other: false,
          options: [
            { id: "allow", label: "Allow" },
            { id: "deny", label: "Deny" },
          ],
          permission: {
            tool_name: "Bash <b>bold</b>",
            description: "Runs <i>a command</i>",
            input_preview: hostile,
          },
        }),
      )
      s.expect(Locator.tag("pre"))
        .toHaveText(hostile)
        .expect(Locator.tag("img"))
        .toBeAbsent()
        .expect(Locator.tag("script"))
        .toBeAbsent()
        .expect(Locator.tag("b"))
        .toBeAbsent()
        .expect(Locator.tag("i"))
        .toBeAbsent()
        .expect(button("Allow"))
        .toExist()
        .expect(button("Deny"))
        .toExist()
        .click(button("Deny"))
        .keepPending(AnswerAsk)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "p1", choice: "deny", other: null })
      s.resolve(AnswerAsk, AskCardMessage.FailedAnswerAsk({ reason: "refused" }))
    }),
  )

  it.effect(
    "Open thread makes the ask's own thread and goes there; inside it, the card offers none",
    () =>
      Effect.gen(function* () {
        const shown = ask("a1", 1)
        const s = yield* scene(shown)
        s.click(button("Open the thread for stub's question")).expectExact(OpenAskThread)
        assert.deepStrictEqual(s.pending[0]?.command.args, { id: "a1" })
        s.resolve(
          OpenAskThread,
          AskCardMessage.SucceededOpenThread({ bot: "stub", thread: "t_a1" }),
        ).expectExact(Router.Push)
        s.resolve(Router.Push, "navigated" as never)
        const inside = yield* HtmlScene.make(AskCard, {
          ask: { ...shown, discussion_thread_id: "t_a1" },
          first: true,
          keyed: false,
          linked: false,
          here: "t_a1",
        })
        inside.expect(button("Open the thread for stub's question")).toBeAbsent()
      }),
  )

  it.effect(
    "an agent's ask names the agent, links to it, shows its labels, has no thread, and dismisses through lasso",
    () =>
      Effect.gen(function* () {
        const shown = ask("aask_x1", 1, {
          bot: "",
          thread_id: "",
          agent: { address: "t7", title: "Sweep old agents", page: "/agent/t7", source: "tool" },
          labels: ["sweep", "pr-84"],
        })
        const s = yield* scene(shown)
        s.expect(HtmlLocator.role("article"))
          .toHaveText(/Sweep old agents.*Question aask_x1\?.*sweep.*pr-84/s)
          .expect(HtmlLocator.role("link", { name: "Sweep old agents" }))
          .toHaveAttribute("href", "/agent/t7")
          .expect(button(/Open the thread/))
          .toBeAbsent()
          .click(button("Dismiss Sweep old agents's question"))
          .expectExact(DropAsk)
        assert.deepStrictEqual(s.pending[0]?.command.args, { id: "aask_x1" })
        assert.strictEqual(askPath("aask_x1"), "/api/agent-asks/aask_x1")
        assert.strictEqual(askPath("ask_1"), "/api/chat/asks/ask_1")
        const dropped = { ...shown, state: "dropped" as const }
        s.resolve(DropAsk, AskCardMessage.SucceededDropAsk({ ask: dropped })).emitted(
          AskCardEvents.Settled({ ask: dropped }),
        )
      }),
  )

  it.effect(
    "in its thread a settled ask stays as a dimmed card saying how it ended; elsewhere it goes",
    () =>
      Effect.gen(function* () {
        const withdrawn = yield* record(
          ask("a1", 1, {
            bot: "jessica",
            state: "withdrawn",
            resolution: "Superseded: you asked for the fuller draft.",
          }),
        )
        withdrawn
          .expect(HtmlLocator.role("article", { name: /closed: Question a1\?/ }))
          .toHaveText(
            /jessica.*Question a1\?.*Withdrawn by jessica · Superseded: you asked for the fuller draft\./s,
          )
          .expect(button("Yes"))
          .toBeAbsent()
          .expect(button(/Dismiss/))
          .toBeAbsent()
        const answered = yield* record(
          ask("a2", 1, { state: "answered", answer: { choice: "no", label: "No" } }),
        )
        answered.expect(HtmlLocator.role("status")).toHaveText("Answered · No")
        const own = yield* record(ask("a3", 1, { state: "answered", answer: { other: "Friday" } }))
        own.expect(HtmlLocator.role("status")).toHaveText("Answered · Friday")
        const dismissed = yield* record(ask("a4", 1, { state: "dropped" }))
        dismissed.expect(HtmlLocator.role("status")).toHaveText("Dismissed")
        const expired = yield* record(ask("a5", 1, { state: "expired" }))
        expired.expect(HtmlLocator.role("status")).toHaveText("Expired")
        // Outside its thread (the Inbox, a carousel) a settled ask leaves nothing.
        const gone = yield* scene(ask("a6", 1, { state: "withdrawn" }))
        gone.expect(HtmlLocator.role("article")).toBeAbsent()
      }),
  )

  it.effect(
    "a long option wraps inside the card, and the why is the bot's Markdown: a link reads as its text",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(
          ask("a1", 1, {
            labels: ["sweep-agent-with-a-label-far-too-long-for-one-card-at-phone-width"],
            options: [
              {
                id: "merge",
                label:
                  "Merge with lending and review-platform studies as drafts (ship Call Coach, Gobsmack, the website #90 and the topic API for both) — https://github.com/example/very-long-repository-name/pull/91/files#diff-0123456789abcdef0123456789abcdef",
              },
              { id: "no", label: "No" },
            ],
            why: "Opened [#91](https://github.com/example/site/pull/91) as a **draft**; plain words stay plain.",
          }),
        )
        // Each choice may shrink and wrap: never wider than its row, breaking a word only when it must.
        s.expect(button(/Merge with lending/))
          .toHaveAttribute("class", /\bwhitespace-normal\b/)
          .expect(button(/Merge with lending/))
          .toHaveAttribute("class", /\bwrap-anywhere\b/)
          .expect(button(/Merge with lending/))
          .toHaveAttribute("class", /\bmax-w-full\b/)
          .expect(button(/Merge with lending/))
          .toHaveAttribute("class", /\bmin-w-0\b/)
          .expect(button(/Merge with lending/))
          .toHaveAttribute("class", /^(?!.*\bwhitespace-nowrap\b)/)
          .expect(Locator.text("sweep-agent-with-a-label-far-too-long-for-one-card-at-phone-width"))
          .toHaveAttribute("class", /\btruncate-1\b/)
        s.expect(HtmlLocator.role("link", { name: "#91" }))
          .toHaveAttribute("href", "https://github.com/example/site/pull/91")
          .expect(Locator.tag("strong"))
          .toHaveText("draft")
          .expect(HtmlLocator.role("article"))
          .toHaveText(/Opened #91 as a draft; plain words stay plain\./)
          .expect(HtmlLocator.role("article"))
          .toHaveText(/^(?!.*\[#91\])/s)
      }),
  )
})
