import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  BrowsersSection,
  BrowsersSectionMessage,
  DeleteBrowser,
  ListBrowsers,
  RunBrowser,
  SaveBrowser,
} from "./BrowsersSection.ts"
import { SettingsSectionEvents } from "./events.ts"

const browser = (id: string, fields: Record<string, unknown> = {}) => ({
  id,
  name: id,
  kind: "remote" as const,
  cdpUrl: "http://laptop:9222",
  proxy: null,
  proxyBypass: null,
  headless: true,
  extraArgs: [],
  idleStopMinutes: 0,
  grants: [],
  defaultForAgents: false,
  running: false,
  pid: null,
  error: null,
  ...fields,
})

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })

describe("Settings › Browsers", () => {
  it.effect("waits with skeleton rows, never an early empty state, then lists or says none", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrowsersSection, { bots: [] })
      s.expect(HtmlLocator.role("status", { name: "Loading the browsers…" }))
        .toHaveAttribute("aria-busy", "true")
        .expect(Locator.text("No browsers yet."))
        .toBeAbsent()
      s.resolve(ListBrowsers, BrowsersSectionMessage.SucceededList({ browsers: [] }))
      s.expect(HtmlLocator.role("status", { name: "Loading the browsers…" }))
        .toBeAbsent()
        .expect(Locator.text("No browsers yet."))
        .toExist()
    }),
  )

  it.effect("a failed first read says why, and Retry reads again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrowsersSection, { bots: [] })
      s.resolve(ListBrowsers, BrowsersSectionMessage.FailedList({ reason: "lasso did not answer" }))
      s.expect(HtmlLocator.role("alert"))
        .toHaveText(/lasso did not answer/)
        .expect(Locator.text("No browsers yet."))
        .toBeAbsent()
      s.click(button("Retry")).expectExact(ListBrowsers)
      s.resolve(
        ListBrowsers,
        BrowsersSectionMessage.SucceededList({ browsers: [browser("laptop")] }),
      )
      s.expect(HtmlLocator.role("table", { name: "Browsers" })).toHaveText(/laptop/)
    }),
  )

  it.effect("lists each browser, its state, who has it, and its last error", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrowsersSection, { bots: ["eba"] })
      s.resolve(
        ListBrowsers,
        BrowsersSectionMessage.SucceededList({
          browsers: [
            browser("laptop", {
              kind: "launch",
              running: true,
              grants: ["eba", "agents"],
              defaultForAgents: true,
            }),
            browser("kitesurf", { error: "connection refused" }),
            browser("remote-up", { reachable: true }),
          ],
        }),
      )
        .expect(HtmlLocator.role("table", { name: "Browsers" }))
        .toHaveText(
          /laptop.*Running.*eba, new agents · default for agents.*kitesurf.*Not answering.*remote-up.*Reachable/s,
        )
        // A remote browser is not lasso's to start or stop.
        .expect(button("Start kitesurf"))
        .toBeAbsent()
      s.click(button("Stop laptop")).expectExact(RunBrowser)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        id: "laptop",
        name: "laptop",
        run: "stop",
      })
      s.resolve(
        RunBrowser,
        BrowsersSectionMessage.SucceededRun({ text: "Stopped laptop" }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Stopped laptop" }))
      s.resolve(ListBrowsers, BrowsersSectionMessage.SucceededList({ browsers: [] }))
    }),
  )

  it.effect("adds a remote browser, given to a bot and new agents", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrowsersSection, { bots: ["eba"] })
      s.resolve(ListBrowsers, BrowsersSectionMessage.SucceededList({ browsers: [] }))
      s.click(button("Add a browser"))
      s.click(HtmlLocator.role("radio", { name: "Remote" }))
      s.type(field("Name"), "laptop")
      s.type(field("DevTools URL"), "http://laptop:9222")
      s.click(HtmlLocator.role("checkbox", { name: "eba" }))
      s.click(HtmlLocator.role("checkbox", { name: "New agents" }))
      s.click(button("Add browser")).expectExact(SaveBrowser)
      const args = s.pending[0]?.command.args as {
        id: null
        draft: { kind: string; grants: Array<string>; cdpUrl: string }
      }
      assert.strictEqual(args.id, null)
      assert.strictEqual(args.draft.kind, "remote")
      assert.strictEqual(args.draft.cdpUrl, "http://laptop:9222")
      assert.deepStrictEqual(args.draft.grants, ["eba", "agents"])
      s.resolve(SaveBrowser, BrowsersSectionMessage.SucceededSave({ name: "laptop" })).emitted(
        SettingsSectionEvents.Noticed({ text: "Saved laptop" }),
      )
      s.resolve(
        ListBrowsers,
        BrowsersSectionMessage.SucceededList({ browsers: [browser("laptop")] }),
      )
      s.expect(Locator.text("laptop")).toExist()
    }),
  )

  it.effect("removes a browser only after a second press", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrowsersSection, { bots: [] })
      s.resolve(
        ListBrowsers,
        BrowsersSectionMessage.SucceededList({ browsers: [browser("laptop")] }),
      )
      s.click(button("Remove laptop")).expectNone()
      s.click(button("Remove")).expectExact(DeleteBrowser)
      s.resolve(DeleteBrowser, BrowsersSectionMessage.SucceededDelete({ name: "laptop" })).emitted(
        SettingsSectionEvents.Noticed({ text: "Removed laptop" }),
      )
      s.resolve(ListBrowsers, BrowsersSectionMessage.SucceededList({ browsers: [] }))
      s.expect(Locator.text("No browsers yet.")).toExist()
    }),
  )
})
