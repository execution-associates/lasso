import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { ago } from "../domain/time.ts"
import { Icon } from "../icons.ts"
import { AppRoute, docRoute, href } from "../routes.ts"
import { RowMenu, type MenuItem } from "../shell/Menu.ts"
import { remember, remembered } from "../storage.ts"
import { buttonClass } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { FocusAndSelect } from "../ui/HeaderBar.ts"
import { Modal } from "../ui/Modal.ts"
import { Prose } from "../ui/Prose.ts"
import { PagePreview } from "./PagePreview.ts"
import { MoreButton } from "../ui.ts"
import {
  archiveDoc,
  createDoc,
  deleteDoc,
  DocSummary,
  docsChanged,
  docsChanges,
  listDocs,
  renameDoc,
  unarchiveDoc,
} from "./client.ts"

const Tab = Schema.Literals(["all", "docs", "pages", "archived"])
type Tab = typeof Tab.Type

const Layout = Schema.Literals(["grid", "list"])
type Layout = typeof Layout.Type

/**
 * A page an agent opened (open_page) while its tab is still open: where it
 * shows (the agent's or bot's page) and who opened it.
 */
export const LibraryPage = Schema.Struct({
  /** Its pane's key: an agent's id, or `bot:<name>`. */
  page: Schema.String,
  id: Schema.String,
  title: Schema.String,
  /** The agent or bot that opened it. */
  owner: Schema.String,
  /** Its owner's page, where its tab is. */
  href: Schema.String,
  /** An https address rather than a file. */
  address: Schema.Boolean,
  /** What its preview loads: lasso's address for its file, or the address itself. */
  src: Schema.String,
  openedAt: Schema.NullOr(Schema.Number),
})
export type LibraryPage = typeof LibraryPage.Type

export const DocsIndexMessage = UiSchema.TaggedEnum({
  ClickedPage: { page: Schema.String, id: Schema.String },
  SucceededListDocs: { docs: Schema.Array(DocSummary), n: Schema.Number },
  FailedListDocs: { n: Schema.Number, reason: Schema.String },
  ChangedDocs: {},
  RecalledLayout: { layout: Layout },
  ChoseTab: { tab: Tab },
  ClickedSearch: {},
  TypedQuery: { text: Schema.String },
  ClosedSearch: {},
  ToggledLayout: {},
  OpenedMenu: { target: Schema.String, x: Schema.Number, y: Schema.Number },
  ChoseMenuItem: { target: Schema.String, id: Schema.String },
  ClosedMenu: {},
  ClickedNew: {},
  SucceededCreateDoc: { id: Schema.String },
  FailedCreateDoc: { reason: Schema.String },
  TypedRename: { text: Schema.String },
  SubmittedRename: {},
  CancelledRename: {},
  ConfirmedDelete: {},
  CancelledDelete: {},
  SucceededChangeDoc: { notice: Schema.String },
  FailedChangeDoc: { reason: Schema.String },
})

export const DocsIndexEvents = UiSchema.TaggedEnum({
  /** A line for the shell's notice at the foot. */
  Noticed: { text: Schema.String },
  /** A page's card: show its tab on its owner's page. */
  OpenedPage: { page: Schema.String, id: Schema.String },
})

/**
 * The docs the person reaches, those matching `query`, or the archived ones
 * (the n-th list asked for, so a late answer is dropped).
 */
export const ListAllDocs = Command.make(
  "docs/ListAllDocs",
  {
    args: {
      query: Schema.String,
      n: Schema.Number,
      archived: Schema.Boolean,
    },
  },
  ({ query, n, archived }) =>
    Effect.promise(async () => {
      const got = await listDocs(query, archived)
      return got.ok
        ? DocsIndexMessage.SucceededListDocs({ docs: got.value, n })
        : DocsIndexMessage.FailedListDocs({ n, reason: got.reason })
    }),
)

export const CreateIndexDoc = Command.make("docs/CreateIndexDoc", {}, () =>
  Effect.promise(async () => {
    const got = await createDoc("Untitled doc")
    if (!got.ok) return DocsIndexMessage.FailedCreateDoc({ reason: got.reason })
    docsChanged()
    return DocsIndexMessage.SucceededCreateDoc({ id: got.value.id })
  }),
)

/** A change a doc's menu asks for; every list reads the docs again after it. */
export const ChangeIndexDoc = Command.make(
  "docs/ChangeIndexDoc",
  {
    args: {
      id: Schema.String,
      change: Schema.Literals(["rename", "archive", "unarchive", "delete"]),
      title: Schema.String,
    },
  },
  ({ id, change, title }) =>
    Effect.promise(async () => {
      const got =
        change === "rename"
          ? await renameDoc(id, title)
          : change === "archive"
            ? await archiveDoc(id)
            : change === "unarchive"
              ? await unarchiveDoc(id)
              : await deleteDoc(id)
      if (!got.ok) return DocsIndexMessage.FailedChangeDoc({ reason: got.reason })
      docsChanged()
      const notice =
        change === "rename"
          ? `Renamed to ${title}.`
          : change === "archive"
            ? `Archived ${title}.`
            : change === "unarchive"
              ? `Unarchived ${title}.`
              : `Deleted ${title}.`
      return DocsIndexMessage.SucceededChangeDoc({ notice })
    }),
)

const layoutKey = "lasso.docs.layout"

/** Cards or a list, as this browser last had it. */
export const RecallLayout = Command.make("docs/RecallLayout", {}, () =>
  Effect.sync(() =>
    DocsIndexMessage.RecalledLayout({
      layout: remembered(layoutKey) === "list" ? "list" : "grid",
    }),
  ),
)

export const RememberLayout = Command.make(
  "docs/RememberLayout",
  { args: { layout: Layout } },
  ({ layout }) => Effect.sync(() => remember(layoutKey, layout)),
)

const DocsIndexModel = Schema.Struct({
  docs: Schema.NullOr(Schema.Array(DocSummary)),
  error: Schema.NullOr(Schema.String),
  creating: Schema.Boolean,
  tab: Tab,
  layout: Layout,
  /** The search, while its field is open. */
  query: Schema.NullOr(Schema.String),
  /** Searches asked for, so only the newest answer is shown. */
  asked: Schema.Number,
  menu: Schema.NullOr(
    Schema.Struct({ target: Schema.String, x: Schema.Number, y: Schema.Number, n: Schema.Number }),
  ),
  menus: Schema.Number,
  /** A doc being renamed in the dialog: its id and the title typed so far. */
  renaming: Schema.NullOr(Schema.Struct({ id: Schema.String, draft: Schema.String })),
  /** A doc whose delete waits for its confirmation. */
  deleting: Schema.NullOr(Schema.String),
})
type DocsIndexModel = typeof DocsIndexModel.Type

const tabs: ReadonlyArray<readonly [Tab, string]> = [
  ["all", "All"],
  ["docs", "Docs"],
  ["pages", "Pages"],
  ["archived", "Archived"],
]

/** A doc or a page, as the Library lists them. */
type Entry =
  | { readonly kind: "doc"; readonly doc: DocSummary; readonly at: number }
  | { readonly kind: "page"; readonly page: LibraryPage; readonly at: number }

/** What a tab lists: docs and pages together, newest first, pages matched by title. */
export const entriesOf = (
  tab: Tab,
  docs: ReadonlyArray<DocSummary>,
  pages: ReadonlyArray<LibraryPage>,
  query: string | null,
): ReadonlyArray<Entry> => {
  const q = (query ?? "").trim().toLowerCase()
  const docEntries: ReadonlyArray<Entry> =
    tab === "pages"
      ? []
      : docs.map((doc) => ({ kind: "doc", doc, at: Date.parse(doc.updatedAt) || 0 }))
  const pageEntries: ReadonlyArray<Entry> =
    tab === "all" || tab === "pages"
      ? pages
          .filter((page) => q === "" || page.title.toLowerCase().includes(q))
          .map((page) => ({ kind: "page", page, at: page.openedAt ?? 0 }))
      : []
  return [...docEntries, ...pageEntries].sort((a, b) => b.at - a.at)
}

export const DocsIndex = Html.component({
  name: "DocsIndex",
  props: Schema.Struct({
    now: Schema.Number,
    narrow: Schema.Boolean,
    pages: Schema.Array(LibraryPage),
  }),
  model: DocsIndexModel,
  message: DocsIndexMessage,
  events: DocsIndexEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      docs: null,
      error: null,
      creating: false,
      tab: "all",
      layout: "grid",
      query: null,
      asked: 0,
      menu: null,
      menus: 0,
      renaming: null,
      deleting: null,
    }).run(RecallLayout.make(), ListAllDocs.make({ query: "", n: 0, archived: false })),
  update: {
    ClickedPage: ($, { page, id }) => $.emit(DocsIndexEvents.OpenedPage({ page, id })),
    SucceededListDocs: ($, { docs, n }) =>
      n === $.model.asked ? $.evolve({ docs, error: null }) : $.model,
    FailedListDocs: ($, { n, reason }) =>
      n === $.model.asked ? $.evolve({ error: reason }) : $.model,
    ChangedDocs: ($) =>
      $.evolve({ asked: $.model.asked + 1 }).run(
        ListAllDocs.make({
          query: $.model.query ?? "",
          n: $.model.asked + 1,
          archived: $.model.tab === "archived",
        }),
      ),
    RecalledLayout: ($, { layout }) => $.evolve({ layout }),
    ChoseTab: ($, { tab }) => {
      if (tab === $.model.tab) return $.model
      // All, Docs and Pages share one list; only Archived reads another.
      if ((tab === "archived") === ($.model.tab === "archived")) return $.evolve({ tab })
      const asked = $.model.asked + 1
      return $.evolve({ tab, asked, docs: null }).run(
        ListAllDocs.make({
          query: $.model.query ?? "",
          n: asked,
          archived: tab === "archived",
        }),
      )
    },
    ClickedSearch: ($) => ($.model.query === null ? $.evolve({ query: "" }) : $.model),
    TypedQuery: ($, { text }) => {
      const asked = $.model.asked + 1
      return $.evolve({ query: text, asked }).run(
        ListAllDocs.make({
          query: text,
          n: asked,
          archived: $.model.tab === "archived",
        }),
      )
    },
    ClosedSearch: ($) => {
      if ($.model.query === null) return $.model
      if ($.model.query.trim() === "") return $.evolve({ query: null })
      const asked = $.model.asked + 1
      return $.evolve({ query: null, asked }).run(
        ListAllDocs.make({
          query: "",
          n: asked,
          archived: $.model.tab === "archived",
        }),
      )
    },
    ToggledLayout: ($) => {
      const layout = $.model.layout === "grid" ? "list" : "grid"
      return $.evolve({ layout }).run(RememberLayout.make({ layout }).pipe(Command.asNoop))
    },
    OpenedMenu: ($, { target, x, y }) =>
      $.evolve({ menu: { target, x, y, n: $.model.menus + 1 }, menus: $.model.menus + 1 }),
    ClosedMenu: ($) => $.evolve({ menu: null }),
    ChoseMenuItem: ($, { target, id }) => {
      const closed = $.evolve({ menu: null })
      const doc = $.model.docs?.find((one) => one.id === target)
      if (doc === undefined) return closed
      switch (id) {
        case "open":
          return closed.run(Router.push(AppRoute, docRoute(doc.id)).pipe(Command.asNoop))
        case "rename":
          return closed.evolve({ renaming: { id: doc.id, draft: doc.title } })
        case "archive":
        case "unarchive":
          return closed.run(ChangeIndexDoc.make({ id: doc.id, change: id, title: doc.title }))
        case "delete":
          return closed.evolve({ deleting: doc.id })
      }
      return closed
    },
    ClickedNew: ($) =>
      $.model.creating ? $.model : $.evolve({ creating: true }).run(CreateIndexDoc.make()),
    SucceededCreateDoc: ($, { id }) =>
      $.evolve({ creating: false }).run(Router.push(AppRoute, docRoute(id)).pipe(Command.asNoop)),
    FailedCreateDoc: ($, { reason }) => $.evolve({ creating: false, error: reason }),
    TypedRename: ($, { text }) =>
      $.model.renaming === null
        ? $.model
        : $.evolve({ renaming: { id: $.model.renaming.id, draft: text } }),
    SubmittedRename: ($) => {
      const renaming = $.model.renaming
      if (renaming === null) return $.model
      const title = renaming.draft.trim()
      const was = $.model.docs?.find((one) => one.id === renaming.id)?.title
      if (title === "" || title === was) return $.evolve({ renaming: null })
      return $.evolve({ renaming: null, error: null }).run(
        ChangeIndexDoc.make({ id: renaming.id, change: "rename", title }),
      )
    },
    CancelledRename: ($) => $.evolve({ renaming: null }),
    ConfirmedDelete: ($) => {
      const id = $.model.deleting
      if (id === null) return $.model
      const title = $.model.docs?.find((one) => one.id === id)?.title ?? "the doc"
      return $.evolve({ deleting: null, error: null }).run(
        ChangeIndexDoc.make({ id, change: "delete", title }),
      )
    },
    CancelledDelete: ($) => $.evolve({ deleting: null }),
    SucceededChangeDoc: ($, { notice }) => $.emit(DocsIndexEvents.Noticed({ text: notice })),
    FailedChangeDoc: ($, { reason }) => $.evolve({ error: reason }),
  },
  subscriptions: () => [
    Subscription.make("changes", "here", () =>
      docsChanges.pipe(Stream.map(() => DocsIndexMessage.ChangedDocs())),
    ),
  ],
  view: (h, model) => {
    const { now } = h.props
    const docs = model.docs ?? []
    const entries = entriesOf(model.tab, docs, h.props.pages, model.query)

    const tool = (label: string, icon: Parameters<typeof Icon>[1], hook: string) =>
      h.button
        .class(
          hook,
          "grid size-control flex-none cursor-pointer place-items-center rounded-control text-muted hover:bg-hover hover:text-strong",
        )
        .attr("type", "button")
        .attr("aria-label", label)
        .attr("title", label)
        .children(Icon(h, icon))

    const mayManage = (doc: DocSummary) => doc.level === "manage"

    const docItems = (doc: DocSummary): ReadonlyArray<MenuItem> => [
      { id: "open", label: "Open", danger: false },
      ...(mayManage(doc)
        ? [
            { id: "rename", label: "Rename…", danger: false, apart: true },
            doc.archived === true
              ? { id: "unarchive", label: "Unarchive", danger: false }
              : { id: "archive", label: "Archive", danger: false },
            { id: "delete", label: "Delete…", danger: true, apart: true },
          ]
        : []),
    ]

    const menu = () => {
      const open = model.menu
      if (open === null) return false
      const target = open.target
      const doc = docs.find((one) => one.id === target)
      if (!doc) return false
      return RowMenu(h, {
        key: `docs-menu-${open.n}`,
        x: open.x,
        y: open.y,
        label: doc.title,
        items: docItems(doc),
        onChose: (id) => DocsIndexMessage.ChoseMenuItem({ target, id }),
        onDismissed: DocsIndexMessage.ClosedMenu(),
      })
    }

    /** A card's or row's right click (a long press on touch) opens its menu. */
    const opened = (doc: DocSummary) => (at: { x: number; y: number }) =>
      DocsIndexMessage.OpenedMenu({ target: doc.id, x: at.x, y: at.y })

    const renaming = model.renaming
    const renamingTitle =
      renaming === null ? undefined : docs.find((one) => one.id === renaming.id)?.title
    const renameDialog = () =>
      Modal(h, {
        key: "docs-rename",
        open: renaming !== null,
        onClose: DocsIndexMessage.CancelledRename(),
        popupClass: "docs-rename w-field p-6",
        content: (dialog) =>
          h.form
            .class("flex flex-col gap-4")
            .on("submit", DocsIndexMessage.SubmittedRename(), { preventDefault: true })
            .children(
              dialog
                .title(h.h2.class("text-18 font-medium text-strong wrap-anywhere"))
                .children(`Rename ${renamingTitle ?? ""}`),
              dialog
                .initialFocus(h.input.class(fieldClass("docs-rename-input w-full")))
                .attr("type", "text")
                .attr("aria-label", "Title")
                .attr("maxlength", "200")
                .attr("value", renaming?.draft ?? "")
                .on("input", ({ value }) => DocsIndexMessage.TypedRename({ text: value })),
              h.div.class("flex flex-wrap gap-2").children(
                h.button
                  .class("button button-primary", buttonClass("primary"))
                  .attr("type", "submit")
                  .children("Rename"),
                dialog
                  .close(h.button.class("button", buttonClass("secondary")))
                  .attr("type", "button")
                  .children("Cancel"),
              ),
            ),
      })

    const deletingTitle =
      model.deleting === null ? undefined : docs.find((one) => one.id === model.deleting)?.title
    const deleteDialog = () =>
      Modal(h, {
        key: "docs-delete",
        open: model.deleting !== null,
        onClose: DocsIndexMessage.CancelledDelete(),
        popupClass: "docs-delete w-field p-6",
        content: (dialog) => [
          dialog
            .title(h.h2.class("text-18 font-medium text-strong wrap-anywhere"))
            .children(`Delete ${deletingTitle ?? "this doc"}?`),
          h.p
            .class("mt-2 text-13 text-muted")
            .children("It leaves every list and its address stops working for everyone."),
          h.div.class("mt-4 flex flex-wrap gap-2").children(
            h.button
              .class("docs-delete-confirm button button-danger", buttonClass("danger"))
              .attr("type", "button")
              .on("click", DocsIndexMessage.ConfirmedDelete())
              .children("Delete"),
            dialog
              .close(h.button.class("button", buttonClass("secondary")))
              .attr("type", "button")
              .children("Keep"),
          ),
        ],
      })

    const meta = (doc: DocSummary) => {
      const since = ago(now, Date.parse(doc.updatedAt))
      return [
        doc.shared && "Shared",
        doc.projectionStale ? "Preview out of date" : !doc.shared && "Doc",
        since === "now" ? "just now" : `${since} ago`,
      ]
        .filter(Boolean)
        .join(" · ")
    }

    const preview = (doc: DocSummary) => {
      const excerpt = doc.excerpt ?? ""
      const titled = /^#\s+/.test(excerpt)
      return h.div
        .class("docs-card-preview")
        .attr("inert", "")
        .attr("aria-hidden", "true")
        .children(
          h.div.class("docs-card-paper wrap-anywhere").children(
            !titled && h.p.class("docs-card-title").children(doc.title),
            excerpt.trim() !== "" &&
              Prose(h, excerpt, {
                image: () => null,
                link: (inner, _url, content) => inner.span.children(content as never),
              }),
          ),
        )
    }

    const actions = (doc: DocSummary) =>
      MoreButton(h, `Actions for ${doc.title}`, (x, y) => opened(doc)({ x, y }), "docs-actions")
    const card = (doc: DocSummary) =>
      h.li
        .key(doc.id)
        .class("relative min-w-0")
        .children(
          h.a
            .class("doc-card docs-card")
            .attr("href", href(docRoute(doc.id)))
            .attr("aria-label", `${doc.title}, ${meta(doc)}`)
            .attr("data-menu", "")
            .on("contextmenu", opened(doc), { preventDefault: true })
            .children(
              preview(doc),
              h.div
                .class("flex min-w-0 flex-col gap-1 border-t border-line pl-4 pr-doc-actions py-3")
                .children(
                  h.span.class("truncate-1 text-14 font-medium text-strong").children(doc.title),
                  h.span.class("truncate-1 text-12 text-muted").children(meta(doc)),
                ),
            ),
          actions(doc),
        )

    const pageMeta = (page: LibraryPage) => {
      const since = page.openedAt === null ? null : ago(now, page.openedAt)
      return [
        page.address ? "Address" : "Page",
        page.owner,
        since !== null && (since === "now" ? "just now" : `${since} ago`),
      ]
        .filter(Boolean)
        .join(" · ")
    }

    const pageCard = (page: LibraryPage) =>
      h.li
        .key(`p:${page.page}:${page.id}`)
        .class("relative min-w-0")
        .children(
          h.a
            .class("doc-card docs-card library-page")
            .attr("href", page.href)
            .attr("aria-label", `${page.title}, ${pageMeta(page)}`)
            .on("click", DocsIndexMessage.ClickedPage({ page: page.page, id: page.id }), {
              preventDefault: true,
            })
            .children(
              h.div
                .class("docs-card-preview")
                .attr("inert", "")
                .attr("aria-hidden", "true")
                .children(
                  h.div
                    .class("docs-card-paper library-page-paper")
                    .onMount(PagePreview({ src: page.src, address: page.address }))
                    .children(
                      h.span
                        .class("library-preview-mark grid place-items-center text-accent")
                        .children(Icon(h, page.address ? "external" : "artifact")),
                    ),
                ),
              h.div
                .class("flex min-w-0 flex-col gap-1 border-t border-line px-4 py-3")
                .children(
                  h.span.class("truncate-1 text-14 font-medium text-strong").children(page.title),
                  h.span.class("truncate-1 text-12 text-muted").children(pageMeta(page)),
                ),
            ),
        )

    const pageRow = (page: LibraryPage) =>
      h.li
        .key(`p:${page.page}:${page.id}`)
        .class("relative min-w-0")
        .children(
          h.a
            .class(
              "doc-row library-page flex min-h-row items-center gap-3 rounded-control px-3 py-2 no-underline hover:bg-hover",
            )
            .attr("href", page.href)
            .on("click", DocsIndexMessage.ClickedPage({ page: page.page, id: page.id }), {
              preventDefault: true,
            })
            .children(
              h.span
                .class(
                  "grid size-8 flex-none place-items-center rounded-control bg-accent-tint text-accent",
                )
                .attr("aria-hidden", "true")
                .children(Icon(h, page.address ? "external" : "artifact")),
              h.span
                .class("min-w-0 flex-1 truncate-1 text-14 font-medium text-strong")
                .children(page.title),
              h.span.class("flex-none text-right text-12 text-muted").children(pageMeta(page)),
            ),
        )

    const row = (doc: DocSummary) =>
      h.li
        .key(doc.id)
        .class("relative min-w-0")
        .children(
          h.a
            .class(
              "doc-row flex min-h-row items-center gap-3 rounded-control pl-3 pr-doc-actions py-2 no-underline hover:bg-hover",
            )
            .attr("href", href(docRoute(doc.id)))
            .attr("data-menu", "")
            .on("contextmenu", opened(doc), { preventDefault: true })
            .children(
              h.span
                .class(
                  "grid size-8 flex-none place-items-center rounded-control bg-accent-tint text-accent",
                )
                .attr("aria-hidden", "true")
                .children(Icon(h, "docs")),
              h.span
                .class("min-w-0 flex-1 truncate-1 text-14 font-medium text-strong")
                .children(doc.title),
              h.span.class("flex-none text-right text-12 text-muted").children(meta(doc)),
            ),
          actions(doc),
        )

    const empty =
      (model.docs !== null || model.tab === "pages") &&
      entries.length === 0 &&
      h.p
        .class("docs-empty py-8 text-center text-13 text-muted")
        .children(
          model.query !== null && model.query.trim() !== ""
            ? `Nothing matches “${model.query.trim()}”.`
            : model.tab === "archived"
              ? "No archived docs."
              : model.tab === "pages"
                ? "No pages open. Pages an agent opens show here while their tab stays open."
                : model.tab === "docs"
                  ? "No docs yet. Use + to write one or ask an agent to start a draft."
                  : "Nothing here yet. Use + to write a doc, or ask an agent for a doc or a page.",
        )

    return h.div.class("view view-docs ground flex h-full min-h-0 flex-col").children(
      h.div.class("min-h-0 flex-1 overflow-y-auto").children(
        h.div
          .class("docs-page mx-auto flex w-full max-w-page flex-col px-8 pb-8 max-md:px-4")
          .children(
            h.h1.class("docs-heading").children("Library"),
            h.div.class("docs-bar flex items-center gap-1 border-b border-line").children(
              h.div
                .class(
                  "flex min-w-0 flex-1 items-center gap-4 overflow-x-auto scrollbar-none",
                  model.query !== null && "max-md:flex-none",
                )
                .attr("role", "tablist")
                .attr("aria-label", "Library")
                .children(
                  tabs.map(([tab, label]) =>
                    h.button
                      .key(tab)
                      .class(
                        `docs-tab-${tab}`,
                        "docs-tab flex-none cursor-pointer whitespace-nowrap py-2 text-13",
                        model.tab === tab
                          ? "docs-tab-on text-strong"
                          : "text-muted hover:text-strong",
                      )
                      .attr("type", "button")
                      .attr("role", "tab")
                      .attr("aria-selected", model.tab === tab ? "true" : "false")
                      .on("click", DocsIndexMessage.ChoseTab({ tab }))
                      .children(label),
                  ),
                ),
              model.query !== null
                ? h.input
                    .class(fieldClass("docs-search w-label min-w-0 max-md:flex-1"))
                    .attr("type", "search")
                    .attr("aria-label", "Search the library")
                    .attr("placeholder", "Search titles and text")
                    .value(model.query)
                    .onMount(FocusAndSelect())
                    .on("input", ({ value }) => DocsIndexMessage.TypedQuery({ text: value }))
                    .on("keydown", ({ key }) =>
                      key === "Escape" ? DocsIndexMessage.ClosedSearch() : undefined,
                    )
                    .on("blur", () =>
                      model.query?.trim() === "" ? DocsIndexMessage.ClosedSearch() : undefined,
                    )
                : tool("Search", "search", "docs-search-open").on(
                    "click",
                    DocsIndexMessage.ClickedSearch(),
                  ),
              tool(
                model.layout === "grid" ? "Show as a list" : "Show as cards",
                model.layout === "grid" ? "list" : "grid",
                "docs-layout",
              ).on("click", DocsIndexMessage.ToggledLayout()),
              tool("New doc", "plus", "docs-new")
                .disabled(model.creating)
                .on("click", DocsIndexMessage.ClickedNew()),
            ),
            model.error !== null &&
              h.p.class("py-2 text-12 text-bad").attr("role", "alert").children(model.error),
            h.div.class("pt-6").children(
              model.docs === null && model.tab !== "pages"
                ? model.error === null && h.p.class("py-4 text-13 text-muted").children("Loading…")
                : entries.length === 0
                  ? empty
                  : model.layout === "grid"
                    ? h.ul
                        .class("docs-grid")
                        .attr("aria-label", "Library")
                        .children(
                          entries.map((one) =>
                            one.kind === "doc" ? card(one.doc) : pageCard(one.page),
                          ),
                        )
                    : h.ul
                        .class("docs-list flex flex-col")
                        .attr("aria-label", "Library")
                        .children(
                          entries.map((one) =>
                            one.kind === "doc" ? row(one.doc) : pageRow(one.page),
                          ),
                        ),
            ),
          ),
      ),
      menu(),
      renameDialog(),
      deleteDialog(),
    )
  },
})
