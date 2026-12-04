import { Router } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { ask, at, thread } from "../domain/chat.fixtures.ts"
import type { Thread } from "../domain/chat.ts"
import { ThreadPane, ThreadPaneEvents } from "./ThreadPane.ts"
import {
  ArchiveThread,
  ListThreads,
  NameThread,
  RenameThread,
  ThreadsFace,
  ThreadsFaceEvents,
  ThreadsFaceMessage,
} from "./ThreadsFace.ts"

const props = {
  bot: "stub",
  thread: null,
  asks: [],
  threadsOpen: false,
  width: 380,
  dragging: false,
  folder: "/home/you/bots/eba",
  machine: null,
  file: null,
  running: true,
}

const threads: ReadonlyArray<Thread> = [
  thread("t_main", { kind: "main", title: "Main" }),
  thread("t_bills", { title: "Cloudflare invoice", created_at: at(60) }),
  thread("t_other", { bot: "fitty", title: "Not stub's" }),
]

const listed = ThreadsFaceMessage.SucceededListThreads({ threads })
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const sidebar = HtmlLocator.role("complementary", { name: "stub's files" })

describe("ThreadsFace", () => {
  it.effect("opens on the bot's session with no asks drawn; the sidebar holds only its Files", () =>
    Effect.gen(function* () {
      const asking = ask("a1", 5, { thread_id: "t_main", question: "Pay the $42.18 invoice?" })
      const s = yield* HtmlScene.make(
        ThreadsFace,
        { ...props, threadsOpen: true, asks: [asking] },
        {
          slots: (h) => ({ session: h.p.children("The session transcript") }),
        },
      )
      s.resolve(ListThreads, listed)
        .expect(HtmlLocator.role("region", { name: "stub's session" }))
        .toHaveText(/The session transcript/)
        // Its threads are the rail's: the sidebar is Files alone.
        .expect(sidebar)
        .toExist()
        .expect(HtmlLocator.role("tab", { name: "Files" }))
        .toHaveAttribute("aria-selected", "true")
        .expect(HtmlLocator.role("tab", { name: "Threads" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("link", { name: /Cloudflare invoice/ }))
        .toBeAbsent()
        // Its asks are the Inbox's, as an agent's are: neither the session nor the sidebar draws them.
        .expect(Locator.text("Pay the $42.18 invoice?"))
        .toBeAbsent()
    }),
  )

  it.effect("a thread picked shows that thread, and its pane takes its asks", () =>
    Effect.gen(function* () {
      const asking = ask("a2", 5, { thread_id: "t_bills", question: "Approve it?" })
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_bills", asks: [asking] })
      s.resolve(ListThreads, listed)
        .expect(HtmlLocator.role("region", { name: "Cloudflare invoice" }))
        .toExist()
      s.childEmit(ThreadPane, "t_bills", ThreadPaneEvents.SettledAsk({ ask: asking })).emitted(
        ThreadsFaceEvents.SettledAsk({ ask: asking }),
      )
    }),
  )

  it.effect(
    "in the Terminal view the Files dock beside the terminal; a thread route is the chat",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ThreadsFace,
          { ...props, view: "terminal" as const, threadsOpen: true },
          {
            slots: (h) => ({
              session: h.p.children("The session transcript"),
              terminal: h.div.attr("role", "region").attr("aria-label", "terminal").children("$ _"),
            }),
          },
        )
        // The terminal fills the work and the sidebar sits beside it: no session, no thread.
        s.resolve(ListThreads, listed)
          .expect(HtmlLocator.role("region", { name: "terminal" }))
          .toExist()
          .expect(HtmlLocator.role("region", { name: "stub's session" }))
          .toBeAbsent()
          .expect(sidebar)
          .toExist()
          .click(button("Close the sidebar"))
          .emitted(ThreadsFaceEvents.ToggledThreads())
        // Closed as the shell keeps it: hidden (still mounted), the terminal has the width.
        s.props({ ...props, view: "terminal", threadsOpen: false })
          .expect(sidebar)
          .toHaveAttribute("class", /\bhidden\b/)
        // A thread's route: the same face shows the thread, the list not read again.
        s.props({ ...props, view: "chat", thread: "t_bills", threadsOpen: true })
          .expect(HtmlLocator.role("region", { name: "Cloudflare invoice" }))
          .toExist()
          .expect(HtmlLocator.role("region", { name: "terminal" }))
          .toBeAbsent()
          .expect(sidebar)
          .toExist()
      }),
  )

  it.effect("the sidebar's edge nudged goes to the shell to keep", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, threadsOpen: true })
      s.resolve(ListThreads, listed)
      s.fire(HtmlLocator.role("separator", { name: "Resize the sidebar" }), "keydown", {
        key: "ArrowLeft",
      }).emitted(ThreadsFaceEvents.SidebarOp({ op: "nudge", tab: null, value: 24 }))
    }),
  )

  it.effect("a thread other than the main one can be renamed and archived", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_bills" })
      s.resolve(ListThreads, listed)
        .click(button("Archive Cloudflare invoice"))
        .click(button("Archive"))
        .expectExact(ArchiveThread)
      s.resolve(
        ArchiveThread,
        ThreadsFaceMessage.SucceededArchiveThread({
          thread: { ...threads[1]!, archived: true },
        }),
      ).expectExact(Router.Push)
      s.resolve(Router.Push, "navigated")
      const main = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_main" })
      main
        .resolve(ListThreads, listed)
        .expect(button(/Rename/))
        .toBeAbsent()
    }),
  )

  it.effect(
    "a thread's Rename edits its title over it, where an AI button has the model name it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_bills" })
        const title = HtmlLocator.role("heading", { name: /Cloudflare/ })
        s.resolve(ListThreads, listed).click(button("Rename Cloudflare invoice"))
        const field = HtmlLocator.role("textbox", { name: "New title for Cloudflare invoice" })
        s.type(field, "Invoices").fire(HtmlLocator.role("form"), "submit").expectExact(RenameThread)
        assert.deepStrictEqual(s.pending[0]?.command.args, { id: "t_bills", title: "Invoices" })
        s.resolve(
          RenameThread,
          ThreadsFaceMessage.SucceededRenameThread({
            thread: { ...threads[1]!, title: "Invoices" },
          }),
        )
          .expect(field)
          .toBeAbsent()
          .expect(HtmlLocator.role("heading", { name: "Invoices" }))
          .toExist()
        s.click(button("Rename Invoices"))
          .click(HtmlLocator.role("button", { name: "Name Invoices with AI" }))
          .expectExact(NameThread)
        s.resolve(
          NameThread,
          ThreadsFaceMessage.SucceededNameThread({
            thread: { ...threads[1]!, title: "Cloudflare billing" },
          }),
        )
          .expect(title)
          .toHaveText("Cloudflare billing")
      }),
  )

  it.effect("a thread the URL names that is not here says so", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_gone" })
      s.resolve(ListThreads, listed)
        .expect(Locator.text("That thread is not here", { exact: false }))
        .toExist()
    }),
  )
})
