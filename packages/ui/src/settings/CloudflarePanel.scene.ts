import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { CloudflareMessage, CloudflarePanel, Run } from "./CloudflarePanel.ts"

describe("Settings › Connections › Cloudflare", () => {
  it.effect("keeps local management and other shares available without a title", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CloudflarePanel, {})
      s.resolve(Run, CloudflareMessage.Failed({ error: "Try again." }))
      s.expect(Locator.text("Open throne locally to manage accounts.")).toBeAbsent()
      s.expect(Locator.text("No shared Pages or Docs.")).toBeAbsent()
      const row = {
        page: "owner",
        id: "a",
        slug: "one",
        host: "example.test",
        url: "https://example.test/",
        visibility: "private",
        people: 0,
        status: "live",
        error: null,
        published: null,
      }
      s.click(HtmlLocator.role("button", { name: "Refresh" })).resolve(
        Run,
        CloudflareMessage.Loaded({
          local: true,
          hosts: [],
          accounts: [],
          all: [
            { ...row, path: "/work/Board/" },
            { ...row, id: "b", slug: "two", title: "Other" },
            { ...row, page: "@docs", id: "c", doc: "c", slug: "three", title: "Trip plan" },
          ],
        }),
      )
      s.expect(Locator.text("Board · owner")).toExist()
      s.expect(Locator.text("Other · owner")).toExist()
      s.expect(Locator.text("Trip plan · Doc")).toExist()
      s.click(HtmlLocator.role("button", { name: "Unshare Trip plan (Doc)" }))
      s.expectExact(
        Run.make({ action: "unshare", id: "c", doc: "c", host: "three", label: "", token: "" }),
      ).resolve(Run, CloudflareMessage.Failed({ error: "Try again." }))
      s.expect(HtmlLocator.role("button", { name: "Find accounts" })).toBeDisabled()
    }),
  )
  it.effect("spins only the account being checked and leaves unavailable setup idle", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CloudflarePanel, {})
      const button = (name: string) => HtmlLocator.role("button", { name })
      s.resolve(
        Run,
        CloudflareMessage.Loaded({
          accounts: [{ id: "a", label: "Example", access: false }],
          hosts: [],
          local: true,
          all: [],
        }),
      )
      s.expect(button("Find accounts")).toHaveAttribute("aria-busy", false)
      s.click(button("Check permissions for Example (a)"))
      s.expect(button("Check permissions for Example (a)")).toHaveAttribute("aria-busy", "true")
      s.expect(button("Refresh")).toHaveAttribute("aria-busy", false)
      s.expect(button("Remove Example (a)")).toBeDisabled()
      s.resolve(
        Run,
        CloudflareMessage.Checked({
          id: "a",
          report: {
            warnings: [],
            missing: [],
            zones: [{ name: "example.test", missing: ["Grant DNS Edit."] }],
          },
        }),
      )
      s.click(button("Refresh")).resolve(
        Run,
        CloudflareMessage.Loaded({
          accounts: [{ id: "a", label: "Example", access: false }],
          hosts: [],
          local: true,
          all: [],
        }),
      )
      s.expect(button("Set up Worker")).toBeDisabled()
      s.expect(button("Set up Worker")).toHaveAttribute("aria-busy", false)
    }),
  )
  it.effect("keeps manual redirect cleanup guidance after refreshing the account list", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CloudflarePanel, {})
      const data = { all: [], hosts: [], local: true, accounts: [] }
      const warning = "Could not remove Cloudflare Single Redirect abc for example.test/share/"
      s.resolve(
        Run,
        CloudflareMessage.Loaded({
          ...data,
          accounts: [{ id: "a", label: "Example", access: false }],
        }),
      )
      s.click(HtmlLocator.role("button", { name: "Remove Example (a)" })).resolve(
        Run,
        CloudflareMessage.Removed({ warnings: [warning] }),
      )
      s.resolve(Run, CloudflareMessage.Loaded(data))
      s.expect(Locator.text(warning)).toExist()
      s.expect(Locator.text("Example")).toBeAbsent()
    }),
  )
  it.effect("shows closed Pages through Access and warns before abandoning an edge delete", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CloudflarePanel, {})
      const data = {
        accounts: [],
        local: false,
        hosts: [],
        all: [
          {
            page: "owner",
            id: "abc",
            slug: "item",
            host: "share.example.test",
            title: "Closed board",
            url: "https://share.example.test/item/",
            visibility: "people",
            people: 2,
            status: "failed",
            published: null,
            error: "Unexpected provider response",
          },
        ],
      }
      s.resolve(Run, CloudflareMessage.Loaded(data))
      s.expect(Locator.text("Unexpected provider response")).toBeAbsent()
      s.expect(Locator.text("Sharing failed. Refresh and try again.")).toExist()
      s.expect(HtmlLocator.role("button", { name: "Find accounts" })).toBeAbsent()
      s.click(HtmlLocator.role("button", { name: "Unshare Closed board (owner)" })).resolve(
        Run,
        CloudflareMessage.Loaded({ ...data, all: [{ ...data.all[0]!, status: "deleting" }] }),
      )
      s.expect(
        Locator.text(
          "Forgetting stops retries. The Page, files and guest access may remain at Cloudflare.",
        ),
      ).toExist()
      s.expect(HtmlLocator.role("button", { name: "Unshare Closed board (owner)" })).toBeDisabled()
      s.expect(Locator.text("Stop retries…")).toExist()
      s.click(HtmlLocator.role("button", { name: "Forget it here" })).resolve(
        Run,
        CloudflareMessage.Loaded({ ...data, all: [] }),
      )
      s.expect(Locator.text("No shared Pages or Docs.")).toExist()
    }),
  )
})
