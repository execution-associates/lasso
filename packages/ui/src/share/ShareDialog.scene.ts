import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { ShareDialog, ShareMessage, loadShares } from "./ShareDialog.ts"
const props = { page: "agent", id: "abc", address: false, title: "Board" }
const empty = { accounts: [], hosts: [], shares: [], local: true }
const host = {
  account: "a",
  host: "share.example.test",
  zone: "example.test",
  sender: "mail.example.test",
  slug: null,
}
const ready = { ...empty, accounts: [{ id: "a", label: "Example", access: true }], hosts: [host] }
const button = (name: string) => HtmlLocator.role("button", { name })
describe("Share Page", () => {
  it.effect("points to Cloudflare when no account is ready", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, props)
      s.click(button("Share")).resolve(loadShares, ShareMessage.Loaded({ data: empty }))
      s.expect(Locator.text("Settings › Cloudflare")).toExist()
    }),
  )
  it.effect("explains why invitations are disabled without a sender", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, props)
      s.click(button("Share")).resolve(
        loadShares,
        ShareMessage.Loaded({ data: { ...ready, hosts: [{ ...host, sender: null }] } }),
      )
      s.click(button("People"))
      s.expect(button("Invite")).toBeDisabled()
      s.expect(
        Locator.text(
          "This host can’t send invitations. Enable Email Sending and verify DNS in Cloudflare.",
        ),
      ).toExist()
    }),
  )
  it.effect("public sharing starts with both stranger permissions off", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, props)
      s.click(button("Share")).resolve(loadShares, ShareMessage.Loaded({ data: ready }))
      s.click(button("Public"))
      s.expect(Locator.text("Allow anonymous edits")).toExist()
      s.expect(HtmlLocator.role("switch", { name: /Allow anonymous edits/ })).toBeChecked(false)
      s.expect(HtmlLocator.role("switch", { name: /Send anonymous events/ })).toBeChecked(false)
      s.click(HtmlLocator.role("switch", { name: /Allow anonymous edits/ }))
      s.expect(HtmlLocator.role("switch", { name: /Allow anonymous edits/ })).toBeChecked()
    }),
  )
  it.effect("reports publish failures and distinguishes opened invitations", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, props)
      s.click(button("Share")).resolve(
        loadShares,
        ShareMessage.Loaded({
          data: {
            ...ready,
            shares: [
              {
                account: "a",
                host: host.host,
                id: "abc",
                url: "https://share.example.test/a/",
                visibility: "people",
                people: { "a@example.test": "edit" },
                viewers: ["a@example.test"],
                opened: ["a@example.test"],
                held: 1,
                status: "failed",
                error: "A Page file is missing.",
                anonymousWrite: false,
                pushAnonymous: false,
              },
            ],
          },
        }),
      )
      s.expect(Locator.text("A Page file is missing.")).toExist()
      s.expect(Locator.text("edit · Opened")).toExist()
      s.expect(button("Sign everyone out")).toExist()
      s.click(button("Remove")).expectExact(loadShares)
      s.expect(button("Remove")).toHaveAttribute("aria-busy", "true")
      s.expect(button("Save changes")).toBeDisabled()
      assert.deepEqual(
        (s.pending[0]!.command.args as { config: { people: object } }).config.people,
        {},
      )
      s.resolve(loadShares, ShareMessage.Loaded({ data: ready }))
    }),
  )
})
