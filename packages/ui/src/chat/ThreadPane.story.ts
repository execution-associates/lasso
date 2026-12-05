import { Component } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator, Story } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { ask, at, message } from "../domain/chat.fixtures.ts"
import type { Message } from "../domain/chat.ts"
import { AskCard, AskCardEvents } from "./AskCard.ts"
import {
  LoadEarlier,
  LoadMessages,
  RememberDraft,
  SendMessage,
  ThreadAttach,
  ThreadPane,
  ThreadPaneEvents,
  ThreadPaneMessage,
  WatchTop,
} from "./ThreadPane.ts"

const props = { thread: "t_main", bot: "stub", asks: [], running: true }

const loaded = (messages: ReadonlyArray<Message>, older: string | null = null) =>
  ThreadPaneMessage.SucceededLoadMessages({ messages, older })

/** The pane once chat has read out the thread. */
const story = (messages: ReadonlyArray<Message> = [], older: string | null = null) =>
  Effect.map(Story.make(ThreadPane, props), (s) => s.resolve(LoadMessages, loaded(messages, older)))

type Sent = { readonly thread: string; readonly text: string; readonly clientId: string }

const ids = (messages: ReadonlyArray<Message>) => messages.map((one) => one.id)

describe("ThreadPane", () => {
  it.effect("a send shows at once and is reconciled by its client id, whoever says so first", () =>
    Effect.gen(function* () {
      const s = yield* story([message("m1", 1)])
      s.send(ThreadPaneMessage.UpdatedDraft({ value: "  What is 2 + 2?  " })).resolve(
        RememberDraft,
        Component.noop,
      )
      s.send(ThreadPaneMessage.PressedSend())
      const sent = s.pending.find((run) => run.command.name === SendMessage.name)!.command
        .args as Sent
      assert.strictEqual(sent.thread, "t_main")
      assert.strictEqual(sent.text, "What is 2 + 2?")
      assert.match(sent.clientId, /^[A-Za-z0-9._-]{1,64}$/)
      // There before chat has said a word, and the composer is empty.
      assert.deepStrictEqual(s.model.pending, [{ clientId: sent.clientId, text: sent.text }])
      assert.strictEqual(s.model.draft, "")
      s.resolve(RememberDraft, Component.noop).keepPending(SendMessage)
      // The stream brings the message before the request answers: it is there once.
      const landed = message("m2", 2, {
        role: "person",
        text: sent.text,
        client_id: sent.clientId,
        state: "queued",
      })
      s.subscription('chat:"live"', ThreadPaneMessage.ArrivedMessage({ message: landed }))
      assert.deepStrictEqual(ids(s.model.messages), ["m1", "m2"])
      assert.deepStrictEqual(s.model.pending, [])
      s.resolve(
        SendMessage,
        ThreadPaneMessage.SucceededSendMessage({ clientId: sent.clientId, message: landed }),
      )
      assert.deepStrictEqual(ids(s.model.messages), ["m1", "m2"])
      // Its state follows the stream.
      s.subscription(
        'chat:"live"',
        ThreadPaneMessage.ChangedMessageState({
          thread: "t_main",
          message: "m2",
          state: "delivered",
        }),
      )
      assert.strictEqual(s.model.messages[1]?.state, "delivered")
    }),
  )

  it.effect(
    "a refused send is rolled back, and sending the same words again is the same send",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(ThreadPaneMessage.UpdatedDraft({ value: "Hello" })).resolve(
          RememberDraft,
          Component.noop,
        )
        s.send(ThreadPaneMessage.SubmittedComposer()).resolve(RememberDraft, Component.noop)
        const first = s.pending[0]!.command.args as Sent
        s.resolve(
          SendMessage,
          ThreadPaneMessage.FailedSendMessage({
            clientId: first.clientId,
            reason: "lasso did not answer",
          }),
        )
        // Gone from the history, back in the composer, and the reason is said.
        assert.deepStrictEqual(s.model.pending, [])
        assert.deepStrictEqual(s.model.messages, [])
        assert.strictEqual(s.model.draft, "Hello")
        assert.strictEqual(s.model.error, "Not sent: lasso did not answer")
        assert.deepStrictEqual(s.pending[0]?.command.args, { thread: "t_main", text: "Hello" })
        s.resolve(RememberDraft, Component.noop)
        // The request may have landed after all, so the retry carries the same id.
        s.send(ThreadPaneMessage.PressedSend()).resolve(RememberDraft, Component.noop)
        const again = s.pending[0]!.command.args as Sent
        assert.strictEqual(again.clientId, first.clientId)
        assert.strictEqual(s.model.error, null)
        s.resolve(
          SendMessage,
          ThreadPaneMessage.SucceededSendMessage({
            clientId: again.clientId,
            message: message("m1", 1, { role: "person", text: "Hello", client_id: again.clientId }),
          }),
        )
        // Other words are another send.
        s.send(ThreadPaneMessage.UpdatedDraft({ value: "Again" })).resolve(
          RememberDraft,
          Component.noop,
        )
        s.send(ThreadPaneMessage.PressedSend()).resolve(RememberDraft, Component.noop)
        assert.notStrictEqual((s.pending[0]!.command.args as Sent).clientId, first.clientId)
        s.resolve(
          SendMessage,
          ThreadPaneMessage.FailedSendMessage({
            clientId: (s.pending[0]!.command.args as Sent).clientId,
            reason: "refused",
          }),
        ).resolve(RememberDraft, Component.noop)
      }),
  )

  it.effect("a message on the stream is appended to the open thread only", () =>
    Effect.gen(function* () {
      const s = yield* story([message("m1", 1)])
      s.subscription(
        'chat:"live"',
        ThreadPaneMessage.ArrivedMessage({ message: message("x1", 2, { thread_id: "t_other" }) }),
      )
      assert.deepStrictEqual(ids(s.model.messages), ["m1"])
      s.subscription('chat:"live"', ThreadPaneMessage.ArrivedMessage({ message: message("m2", 3) }))
      assert.deepStrictEqual(ids(s.model.messages), ["m1", "m2"])
      // Another thread's state change is not this one's either.
      s.subscription(
        'chat:"live"',
        ThreadPaneMessage.ChangedMessageState({
          thread: "t_other",
          message: "m1",
          state: "failed",
        }),
      )
      assert.strictEqual(s.model.messages[0]?.state, undefined)
    }),
  )

  it.effect("scrolling up reads the page before, once, and puts it in front", () =>
    Effect.gen(function* () {
      const s = yield* story([message("m3", 3), message("m4", 4)], "m3")
      s.send(ThreadPaneMessage.ReachedTop()).expectExact(LoadEarlier)
      assert.deepStrictEqual(s.pending[0]?.command.args, { thread: "t_main", before: "m3" })
      // Still reading: reaching the top again asks for nothing more.
      s.keepPending(LoadEarlier).send(ThreadPaneMessage.ReachedTop())
      assert.strictEqual(s.pending.length, 1)
      s.resolve(
        LoadEarlier,
        ThreadPaneMessage.SucceededLoadEarlier({
          messages: [message("m1", 1), message("m2", 2), message("m3", 3)],
          older: null,
        }),
      )
      assert.deepStrictEqual(ids(s.model.messages), ["m1", "m2", "m3", "m4"])
      s.send(ThreadPaneMessage.ReachedTop()).expectNone()
      // A stream that opened again reads the newest page and keeps what was above it.
      s.subscription('chat:"live"', ThreadPaneMessage.OpenedStream()).expectExact(LoadMessages)
      s.resolve(LoadMessages, loaded([message("m4", 4), message("m5", 5)], "m4"))
      assert.deepStrictEqual(ids(s.model.messages), ["m1", "m2", "m3", "m4", "m5"])
      assert.strictEqual(s.model.older, null)
    }),
  )

  it.effect(
    "an ask's own thread starts with its live card, in its message's place, offering no way there",
    () =>
      Effect.gen(function* () {
        const live = ask("a1", 5, { thread_id: "t_main", discussion_thread_id: "t_ask" })
        const quoted = live.question.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        const s = yield* HtmlScene.make(ThreadPane, { ...props, thread: "t_ask", asks: [live] })
        s.expectMount(ThreadAttach())
        s.resolve(
          LoadMessages,
          loaded([
            message("m1", 1, { thread_id: "t_ask", text: live.question, ask_id: "a1" }),
            message("m2", 2, { thread_id: "t_ask", role: "person", text: "Why now?" }),
          ]),
        )
          .expect(Locator.attr("data-ask", "a1"))
          .toExist()
          .expect(HtmlLocator.role("button", { name: /Open the thread/ }))
          .toBeAbsent()
          // The card takes the ask's message's place: its question is not also a plain message.
          .expect(HtmlLocator.role("log"))
          .toHaveText(new RegExp(`^(?!.*${quoted}).*Why now\\?`, "s"))
      }),
  )

  it.effect(
    "a settled ask stays in its thread as its closed card, in its message's place, never gone",
    () =>
      Effect.gen(function* () {
        // jessica withdrew her ask with a note: its own thread keeps it where it was.
        const withdrawn = ask("a1", 5, {
          thread_id: "t_main",
          discussion_thread_id: "t_ask",
          state: "withdrawn",
          resolution: "Superseded: you asked for the fuller draft.",
          closed_at: at(40),
        })
        const quoted = withdrawn.question.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        const s = yield* HtmlScene.make(ThreadPane, {
          ...props,
          thread: "t_ask",
          asks: [withdrawn, ask("a2", 3, { state: "expired", closed_at: at(1.5) })],
        })
        s.expectMount(ThreadAttach())
        s.resolve(
          LoadMessages,
          loaded([
            message("m1", 1, { thread_id: "t_ask", text: withdrawn.question, ask_id: "a1" }),
            message("m2", 2, { thread_id: "t_ask", role: "person", text: "Why now?" }),
          ]),
        )
          .expect(Locator.attr("data-ask", "a1"))
          .toExist()
          // One settled on the thread with no message of its own is there too.
          .expect(Locator.attr("data-ask", "a2"))
          .toExist()
          .expect(HtmlLocator.role("log"))
          .toHaveText(new RegExp(`^(?!.*${quoted}).*Why now\\?`, "s"))
      }),
  )

  it.effect(
    "Shift+Enter is a new line and Enter sends; the bot writes Markdown, the person plain text",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadPane, {
          ...props,
          asks: [ask("a1", 5, { thread_id: "t_main" })],
        })
        s.expectMount(ThreadAttach())
        const box = HtmlLocator.role("textbox", { name: "Message stub" })
        s.resolve(
          LoadMessages,
          loaded([
            message("m1", 1, { role: "person", text: "Hi **there**", state: "delivered" }),
            message("m2", 2, { text: "Working on it", done: false, in_reply_to: "m1" }),
            message("m3", 3, { text: "It is **done**.", in_reply_to: "m1" }),
          ]),
        )
          .expect(HtmlLocator.role("log"))
          .toHaveText(/^Hi \*\*there\*\*.*stub.*update.*Working on it.*It is done\./s)
          .expect(Locator.tag("strong"))
          .toHaveText("done")
          // The thread's ask sits in the conversation, after its messages, as its card.
          .expect(Locator.attr("data-ask", "a1"))
          .toExist()
          .type(box, "one")
          .expectExact(RememberDraft)
        assert.deepStrictEqual(s.pending[0]?.command.args, { thread: "t_main", text: "one" })
        s.resolve(RememberDraft, Component.noop)
        // Shift+Enter is a new line; Enter sends (domain/sendKey.ts's default).
        s.keydown(box, "Enter", { shift: true }).expectIgnored()
        assert.isFalse(s.defaultPrevented)
        s.keydown(box, "Enter")
        assert.isTrue(s.defaultPrevented)
        s.resolve(RememberDraft, Component.noop)
          .expect(box)
          .toHaveValue("")
          .expect(HtmlLocator.role("log"))
          .toHaveText(/one.*sending…/s)
        s.resolve(
          SendMessage,
          ThreadPaneMessage.FailedSendMessage({
            clientId: (s.pending[0]!.command.args as Sent).clientId,
            reason: "the bot is gone",
          }),
        )
          .resolve(RememberDraft, Component.noop)
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Not sent: the bot is gone")
          .expect(box)
          .toHaveValue("one")
        // The thread's ask is drawn as its card, and what it settles goes up.
        const answered = ask("a1", 5, { state: "answered", revision: 2 })
        s.childEmit(AskCard, "a1", AskCardEvents.Settled({ ask: answered })).emitted(
          ThreadPaneEvents.SettledAsk({ ask: answered }),
        )
      }),
  )

  it.effect("the top of a longer history is watched for the person scrolling up", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadPane, props)
      s.expectMount(ThreadAttach())
      s.resolve(LoadMessages, loaded([message("m2", 2)], "m2"))
        .expect(HtmlLocator.role("button", { name: "Earlier messages" }))
        .toExist()
        .expectMount(WatchTop())
        .mounted(WatchTop, true)
        .expectExact(LoadEarlier)
        .resolve(
          LoadEarlier,
          ThreadPaneMessage.SucceededLoadEarlier({ messages: [message("m1", 1)], older: null }),
        )
        .expect(HtmlLocator.role("button", { name: "Earlier messages" }))
        .toBeAbsent()
    }),
  )

  it.effect(
    "a bot that is stopped says its messages wait; a delivered word claims no work, the activity slot says it",
    () =>
      Effect.gen(function* () {
        const stopped = yield* HtmlScene.make(ThreadPane, { ...props, running: false })
        stopped.expectMount(ThreadAttach())
        stopped
          .resolve(LoadMessages, loaded([]))
          .expect(HtmlLocator.role("textbox", { name: "Message stub" }))
          .toHaveAttribute("placeholder", "stub is stopped; it reads this when it starts")
          .expect(Locator.text("Write to stub below."))
          .toExist()
        const quiet = yield* HtmlScene.make(ThreadPane, props)
        quiet.expectMount(ThreadAttach())
        quiet
          .resolve(
            LoadMessages,
            loaded([message("m1", 1, { role: "person", text: "Hi", state: "delivered" })]),
          )
          .expect(HtmlLocator.role("status"))
          .toBeAbsent()
        const live = yield* HtmlScene.make(ThreadPane, props, {
          slots: (h) => ({
            activity: h.li.attr("role", "status").children("Working 12s · ran 1 command"),
          }),
        })
        live.expectMount(ThreadAttach())
        live
          .resolve(
            LoadMessages,
            loaded([message("m1", 1, { role: "person", text: "Hi", state: "delivered" })]),
          )
          .expect(HtmlLocator.role("status"))
          .toHaveText("Working 12s · ran 1 command")
      }),
  )
  it.effect(
    "a pasted image uploads as a chip, holds Send until it lands, and goes with the message; a refused send gives it back",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadPane, props)
        s.expectMount(ThreadAttach())
        const files = HtmlLocator.role("list", { name: "Attached files" })
        const sendButton = HtmlLocator.role("button", { name: "Send" })
        const shot = {
          key: "f1",
          name: "pasted-image.png",
          image: true,
          state: "sending" as const,
          id: null,
          error: null,
        }
        s.resolve(LoadMessages, loaded([]))
          .expect(HtmlLocator.role("button", { name: "Attach files" }))
          .toExist()
          .mounted(ThreadAttach, shot)
          .expect(files)
          .toHaveText(/pasted-image\.png\s*Uploading…/)
          .expect(sendButton)
          .toBeDisabled()
          .mounted(ThreadAttach, { ...shot, state: "landed", id: "att_aaaaaaaaaaaaaaaa" })
          .expect(Locator.attr("src", "/api/chat/attachments/att_aaaaaaaaaaaaaaaa"))
          .toExist()
        // A file that failed is said, and holds the send until it is removed:
        // a message never goes without a file it showed.
        s.mounted(ThreadAttach, { ...shot, key: "f2", name: "big.png", state: "sending" })
          .mounted(ThreadAttach, {
            ...shot,
            key: "f2",
            name: "big.png",
            state: "failed",
            error: "too large",
          })
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Not attached: too large. Remove it to send without it.")
          .expect(sendButton)
          .toBeDisabled()
          .click(HtmlLocator.role("button", { name: "Remove big.png" }))
          .expect(sendButton)
          .toBeDisabled(false)
        // An image alone is a message.
        s.click(sendButton).expectExact(SendMessage, RememberDraft)
        const sent = s.pending.find((run) => run.command.name === SendMessage.name)!.command
          .args as Sent & { attachments?: ReadonlyArray<string> }
        assert.strictEqual(sent.text, "")
        assert.deepStrictEqual(sent.attachments, ["att_aaaaaaaaaaaaaaaa"])
        s.expect(files).toBeAbsent().resolve(RememberDraft, Component.noop)
        s.resolve(
          SendMessage,
          ThreadPaneMessage.FailedSendMessage({ clientId: sent.clientId, reason: "refused" }),
        )
          .resolve(RememberDraft, Component.noop)
          .expect(files)
          .toHaveText(/pasted-image\.png/)
        // Sent again as it was, it is the same send.
        s.click(sendButton).expectExact(SendMessage, RememberDraft)
        const again = s.pending.find((run) => run.command.name === SendMessage.name)!.command
          .args as Sent
        assert.strictEqual(again.clientId, sent.clientId)
        s.resolve(
          SendMessage,
          ThreadPaneMessage.SucceededSendMessage({
            clientId: again.clientId,
            message: message("m1", 1, { role: "person", text: "", client_id: again.clientId }),
          }),
        ).resolve(RememberDraft, Component.noop)
      }),
  )

  it.effect("a message's images show in the thread; other files are links", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadPane, props)
      s.expectMount(ThreadAttach())
      s.resolve(
        LoadMessages,
        loaded([
          message("m1", 1, {
            role: "person",
            text: "look",
            attachments: [
              { id: "att_aaaaaaaaaaaaaaaa", name: "shot.png", size: 10, kind: "image" },
              { id: "att_bbbbbbbbbbbbbbbb", name: "notes.txt", size: 5, kind: "file" },
            ],
          }),
        ]),
      )
        .expect(HtmlLocator.role("img", { name: "shot.png" }))
        .toHaveAttribute("src", "/api/chat/attachments/att_aaaaaaaaaaaaaaaa")
        .expect(HtmlLocator.role("link", { name: "notes.txt" }))
        .toHaveAttribute("download", "notes.txt")
    }),
  )
})
