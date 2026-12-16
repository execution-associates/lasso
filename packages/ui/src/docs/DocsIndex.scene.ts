import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Dialog, Menu, MenuEvents } from "@effect/ui-kit"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { FocusAndSelect } from "../ui/HeaderBar.ts"
import type { DocSummary, StoredPage } from "./client.ts"
import type { LibraryOwner } from "./DocsIndex.ts"
import { PagePreview } from "./PagePreview.ts"
import { ShareDialog } from "../share/ShareDialog.ts"
import {
  ChangeIndexDoc,
  CreateIndexDoc,
  DocsIndex,
  DocsIndexEvents,
  DocsIndexMessage,
  ListAllDocs,
  ListLibraryPages,
  OpenElsewhere,
  RecallLayout,
  RemoveLibraryPage,
  RememberLayout,
} from "./DocsIndex.ts"

const now = Date.parse("2026-12-09T12:00:00Z")

const summary = (over: Partial<DocSummary> & { id: string; title: string }): DocSummary => ({
  kind: "doc",
  owner: "owner",
  archived: false,
  level: "manage",
  createdBy: "Ann",
  agent: null,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-09T11:49:00Z",
  excerpt: "",
  ...over,
})

const docs = [
  summary({ id: "d1", title: "Trip plan", excerpt: "# Trip plan\n\nFlights and the hotel." }),
  summary({ id: "d2", title: "Proposal", updatedAt: "2026-12-08T16:00:00Z" }),
  summary({
    id: "d3",
    title: "Budget",

    level: "edit",
  }),
]

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const tab = (name: string) => HtmlLocator.role("tab", { name })
const docLink = (name: RegExp) => HtmlLocator.role("link", { name })

const index = (
  items: ReadonlyArray<DocSummary> = docs,
  pages: ReadonlyArray<StoredPage> = [],
  owners: ReadonlyArray<LibraryOwner> = [],
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(DocsIndex, { now, narrow: false, owners })
    s.resolve(RecallLayout, DocsIndexMessage.RecalledLayout({ layout: "grid" }))
    s.resolve(ListAllDocs, DocsIndexMessage.SucceededListDocs({ docs: items, n: 0 }))
    s.resolve(ListLibraryPages, DocsIndexMessage.SucceededListPages({ pages, n: 0 }))
    return s
  })

describe("DocsIndex", () => {
  it.effect("marks shared Docs on cards and list rows", () =>
    Effect.gen(function* () {
      const s = yield* index([{ ...docs[0]!, shared: true }, docs[1]!])
      s.expect(docLink(/^Trip plan, Shared · 11m ago$/)).toExist()
      s.expect(docLink(/^Proposal, Doc · 20h ago$/)).toExist()
      s.click(button("Show as a list"))
      s.resolve(RememberLayout, undefined)
      s.expect(Locator.text("Shared · 11m ago")).toExist()
      s.expect(Locator.text("Doc · 20h ago")).toExist()
    }),
  )
  it.effect("renders excerpt links as text inside the doc card", () =>
    Effect.gen(function* () {
      const s = yield* index([
        summary({
          id: "d1",
          title: "Reference material",
          excerpt: "[Visit the guide](https://example.org)",
        }),
      ])
      s.expect(Locator.tag("a")).toHaveCount(1).expect(Locator.text("Visit the guide")).toExist()
    }),
  )
  it.effect("previews stale excerpts as text without fetching images", () =>
    Effect.gen(function* () {
      const s = yield* index([
        summary({
          id: "d1",
          title: "Trip plan",
          projectionStale: true,
          excerpt: "![Trail map](https://example.org/map.png)\n\n![Local](/api/file)",
        }),
      ])
      s.expect(docLink(/^Trip plan, Preview out of date/))
        .toExist()
        .expect(Locator.tag("img"))
        .toHaveCount(0)
        .expect(Locator.text("Trail map"))
        .toExist()
    }),
  )
  it.effect("cards for every doc, each its title and kind with how long ago", () =>
    Effect.gen(function* () {
      const s = yield* index()
      s.expect(HtmlLocator.role("heading", { name: "Library" }))
        .toExist()
        .expect(docLink(/^Trip plan, Doc · 11m ago$/))
        .toHaveAttribute("href", "/library/d1")
        .expect(docLink(/^Proposal, Doc · 20h ago$/))
        .toExist()
        .expect(docLink(/^Budget/))
        .toExist()
    }),
  )

  it.effect("search asks the server, and shows only the newest answer", () =>
    Effect.gen(function* () {
      const s = yield* index()
      s.click(button("Search")).expectMount(FocusAndSelect())
      s.type(HtmlLocator.role("searchbox", { name: "Search the library" }), "hotel")
      s.expectExact(ListAllDocs.make({ query: "hotel", n: 1, archived: false })).resolve(
        ListAllDocs,
        DocsIndexMessage.SucceededListDocs({ docs: [docs[0]!], n: 1 }),
      )
      s.expect(docLink(/^Trip plan/))
        .toExist()
        .expect(docLink(/^Proposal/))
        .toBeAbsent()
    }),
  )

  it.effect("the cards become a list and back, remembered in this browser", () =>
    Effect.gen(function* () {
      const s = yield* index()
      s.expect(HtmlLocator.role("list", { name: "Library" })).toHaveAttribute("class", /docs-grid/)
      s.click(button("Show as a list"))
      s.expectExact(RememberLayout.make({ layout: "list" })).resolve(RememberLayout, undefined)
      s.expect(HtmlLocator.role("list", { name: "Library" }))
        .toHaveAttribute("class", /docs-list/)
        .expect(button("Show as cards"))
        .toExist()
    }),
  )

  it.effect("a failed creation shows the error", () =>
    Effect.gen(function* () {
      const s = yield* index()
      s.click(button("New doc"))
      s.expectExact(CreateIndexDoc.make()).resolve(
        CreateIndexDoc,
        DocsIndexMessage.FailedCreateDoc({ reason: "lasso is away" }),
      )
      s.expect(Locator.text("lasso is away")).toExist()
    }),
  )

  it.effect("a card's right click: Open, Rename…, Archive and Delete… for who manages", () =>
    Effect.gen(function* () {
      const s = yield* index()
      s.fire(docLink(/^Trip plan/), "contextmenu", { clientX: 40, clientY: 80 })
      for (const name of ["Open", "Rename…", "Archive", "Delete…"]) {
        s.expect(HtmlLocator.role("menuitem", { name })).toExist()
      }
      s.expect(HtmlLocator.role("menuitem", { name: "Unarchive" })).toBeAbsent()

      // At edit, only Open.
      s.fire(docLink(/^Budget/), "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(HtmlLocator.role("menuitem", { name: "Open" }))
        .toExist()
        .expect(HtmlLocator.role("menuitem", { name: "Rename…" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("menuitem", { name: "Delete…" }))
        .toBeAbsent()
    }),
  )

  it.effect("a row can be renamed from its actions button", () =>
    Effect.gen(function* () {
      const s = yield* index()
      s.click(button("Show as a list"))
      s.resolve(RememberLayout, undefined)
      s.click(button("Actions for Proposal"))
      s.childEmit(Menu, "docs-menu-1", MenuEvents.Picked({ value: "rename" }))
      s.expect(HtmlLocator.role("heading", { name: "Rename Proposal" })).toExist()
      s.type(HtmlLocator.role("textbox", { name: "Title" }), "Q1 proposal")
      s.submit(Locator.inside(HtmlLocator.role("dialog"), Locator.tag("form"))).expectExact(
        ChangeIndexDoc,
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        id: "d2",
        change: "rename",
        title: "Q1 proposal",
      })
      s.resolve(
        ChangeIndexDoc,
        DocsIndexMessage.SucceededChangeDoc({ notice: "Renamed." }),
      ).emitted(DocsIndexEvents.Noticed({ text: "Renamed." }))
      s.childEmit(Dialog, "docs-rename", { _tag: "RequestedClose", reason: "escape-key" })
    }),
  )

  it.effect("Delete… asks first", () =>
    Effect.gen(function* () {
      const s = yield* index()
      s.fire(docLink(/^Trip plan/), "contextmenu", { clientX: 40, clientY: 80 })
      s.childEmit(Menu, "docs-menu-1", MenuEvents.Picked({ value: "delete" }))
      s.expect(HtmlLocator.role("heading", { name: "Delete Trip plan?" })).toExist()
      assert.strictEqual(s.pending.length, 0)
      s.click(button("Delete")).expectExact(ChangeIndexDoc)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        id: "d1",
        change: "delete",
        title: "Trip plan",
      })
      s.resolve(
        ChangeIndexDoc,
        DocsIndexMessage.SucceededChangeDoc({ notice: "Deleted." }),
      ).emitted(DocsIndexEvents.Noticed({ text: "Deleted." }))
    }),
  )

  it.effect("Archive archives it; Archived lists the archived, each with Unarchive", () =>
    Effect.gen(function* () {
      const s = yield* index()
      s.fire(docLink(/^Trip plan/), "contextmenu", { clientX: 40, clientY: 80 })
      s.childEmit(Menu, "docs-menu-1", MenuEvents.Picked({ value: "archive" })).expectExact(
        ChangeIndexDoc,
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        id: "d1",
        change: "archive",
        title: "Trip plan",
      })
      s.resolve(
        ChangeIndexDoc,
        DocsIndexMessage.SucceededChangeDoc({ notice: "Archived Trip plan." }),
      ).emitted(DocsIndexEvents.Noticed({ text: "Archived Trip plan." }))
      s.click(tab("Archived"))
      s.expectExact(ListAllDocs.make({ query: "", n: 1, archived: true })).resolve(
        ListAllDocs,
        DocsIndexMessage.SucceededListDocs({ docs: [{ ...docs[0]!, archived: true }], n: 1 }),
      )
      s.expect(docLink(/^Trip plan/))
        .toExist()
        .expect(docLink(/^Proposal/))
        .toBeAbsent()
      s.fire(docLink(/^Trip plan/), "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(HtmlLocator.role("menuitem", { name: "Unarchive" }))
        .toExist()
        .expect(HtmlLocator.role("menuitem", { name: "Archive" }))
        .toBeAbsent()
      s.childEmit(Menu, "docs-menu-2", MenuEvents.Picked({ value: "unarchive" })).expectExact(
        ChangeIndexDoc,
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        id: "d1",
        change: "unarchive",
        title: "Trip plan",
      })
      s.resolve(ChangeIndexDoc, DocsIndexMessage.FailedChangeDoc({ reason: "lasso is away" }))
      s.expect(Locator.text("lasso is away")).toExist()
    }),
  )

  it.effect(
    "pages agents opened sit among the docs, newest first, kept after their tab closes",
    () =>
      Effect.gen(function* () {
        const mockup: StoredPage = {
          page: "a1",
          id: "p1",
          title: "Launch mockup",
          path: "/w/mockup.html",
          owner: "Site agent then",
          openedAt: now - 5 * 60_000,
        }
        const server: StoredPage = {
          page: "bot:jess",
          id: "p2",
          title: "Dev server",
          url: "https://dev.example.ts.net:5173/",
          openedAt: 0,
        }
        const report: StoredPage = {
          page: "gone1",
          id: "p3",
          title: "Old report",
          path: "/w/report.html",
          owner: "Report agent",
          openedAt: now - 30 * 60 * 60_000,
        }
        const owners: ReadonlyArray<LibraryOwner> = [
          { page: "a1", owner: "Site agent", href: "/agent/a1", open: [] },
        ]
        const s = yield* index(docs, [mockup, server, report], owners)
        // Each page's card loads the page itself as its preview.
        s.expectMount(PagePreview({ src: "/api/pages/a1/p1", address: false }))
          .expectMount(PagePreview({ src: "/api/pages/gone1/p3", address: false }))
          .expectMount(PagePreview({ src: "https://dev.example.ts.net:5173/", address: true }))
        const names = () =>
          s.all(Locator.inside(HtmlLocator.role("list", { name: "Library" }), Locator.tag("a")))
        // An owner that is there opens it on its page; one that is gone, the page itself.
        s.expect(docLink(/^Launch mockup, Page · Site agent · 5m ago$/))
          .toHaveAttribute("href", "/agent/a1")
          .expect(docLink(/^Old report, Page · Report agent · 1d ago$/))
          .toHaveAttribute("href", "/api/pages/gone1/p3")
          .expect(docLink(/^Old report/))
          .toHaveAttribute("target", "_blank")
          .expect(docLink(/^Dev server, Address · jess$/))
          .toHaveAttribute("href", "https://dev.example.ts.net:5173/")
        assert.deepStrictEqual(
          names().map((one) => String(one.attrs?.["aria-label"] ?? "").split(",")[0]),
          ["Launch mockup", "Trip plan", "Budget", "Proposal", "Old report", "Dev server"],
        )

        // Its tab had closed: it comes back as the Library kept it.
        s.click(docLink(/^Launch mockup/)).emitted(
          DocsIndexEvents.OpenedPage({ stored: mockup, open: false }),
        )

        // Its agent ended: it opens on its own, a folder's through its token (OpenElsewhere).
        s.click(docLink(/^Old report/))
          .expectExact(OpenElsewhere.make({ url: "/api/pages/gone1/p3", address: false }))
          .resolve(OpenElsewhere, undefined)

        s.click(button("Actions for Dev server"))
        s.childEmit(Menu, "docs-menu-1", MenuEvents.Picked({ value: "remove" }))
        s.expectExact(RemoveLibraryPage.make({ page: "bot:jess", id: "p2", title: "Dev server" }))
        s.resolve(
          RemoveLibraryPage,
          DocsIndexMessage.SucceededRemovePage({ title: "Dev server" }),
        ).emitted(DocsIndexEvents.Noticed({ text: "Removed Dev server from the Library." }))

        s.click(tab("Pages"))
        s.expect(docLink(/^Trip plan/))
          .toBeAbsent()
          .expect(docLink(/^Old report/))
          .toExist()
        s.click(tab("Docs"))
        s.expect(docLink(/^Launch mockup/))
          .toBeAbsent()
          .expect(docLink(/^Trip plan/))
          .toExist()
      }),
  )

  it.effect("Share… in a card's menu shares a doc the person manages, or a page", () =>
    Effect.gen(function* () {
      const mockup: StoredPage = {
        page: "a1",
        id: "p1",
        title: "Launch mockup",
        path: "/w/mockup.html",
        openedAt: now - 60_000,
      }
      const old: StoredPage = {
        page: "gone1",
        id: "p3",
        title: "Old report",
        path: "/w/report.html",
        openedAt: now - 120_000,
      }
      const s = yield* index(
        docs,
        [mockup, old],
        [{ page: "a1", owner: "Site agent", href: "/agent/a1", open: [] }],
      )
      s.expectMount(PagePreview({ src: "/api/pages/a1/p1", address: false })).expectMount(
        PagePreview({ src: "/api/pages/gone1/p3", address: false }),
      )
      const share = HtmlLocator.role("menuitem", { name: "Share…" })

      s.fire(docLink(/^Trip plan/), "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(share).toExist()
      s.childEmit(Menu, "docs-menu-1", MenuEvents.Picked({ value: "share" }))
      // The share dialog, as a doc's page opens it; it closes when it is done.
      s.childEmit(ShareDialog, JSON.stringify(["doc", "d1"]), { _tag: "Closed" })

      // A doc only viewed or edited: no Share…. A page whose agent ended: shared as the person's.
      s.fire(docLink(/^Budget/), "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(share).toBeAbsent()
      s.fire(docLink(/^Old report/), "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(share).toExist()

      s.fire(docLink(/^Launch mockup/), "contextmenu", { clientX: 40, clientY: 80 })
      s.childEmit(Menu, "docs-menu-4", MenuEvents.Picked({ value: "share" }))
      s.childEmit(ShareDialog, JSON.stringify(["a1", "p1"]), { _tag: "Closed" })
    }),
  )
})
