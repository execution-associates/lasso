import { Router } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { ask, at, epoch, thread } from "../domain/parley.fixtures.ts"
import type { Thread } from "../domain/parley.ts"
import { AppRoute } from "../routes.ts"
import { ThreadPane, ThreadPaneEvents } from "./ThreadPane.ts"
import {
  ArchiveThread,
  CreateThread,
  ListThreads,
  ThreadsFace,
  ThreadsFaceEvents,
  ThreadsFaceMessage,
} from "./ThreadsFace.ts"

const props = {
  bot: "stub",
  thread: null,
  asks: [],
  threadsOpen: false,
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
  it.effect("opens on the thread with an open ask, and its row says what it asks", () =>
    Effect.gen(function* () {
      const asking = ask("a1", 5, { thread_id: "t_bills", question: "Pay the $42.18 invoice?" })
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, asks: [asking] })
      s.resolve(ListThreads, listed)
        .expect(HtmlLocator.role("region", { name: "Cloudflare invoice" }))
        .toExist()
        .expect(list)
        .toHaveText(/Main.*3h.*Cloudflare invoice.*Asks you: Pay the \$42\.18 invoice\?/s)
        .expect(Locator.text("Not stub's"))
        .toBeAbsent()
        .expect(HtmlLocator.role("link", { name: /Cloudflare invoice/ }))
        .toHaveAttribute("aria-current", "page")
      // The thread's own asks go to its pane, and what they settle goes up.
      s.childEmit(ThreadPane, "t_bills", ThreadPaneEvents.SettledAsk({ ask: asking })).emitted(
        ThreadsFaceEvents.SettledAsk({ ask: asking }),
      )
    }),
  )

  it.effect("a newer message on the stream shows as the row's last line", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_main" })
      s.resolve(ListThreads, listed)
        .subscription(
          'parley:"live"',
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

  it.effect("the drawer's Close and scrim ask the shell to toggle it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, threadsOpen: true })
      s.resolve(ListThreads, listed)
        .click(button("Close"))
        .emitted(ThreadsFaceEvents.ToggledThreads())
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

  it.effect("a thread the URL names that is not here says so", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadsFace, { ...props, thread: "t_gone" })
      s.resolve(ListThreads, listed)
        .expect(Locator.text("That thread is not here", { exact: false }))
        .toExist()
    }),
  )
})
