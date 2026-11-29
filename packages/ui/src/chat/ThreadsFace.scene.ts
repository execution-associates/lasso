import { Router } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Menu, MenuEvents } from "@effect/ui-kit"
import { Effect } from "effect"
import { ask, at, epoch, thread } from "../domain/chat.fixtures.ts"
import type { Thread } from "../domain/chat.ts"
import { AppRoute } from "../routes.ts"
import { InboxCarousel } from "../shell/Inbox.ts"
import { AskCard, AskCardEvents } from "./AskCard.ts"
import { ThreadPane, ThreadPaneEvents } from "./ThreadPane.ts"
import {
  ArchiveThread,
  CreateThread,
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
  tab: "threads" as const,
  folder: "/home/you/bots/eba",
  machine: null,
  running: true,
  now: epoch + 3 * 3600_000,
}

const threads: ReadonlyArray<Thread> = [
  thread("t_main", { kind: "main", title: "Main" }),
  thread("t_bills", { title: "Cloudflare invoice", created_at: at(60) }),
  thread("t_other", { bot: "fitty", title: "Not stub's" }),
]

const listed = ThreadsFaceMessage.SucceededListThreads({ threads })
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const list = HtmlLocator.role("complementary", { name: "stub's threads" })

describe("ThreadsFace", () => {
  it.effect(
    "opens on the bot's session, its asks pinned above it; the list holds only threads",
    () =>
      Effect.gen(function* () {
        const asking = ask("a1", 5, { thread_id: "t_main", question: "Pay the $42.18 invoice?" })
        const s = yield* HtmlScene.make(
          ThreadsFace,
          { ...props, asks: [asking] },
          {
            slots: (h) => ({ session: h.p.children("The session transcript") }),
          },
        )
        s.resolve(ListThreads, listed)
          .expectMount(InboxCarousel({ index: 0 }))
          .expect(HtmlLocator.role("region", { name: "stub's session" }))
          .toHaveText(/The session transcript/)
          .expect(list)
          .toHaveText(/Cloudflare invoice/)
          // A session is not a thread: the list holds only threads.
          .expect(HtmlLocator.role("link", { name: /Main|Session/ }))
          .toBeAbsent()
          // The bot's open asks sit at the threads' foot, one at a time.
          .expect(HtmlLocator.role("region", { name: "stub's asks" }))
          .toHaveText(/Asks.*1 of 1/s)
        // An ask settled from the session goes up as one settled in a thread does.
        s.childEmit(AskCard, "a1", AskCardEvents.Settled({ ask: asking })).emitted(
          ThreadsFaceEvents.SettledAsk({ ask: asking }),
        )
      }),
  )

  it.effect("a thread picked shows that thread, and its pane takes its asks", () =>
    Effect.gen(function* () {
      const asking = ask("a2", 5, { thread_id: "t_bills", question: "Approve it?" })
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_bills", asks: [asking] })
      s.resolve(ListThreads, listed)
        .expectMount(InboxCarousel({ index: 0 }))
        .expect(HtmlLocator.role("region", { name: "Cloudflare invoice" }))
        .toExist()
        .expect(HtmlLocator.role("link", { name: /Cloudflare invoice/ }))
        .toHaveAttribute("aria-current", "page")
      s.childEmit(ThreadPane, "t_bills", ThreadPaneEvents.SettledAsk({ ask: asking })).emitted(
        ThreadsFaceEvents.SettledAsk({ ask: asking }),
      )
    }),
  )

  it.effect(
    "in the Terminal view the sidebar docks beside the terminal, and a thread picked is its chat",
    () =>
      Effect.gen(function* () {
        const sidebar = HtmlLocator.role("complementary", { name: "stub's threads" })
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
          .expect(HtmlLocator.role("tab", { name: "Threads" }))
          .toHaveAttribute("aria-selected", "true")
          // A thread is a link to its route, which is the Chat view at that thread.
          .expect(HtmlLocator.role("link", { name: /Cloudflare invoice/ }))
          .toHaveAttribute("href", "/bot/stub/threads/t_bills")
          .expect(HtmlLocator.role("link", { name: /Cloudflare invoice/ }))
          .toHaveAttribute("aria-current", false)
          .click(button("Close the sidebar"))
          .emitted(ThreadsFaceEvents.ToggledThreads())
        // Closed as the shell keeps it: hidden (still mounted), the terminal has the width.
        s.props({ ...props, view: "terminal", threadsOpen: false })
          .expect(sidebar)
          .toHaveAttribute("class", /\bhidden\b/)
        // That route: the same face shows the thread, the sidebar open beside it, the list not read again.
        s.props({ ...props, view: "chat", thread: "t_bills", threadsOpen: true })
          .expect(HtmlLocator.role("region", { name: "Cloudflare invoice" }))
          .toExist()
          .expect(HtmlLocator.role("region", { name: "terminal" }))
          .toBeAbsent()
          .expect(sidebar)
          .toExist()
          .expect(HtmlLocator.role("link", { name: /Cloudflare invoice/ }))
          .toHaveAttribute("aria-current", "page")
        assert.deepStrictEqual(s.pending, [])
      }),
  )

  it.effect("a newer message on the stream shows as the row's last line", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_bills" })
      s.resolve(ListThreads, listed)
        .subscription(
          'chat:"live"',
          ThreadsFaceMessage.ArrivedMessage({
            thread: "t_bills",
            at: epoch + 3 * 3600_000,
            text: "It is **paid**.",
          }),
        )
        .expect(list)
        .toHaveText(/Cloudflare invoice.*now.*It is paid\./s)
    }),
  )

  it.effect("New thread opens one at once and goes to it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, props)
      s.resolve(ListThreads, listed).click(button("New thread")).expectExact(CreateThread)
      assert.deepStrictEqual(s.pending[0]?.command.args, { bot: "stub" })
      s.resolve(
        CreateThread,
        ThreadsFaceMessage.SucceededCreateThread({
          thread: thread("t_new", { title: "New thread" }),
        }),
      ).expectExact(Router.Push)
      assert.strictEqual(
        AppRoute.print((s.pending[0]!.command.args as { route: AppRoute }).route),
        "/bot/stub/threads/t_new",
      )
      s.resolve(Router.Push, "navigated")
    }),
  )

  it.effect("the panel's Close asks the shell to toggle it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, threadsOpen: true })
      s.resolve(ListThreads, listed)
        .click(button("Close the sidebar"))
        .emitted(ThreadsFaceEvents.ToggledThreads())
    }),
  )

  it.effect(
    "the sidebar's tabs are Threads and Files; a tab picked or the edge nudged goes to the shell to keep",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadsFace, { ...props, threadsOpen: true })
        s.resolve(ListThreads, listed)
        s.expect(HtmlLocator.role("tab", { name: "Threads" })).toHaveAttribute(
          "aria-selected",
          "true",
        )
        s.click(HtmlLocator.role("tab", { name: "Files" })).emitted(
          ThreadsFaceEvents.SidebarOp({ op: "tab", tab: "files", value: 0 }),
        )
        s.fire(HtmlLocator.role("separator", { name: "Resize the sidebar" }), "keydown", {
          key: "ArrowLeft",
        }).emitted(ThreadsFaceEvents.SidebarOp({ op: "nudge", tab: null, value: 24 }))
        // On the Files tab the threads list gives way to the bot's folder.
        s.props({ ...props, threadsOpen: true, tab: "files" })
        s.expect(button("New thread")).toBeAbsent()
        s.expect(HtmlLocator.role("tab", { name: "Files" })).toHaveAttribute(
          "aria-selected",
          "true",
        )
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

  it.effect("a thread's right click renames it in its row, or has the naming model name it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, threadsOpen: true })
      const row = HtmlLocator.role("link", { name: /Cloudflare invoice/ })
      s.resolve(ListThreads, listed).fire(row, "contextmenu", { clientX: 40, clientY: 80 })
      // Rename…: the row becomes its title's field; Enter saves.
      s.childEmit(Menu, "thread-menu-1", MenuEvents.Picked({ value: "rename" }))
      const field = HtmlLocator.role("textbox", { name: "New title for Cloudflare invoice" })
      s.type(field, "Invoices").fire(HtmlLocator.role("form"), "submit").expectExact(RenameThread)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "t_bills", title: "Invoices" })
      s.resolve(
        RenameThread,
        ThreadsFaceMessage.SucceededRenameThread({ thread: { ...threads[1]!, title: "Invoices" } }),
      )
        .expect(field)
        .toBeAbsent()
        .expect(list)
        .toHaveText(/Invoices/)
      // Name with AI: the row says so while the model is asked, then takes its title.
      s.fire(HtmlLocator.role("link", { name: /Invoices/ }), "contextmenu", {
        clientX: 40,
        clientY: 80,
      })
      s.childEmit(Menu, "thread-menu-1", MenuEvents.Picked({ value: "name" })).expectExact(
        NameThread,
      )
      s.expect(list).toHaveText(/Naming…/)
      s.resolve(
        NameThread,
        ThreadsFaceMessage.SucceededNameThread({
          thread: { ...threads[1]!, title: "Cloudflare billing" },
        }),
      )
        .expect(list)
        .toHaveText(/Cloudflare billing/)
        .expect(Locator.text("Naming…"))
        .toBeAbsent()
    }),
  )

  it.effect("a thread's title double-clicked is renamed in place; Escape puts it back", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, threadsOpen: true })
      s.resolve(ListThreads, listed).fire(Locator.text("Cloudflare invoice"), "dblclick")
      const field = HtmlLocator.role("textbox", { name: "New title for Cloudflare invoice" })
      s.expect(field).toHaveValue("Cloudflare invoice")
      s.fire(field, "keydown", { key: "Escape" }).expect(field).toBeAbsent()
      assert.strictEqual(s.pending.length, 0)
    }),
  )

  it.effect("an ask card's question opens the ask in the Inbox's carousel, not its thread", () =>
    Effect.gen(function* () {
      const asking = ask("a1", 5, { thread_id: "t_main", question: "Pay the $42.18 invoice?" })
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, threadsOpen: true, asks: [asking] })
      s.resolve(ListThreads, listed).expectMount(InboxCarousel({ index: 0 }))
      s.childEmit(AskCard, "carousel-a1", AskCardEvents.OpenedAsk()).emitted(
        ThreadsFaceEvents.OpenedAsk({ id: "a1" }),
      )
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

  it.effect("the sidebar's asks are this bot's alone; another bot's wait in the Inbox", () =>
    Effect.gen(function* () {
      const mine = ask("a1", 5, { bot: "stub", question: "Pay the $42.18 invoice?" })
      const theirs = ask("a2", 5, { bot: "eba", question: "Redeploy the staging api stack?" })
      const s = yield* HtmlScene.make(ThreadsFace, {
        ...props,
        threadsOpen: true,
        asks: [mine, theirs],
      })
      s.resolve(ListThreads, listed)
      s.expect(HtmlLocator.role("region", { name: "stub's asks" })).toHaveText(/1 of 1/)
      s.expect(Locator.text("Redeploy the staging api stack?")).toBeAbsent()
      s.expectMount(InboxCarousel({ index: 0 }))
    }),
  )
})
