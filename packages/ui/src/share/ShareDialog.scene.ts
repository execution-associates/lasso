import { Dialog } from "@effect/ui-kit"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Copy, ShareDialog, ShareMessage, shareRefresh, loadShares } from "./ShareDialog.ts"
const props = { page: "agent", id: "abc", address: false, title: "Board" }
const empty = { accounts: [], hosts: [], shares: [], local: true }
const host = {
  account: "a",
  host: "share.example.test",
  zone: "example.test",
  sender: "mail.example.test",
  slug: null,
}
const ready = {
  ...empty,
  folder: true,
  accounts: [{ id: "a", label: "Example", access: true }],
  hosts: [host],
}
const button = (name: string) => HtmlLocator.role("button", { name })
describe("Share Page", () => {
  it.effect("matches each tab strip's control height", () =>
    Effect.gen(function* () {
      for (const phone of [false, true]) {
        const s = yield* HtmlScene.make(ShareDialog, { ...props, mode: "trigger", phone })
        s.resolve(loadShares, ShareMessage.Loaded({ data: empty }))
        s.expect(button("Share")).toHaveAttribute(
          "class",
          phone ? /min-h-switch text-13/ : /h-6 text-12/,
        )
      }
    }),
  )
  it.effect("renders the pane modal independently of its strip trigger", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, { ...props, mode: "modal" })
      s.resolve(loadShares, ShareMessage.Loaded({ data: empty }))
      s.expect(button("Share")).toBeAbsent()
      s.expect(button("Close")).toExist()
    }),
  )
  it.effect("shows the saved audience and publication state before opening", () =>
    Effect.gen(function* () {
      for (const [visibility, status, label] of [
        ["private", "live", "Shared · Private"],
        ["people", "live", "Shared · 2 people"],
        ["public", "live", "Shared · Public"],
        ["public", "deleting", "Unsharing… · Public"],
      ] as const) {
        const s = yield* HtmlScene.make(ShareDialog, props)
        const row = {
          visibility,
          status,
          people: { "a@example.test": "view", "b@example.test": "edit" },
          account: "a",
          host: host.host,
          id: props.id,
          url: "https://share.example.test/a/",
          shortUrl: "https://throne.example.test/share/a",
          viewers: [],
          opened: [],
          held: 0,
          error: null,
          anonymousWrite: false,
          pushAnonymous: false,
        }
        const data = { ...ready, shares: [{ ...row, revision: "one" }] }
        assert.equal(shareRefresh(data, data, props.id, "Save failed").error, "Save failed")
        assert.equal(
          shareRefresh(
            data,
            {
              ...ready,
              failures: [{ page_id: props.id, reason: "Publish failed" }],
              shares: data.shares,
            },
            props.id,
            "Save failed",
          ).error,
          "Publish failed",
        )
        if (status === "deleting") assert.equal(shareRefresh(data, ready, props.id, "").error, "")
        s.resolve(loadShares, ShareMessage.Loaded({ data }))
        s.expect(button(label)).toExist()
        if (status === "live" && visibility === "public") {
          s.click(button(label))
          s.expect(HtmlLocator.role("textbox", { name: "Page link" })).toHaveValue(row.shortUrl)
          s.click(button("Copy link"))
          assert.deepEqual(s.pending[0]!.command.args, { url: row.shortUrl })
          s.resolve(Copy, ShareMessage.Copied())
          s.expect(Locator.text("· Not opened yet")).toExist()
          const field = HtmlLocator.role("textbox", { name: "Email" })
          s.type(field, "new@example.test").click(button("Save changes"))
          s.expect(
            Locator.text("Choose Invite to add this email address, or clear it before saving."),
          ).toExist()
          s.type(field, "")
          s.change(HtmlLocator.role("combobox", { name: "Permission for a@example.test" }), "edit")
          s.expect(button("Public")).toHaveAttribute("autofocus", "")
          s.click(button("Save changes")).expectExact(loadShares)
          assert.deepEqual(
            (s.pending[0]!.command.args as { config: { people: object } }).config.people,
            { "a@example.test": "edit", "b@example.test": "edit" },
          )
          s.resolve(loadShares, ShareMessage.Loaded({ data: ready }))
        }
      }
    }),
  )
  it.effect("explains the agent requirement before showing the form", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, props)
      s.resolve(loadShares, ShareMessage.Loaded({ data: { ...ready, canShare: false } })).click(
        button("Share"),
      )
      s.expect(
        Locator.text(
          "Only Pages opened by an agent can be shared. Ask the agent to open this Page.",
        ),
      ).toExist()
      s.expect(button("People")).toBeAbsent()
    }),
  )
  it.effect("points to Cloudflare when no account is ready", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, props)
      s.keepPending(loadShares)
        .click(button("Share"))
        .resolve(loadShares, ShareMessage.Loaded({ data: empty }))
      s.expect(Locator.text("Settings › Connections › Cloudflare")).toExist()
      s.childEmit(Dialog, "share-abc", { _tag: "RequestedClose", reason: "escape-key" })
      s.expect(button("Close")).toBeAbsent()
      s.expect(button("Share")).toHaveAttribute("id", "share-trigger-agent-abc")
    }),
  )
  it.effect("explains why invitations are disabled without a sender", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, props)
      s.keepPending(loadShares)
        .click(button("Share"))
        .resolve(
          loadShares,
          ShareMessage.Loaded({ data: { ...ready, hosts: [{ ...host, sender: null }] } }),
        )
      s.click(button("People"))
      s.expect(button("Invite")).toBeDisabled()
      s.expect(button("Invite")).toHaveAttribute("aria-busy", false)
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
      s.keepPending(loadShares)
        .click(button("Share"))
        .resolve(loadShares, ShareMessage.Loaded({ data: ready }))
      s.expect(Locator.text("Leave blank for the shared host.")).toExist()
      s.expect(button("Private")).toHaveAttribute("autofocus", "")
      s.click(button("Public"))
      s.expect(Locator.text("Allow anonymous edits")).toExist()
      s.expect(HtmlLocator.role("switch", { name: /Allow anonymous edits/ })).toBeChecked(false)
      s.expect(HtmlLocator.role("switch", { name: /Send anonymous events/ })).toBeChecked(false)
      s.click(HtmlLocator.role("switch", { name: /Allow anonymous edits/ }))
      s.expect(HtmlLocator.role("switch", { name: /Allow anonymous edits/ })).toBeChecked()
      s.click(HtmlLocator.role("switch", { name: /Send anonymous events/ }))
        .click(button("Private"))
        .click(button("Public"))
      s.expect(HtmlLocator.role("switch", { name: /Allow anonymous edits/ })).toBeChecked(false)
      s.expect(HtmlLocator.role("switch", { name: /Send anonymous events/ })).toBeChecked(false)
    }),
  )
  it.effect("reports publish failures and distinguishes opened invitations", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, props)
      s.keepPending(loadShares)
        .click(button("Share"))
        .resolve(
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
                  error: "A Page file is missing. Restore it and try again.",
                  anonymousWrite: false,
                  pushAnonymous: false,
                },
              ],
            },
          }),
        )
      s.expect(Locator.text("A Page file is missing. Restore it and try again.")).toExist()
      s.expect(button("Publish failed · 1 person")).toExist()
      s.expect(HtmlLocator.role("textbox", { name: "Email" })).toHaveAttribute("autofocus", "")
      s.expect(Locator.text("· Opened")).toExist()
      s.expect(button("Sign everyone out")).toExist()
      s.click(button("Remove a@example.test")).expectExact(loadShares)
      s.expect(button("Remove a@example.test")).toHaveAttribute("aria-busy", "true")
      s.expect(button("Save changes")).toBeDisabled()
      s.expect(button("Save changes")).toHaveAttribute("aria-busy", false)
      assert.deepEqual(
        (s.pending[0]!.command.args as { config: { people: object } }).config.people,
        {},
      )
      s.resolve(loadShares, ShareMessage.Loaded({ data: ready }))
    }),
  )
})

describe("Share Doc", () => {
  const doc = { id: "d1", title: "Trip plan", mode: "modal" } as const
  it.effect("invites an editor on the Doc without an agent or Page", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, doc)
      s.resolve(loadShares, ShareMessage.Loaded({ data: ready }))
      s.expect(Locator.text("Only you can open this Doc in throne.")).toExist()
      s.click(button("People"))
      s.type(HtmlLocator.role("textbox", { name: "Email" }), "Guest@example.test")
      s.change(HtmlLocator.role("combobox", { name: "Permission" }), "edit")
      s.submit(Locator.tag("form")).expectExact(loadShares)
      assert.deepEqual(s.pending[0]!.command.args, {
        doc: doc.id,
        id: doc.id,
        action: "save",
        revision: null,
        config: {
          host: host.host,
          account: host.account,
          visibility: "people",
          people: { "guest@example.test": "edit" },
          anonymousWrite: false,
          pushAnonymous: false,
        },
      })
      s.resolve(loadShares, ShareMessage.Loaded({ data: ready }))
    }),
  )
  it.effect("manages an existing Doc link by its revision and Doc id", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, doc)
      const data = {
        ...ready,
        shares: [
          {
            id: doc.id,
            revision: "v2",
            account: host.account,
            host: host.host,
            visibility: "people",
            people: { "guest@example.test": "edit" },
            anonymousWrite: false,
            pushAnonymous: false,
            url: "https://share.example.test/item/",
            shortUrl: "https://example.test/share/item",
            status: "live",
            held: 0,
            viewers: [],
            opened: [],
            error: null,
          },
        ],
      }
      s.resolve(loadShares, ShareMessage.Loaded({ data }))
      s.expect(HtmlLocator.role("textbox", { name: "Doc link" })).toHaveValue(
        data.shares[0]!.shortUrl,
      )
      s.change(HtmlLocator.role("combobox", { name: "Permission for guest@example.test" }), "view")
      s.click(button("Save changes")).expectExact(loadShares)
      const args = s.pending[0]!.command.args as {
        doc: string
        revision: string
        config: { people: object }
      }
      assert.equal(args.doc, doc.id)
      assert.equal(args.revision, "v2")
      assert.deepEqual(args.config.people, { "guest@example.test": "view" })
      s.resolve(loadShares, ShareMessage.Loaded({ data }))
      const inviteRole = HtmlLocator.role("combobox", { name: "Permission" })
      const listedRole = HtmlLocator.role("combobox", { name: "Permission for guest@example.test" })
      s.change(inviteRole, "edit").click(button("Public"))
      for (const field of [inviteRole, listedRole]) {
        s.expect(field).toBeDisabled()
        s.expect(field).toHaveValue("view")
      }
      s.type(HtmlLocator.role("textbox", { name: "Email" }), "new@example.test")
      s.submit(Locator.tag("form")).expectExact(loadShares)
      assert.deepEqual(
        (s.pending[0]!.command.args as { config: { people: object } }).config.people,
        { "guest@example.test": "view", "new@example.test": "view" },
      )
      s.resolve(loadShares, ShareMessage.Loaded({ data }))
      s.click(button("Sign everyone out")).expectExact(loadShares)
      assert.include(s.pending[0]!.command.args, { doc: doc.id, action: "signout" })
      s.resolve(loadShares, ShareMessage.Loaded({ data }))
      s.click(button("Unshare")).expectExact(loadShares)
      assert.include(s.pending[0]!.command.args, { doc: doc.id, action: "remove" })
      s.resolve(loadShares, ShareMessage.Loaded({ data: ready }))
    }),
  )
  it.effect("keeps the public link read-only without Page event controls", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShareDialog, doc)
      s.resolve(loadShares, ShareMessage.Loaded({ data: ready }))
      s.click(button("Public"))
      s.expect(
        Locator.text(
          "Anyone with the link can view this Doc. Invited editors also become viewers.",
        ),
      ).toExist()
      s.expect(HtmlLocator.role("switch")).toBeAbsent()
      s.click(button("Share")).expectExact(loadShares)
      assert.deepEqual(s.pending[0]!.command.args, {
        doc: doc.id,
        id: doc.id,
        action: "save",
        revision: null,
        config: {
          host: host.host,
          account: host.account,
          visibility: "public",
          people: {},
          anonymousWrite: false,
          pushAnonymous: false,
        },
      })
      s.resolve(loadShares, ShareMessage.Loaded({ data: ready }))
    }),
  )
})
