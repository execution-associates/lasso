import { Command, Mount, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { ago } from "../domain/time.ts"
import { Icon } from "../icons.ts"
import { AppRoute, docsRoute, href } from "../routes.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { FocusAndSelect, HeaderBar } from "../ui/HeaderBar.ts"
import { Prose } from "../ui/Prose.ts"
import { fieldClass } from "../ui/Field.ts"
import { docShareTrigger, ShareDialog } from "../share/ShareDialog.ts"
import { RowMenu, type MenuItem } from "../shell/Menu.ts"
import {
  archiveDoc,
  deleteDoc,
  DocHistoryItem,
  DocRead,
  docHistory,
  docsChanged,
  docsChanges,
  readDoc,
  renameDoc,
  restoreDoc,
  unarchiveDoc,
} from "./client.ts"
import { RichDoc, type RichEditorEvent, runRich } from "./editor.ts"
import type { RichAction } from "./rich.ts"

/** The text style of the block the selection is in (rich.ts RichBlock). */
const Block = Schema.Literals(["paragraph", "h1", "h2", "h3", "quote", "code"])
type Block = typeof Block.Type

/** What the toolbar and the outline ask the rich editor for (rich.ts RichAction). */
export const Action = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal("Focus") }),
  Schema.Struct({ _tag: Schema.Literal("FocusEnd") }),
  Schema.Struct({ _tag: Schema.Literal("Block"), block: Block }),
  Schema.Struct({ _tag: Schema.Literal("Table") }),
  Schema.Struct({ _tag: Schema.Literal("Checklist") }),
  Schema.Struct({ _tag: Schema.Literal("Bullets") }),
  Schema.Struct({ _tag: Schema.Literal("Numbers") }),
  Schema.Struct({ _tag: Schema.Literal("Divider") }),
  Schema.Struct({ _tag: Schema.Literal("Link"), href: Schema.String }),
  Schema.Struct({ _tag: Schema.Literal("Heading"), n: Schema.Number }),
])

/** Which of the page's menus is open, and where. */
const OpenMenu = Schema.Struct({
  target: Schema.Literals(["more", "mode", "style", "insert"]),
  x: Schema.Number,
  y: Schema.Number,
  n: Schema.Number,
})
type OpenMenu = typeof OpenMenu.Type

export const DocPageMessage = UiSchema.TaggedEnum({
  SucceededReadDoc: { doc: DocRead },
  FailedReadDoc: { status: Schema.Number, reason: Schema.String },
  // The live editor's reports.
  OutlineChanged: {
    headings: Schema.Array(Schema.Struct({ level: Schema.Number, text: Schema.String })),
    ownTitle: Schema.Boolean,
  },
  WentLive: { level: Schema.String },
  WentOffline: {},
  LostDoc: {},
  RefusedChange: { reason: Schema.String },
  ChangedPeople: { names: Schema.Array(Schema.String) },
  ChangedBlock: { block: Block },
  // The rich page: its menus, its outline, its toolbar.
  OpenedMenu: { target: OpenMenu.fields.target, x: Schema.Number, y: Schema.Number },
  ChoseMenuItem: { target: OpenMenu.fields.target, id: Schema.String },
  ClosedMenu: {},
  ToggledOutline: {},
  ClickedHeading: { n: Schema.Number },
  ClickedTool: { action: Action },
  TypedLink: { text: Schema.String },
  SavedLink: {},
  CancelledLink: {},
  SetSharing: { open: Schema.Boolean },
  // History.
  ClickedHistory: {},
  SucceededReadHistory: { items: Schema.Array(DocHistoryItem) },
  FailedReadHistory: { reason: Schema.String },
  ClickedViewHistory: { n: Schema.Number },
  SucceededReadPast: { n: Schema.Number, text: Schema.String },
  FailedReadPast: { reason: Schema.String },
  ClickedViewLatest: {},
  ClickedRestore: { n: Schema.Number },
  SucceededRestoreDoc: { doc: DocRead },
  FailedRestoreDoc: { reason: Schema.String },
  // Rename, archive, delete.
  StartedRename: {},
  TypedTitle: { text: Schema.String },
  TypedPaperTitle: { text: Schema.String },
  SavedTitle: { enter: Schema.Boolean },
  CancelledRename: {},
  SucceededRenameDoc: { doc: DocRead },
  FailedRenameDoc: { reason: Schema.String },
  SucceededArchiveDoc: { doc: DocRead },
  FailedArchiveDoc: { reason: Schema.String },
  ClickedCancelDelete: {},
  ClickedConfirmDelete: {},
  SucceededDeleteDoc: {},
  FailedDeleteDoc: { reason: Schema.String },
})
type DocPageMessage = typeof DocPageMessage.Type

export const DocPageEvents = UiSchema.TaggedEnum({
  /** A line for the shell's notice at the foot. */
  Noticed: { text: Schema.String },
})

export const ReadOneDoc = Command.make(
  "docs/ReadOneDoc",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const got = await readDoc(id)
      return got.ok
        ? DocPageMessage.SucceededReadDoc({ doc: got.value })
        : DocPageMessage.FailedReadDoc({ status: got.status, reason: got.reason })
    }),
)

const ReadHistory = Command.make("docs/ReadHistory", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const got = await docHistory(id)
    return got.ok
      ? DocPageMessage.SucceededReadHistory({ items: [...got.value].reverse() })
      : DocPageMessage.FailedReadHistory({ reason: got.reason })
  }),
)

const ReadPast = Command.make(
  "docs/ReadPast",
  { args: { id: Schema.String, n: Schema.Number } },
  ({ id, n }) =>
    Effect.promise(async () => {
      const got = await readDoc(id, n)
      return got.ok
        ? DocPageMessage.SucceededReadPast({ n, text: got.value.text ?? "" })
        : DocPageMessage.FailedReadPast({ reason: got.reason })
    }),
)

const RestorePast = Command.make(
  "docs/RestorePast",
  { args: { id: Schema.String, n: Schema.Number } },
  ({ id, n }) =>
    Effect.promise(async () => {
      const got = await restoreDoc(id, n)
      return got.ok
        ? DocPageMessage.SucceededRestoreDoc({ doc: got.value })
        : DocPageMessage.FailedRestoreDoc({ reason: got.reason })
    }),
)

export const RenameOneDoc = Command.make(
  "docs/RenameOneDoc",
  { args: { id: Schema.String, title: Schema.String } },
  ({ id, title }) =>
    Effect.promise(async () => {
      const got = await renameDoc(id, title)
      if (!got.ok) return DocPageMessage.FailedRenameDoc({ reason: got.reason })
      docsChanged()
      return DocPageMessage.SucceededRenameDoc({ doc: got.value })
    }),
)

export const ArchiveOneDoc = Command.make(
  "docs/ArchiveOneDoc",
  { args: { id: Schema.String, archived: Schema.Boolean } },
  ({ id, archived }) =>
    Effect.promise(async () => {
      const got = archived ? await archiveDoc(id) : await unarchiveDoc(id)
      if (!got.ok) return DocPageMessage.FailedArchiveDoc({ reason: got.reason })
      docsChanged()
      return DocPageMessage.SucceededArchiveDoc({ doc: got.value })
    }),
)

const DeleteOneDoc = Command.make("docs/DeleteOneDoc", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const got = await deleteDoc(id)
    if (!got.ok) return DocPageMessage.FailedDeleteDoc({ reason: got.reason })
    docsChanged()
    return DocPageMessage.SucceededDeleteDoc()
  }),
)

/** Has the Doc's rich editor do a toolbar's or the outline's action. */
export const RunRichAction = Command.make(
  "docs/RunRichAction",
  { args: { id: Schema.String, action: Action } },
  ({ id, action }) => Effect.sync(() => runRich(id, action as RichAction)),
)

const DocPageModel = Schema.Struct({
  doc: Schema.NullOr(DocRead),
  missing: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  headings: Schema.Array(Schema.Struct({ level: Schema.Number, text: Schema.String })),
  ownTitle: Schema.Boolean,
  live: Schema.Literals(["connecting", "live", "offline"]),
  liveLevel: Schema.NullOr(Schema.String),
  people: Schema.Array(Schema.String),
  /** Editing or Viewing (rich text, for who may edit). */
  editing: Schema.Boolean,
  outline: Schema.Boolean,
  menu: Schema.NullOr(OpenMenu),
  menus: Schema.Number,
  block: Block,
  /** The toolbar's link field, while it is open. */
  link: Schema.NullOr(Schema.String),
  history: Schema.NullOr(Schema.Array(DocHistoryItem)),
  historyOpen: Schema.Boolean,
  sharing: Schema.Boolean,
  /** A past snapshot or version shown in place of the newest. */
  viewing: Schema.NullOr(Schema.Number),
  /** A Doc's past snapshot's text, while it is shown. */
  pastText: Schema.NullOr(Schema.String),
  renaming: Schema.NullOr(Schema.String),
  paperDraft: Schema.NullOr(Schema.String),
  deleting: Schema.Boolean,
  busy: Schema.Boolean,
})
type DocPageModel = typeof DocPageModel.Type

const rank = (level: string | undefined | null) => ["view", "edit", "manage"].indexOf(level ?? "")

export const DocPage = Html.component({
  name: "DocPage",
  props: Schema.Struct({ id: Schema.String, narrow: Schema.Boolean, now: Schema.Number }),
  model: DocPageModel,
  message: DocPageMessage,
  events: DocPageEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      doc: null,
      missing: false,
      error: null,
      headings: [],
      ownTitle: false,
      live: "connecting",
      liveLevel: null,
      people: [],
      editing: true,
      outline: false,
      menu: null,
      menus: 0,
      block: "paragraph",
      link: null,
      history: null,
      historyOpen: false,
      sharing: false,
      viewing: null,
      pastText: null,
      renaming: null,
      paperDraft: null,
      deleting: false,
      busy: false,
    }).run(ReadOneDoc.make({ id: $.props.id })),
  // The socket carries body edits only. Refresh metadata without replacing
  // the live outline or a title someone is typing.
  subscriptions: ({ props }) => [
    Subscription.make("title", props.id, (id) =>
      Stream.merge(docsChanges, Stream.tick("30 seconds").pipe(Stream.drop(1))).pipe(
        Stream.filter(() => !document.hidden),
        Stream.mapEffect(() => Effect.promise(() => readDoc(id))),
        Stream.filter((got) => got.ok),
        Stream.map((got) => DocPageMessage.SucceededRenameDoc({ doc: got.value })),
      ),
    ),
  ],
  update: {
    SucceededReadDoc: ($, { doc }) =>
      $.evolve({ doc, ownTitle: /^#\s+/.test(doc.text), error: null }),
    FailedReadDoc: ($, { status, reason }) =>
      status === 404 ? $.evolve({ missing: true }) : $.evolve({ error: reason }),
    OutlineChanged: ($, { headings, ownTitle }) => $.evolve({ headings, ownTitle }),
    SetSharing: ($, { open }) => $.evolve({ sharing: open }),
    WentLive: ($, { level }) =>
      $.evolve({ live: "live", liveLevel: level, sharing: level === "manage" && $.model.sharing }),
    WentOffline: ($) => $.evolve({ live: "offline" }),
    LostDoc: ($) => $.evolve({ missing: true }),
    RefusedChange: ($, { reason }) => $.evolve({ error: reason }),
    ChangedPeople: ($, { names }) => $.evolve({ people: names }),
    ChangedBlock: ($, { block }) => $.evolve({ block }),
    OpenedMenu: ($, { target, x, y }) =>
      $.evolve({ menu: { target, x, y, n: $.model.menus + 1 }, menus: $.model.menus + 1 }),
    ClosedMenu: ($) => $.evolve({ menu: null }),
    ChoseMenuItem: ($, { target, id }) => {
      const closed = $.evolve({ menu: null })
      const tool = (action: typeof Action.Type) =>
        closed.run(RunRichAction.make({ id: $.props.id, action }).pipe(Command.asNoop))
      switch (target) {
        case "mode":
          return closed.evolve({ editing: id === "editing" })
        case "style":
          return tool({ _tag: "Block", block: id as Block })
        case "insert":
          return id === "link"
            ? closed.evolve({ link: "" })
            : id === "bullets"
              ? tool({ _tag: "Bullets" })
              : id === "numbers"
                ? tool({ _tag: "Numbers" })
                : tool({ _tag: "Divider" })
        case "more":
          switch (id) {
            case "history":
              return $.model.historyOpen
                ? closed.evolve({ historyOpen: false, viewing: null, pastText: null })
                : closed.evolve({ historyOpen: true }).run(ReadHistory.make({ id: $.props.id }))
            case "archive":
            case "unarchive":
              return $.model.busy
                ? closed
                : closed
                    .evolve({ busy: true, error: null })
                    .run(ArchiveOneDoc.make({ id: $.props.id, archived: id === "archive" }))
            case "delete":
              return closed.evolve({ deleting: true })
          }
          return closed
      }
    },
    ToggledOutline: ($) => $.evolve({ outline: !$.model.outline }),
    ClickedHeading: ($, { n }) =>
      $.evolve({ outline: !$.props.narrow }).run(
        RunRichAction.make({ id: $.props.id, action: { _tag: "Heading", n } }).pipe(Command.asNoop),
      ),
    ClickedTool: ($, { action }) =>
      $.run(RunRichAction.make({ id: $.props.id, action }).pipe(Command.asNoop)),
    TypedLink: ($, { text }) => $.evolve({ link: text }),
    SavedLink: ($) =>
      $.model.link === null
        ? $.model
        : $.evolve({ link: null }).run(
            RunRichAction.make({
              id: $.props.id,
              action: { _tag: "Link", href: $.model.link },
            }).pipe(Command.asNoop),
          ),
    CancelledLink: ($) => $.evolve({ link: null }),
    ClickedHistory: ($) =>
      $.model.historyOpen
        ? $.evolve({ historyOpen: false, viewing: null, pastText: null })
        : $.evolve({ historyOpen: true }).run(ReadHistory.make({ id: $.props.id })),
    SucceededReadHistory: ($, { items }) => $.evolve({ history: items }),
    FailedReadHistory: ($, { reason }) => $.evolve({ error: reason }),
    ClickedViewHistory: ($, { n }) =>
      $.evolve({ viewing: n, pastText: null }).run(ReadPast.make({ id: $.props.id, n })),
    SucceededReadPast: ($, { n, text }) =>
      $.model.viewing === n ? $.evolve({ pastText: text }) : $.model,
    FailedReadPast: ($, { reason }) => $.evolve({ viewing: null, error: reason }),
    ClickedViewLatest: ($) => $.evolve({ viewing: null, pastText: null }),
    ClickedRestore: ($, { n }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(RestorePast.make({ id: $.props.id, n })),
    SucceededRestoreDoc: ($, { doc }) =>
      $.evolve({ doc, busy: false, viewing: null, pastText: null })
        .run(ReadHistory.make({ id: $.props.id }))
        .emit(
          DocPageEvents.Noticed({
            text: "Restored.",
          }),
        ),
    FailedRestoreDoc: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    StartedRename: ($) =>
      rank($.model.liveLevel ?? $.model.doc?.level) >= rank("manage")
        ? $.evolve({ renaming: $.model.doc?.title ?? "" })
        : $.model,
    TypedTitle: ($, { text }) => $.evolve({ renaming: text }),
    TypedPaperTitle: ($, { text }) => $.evolve({ paperDraft: text }),
    SavedTitle: ($, { enter }) => {
      const draft = $.model.paperDraft ?? $.model.renaming
      const title = draft?.trim() || "Untitled doc"
      const done = $.evolve({ renaming: null, paperDraft: null })
      if (rank($.model.liveLevel ?? $.model.doc?.level) < rank("manage")) return done
      const saved =
        draft === null || title === $.model.doc?.title
          ? done
          : done.run(RenameOneDoc.make({ id: $.props.id, title }))
      return enter
        ? saved.run(
            RunRichAction.make({ id: $.props.id, action: { _tag: "Focus" } }).pipe(Command.asNoop),
          )
        : saved
    },
    CancelledRename: ($) => $.evolve({ renaming: null, paperDraft: null }),
    SucceededRenameDoc: ($, { doc }) =>
      $.evolve({
        doc: (was) =>
          was === null || was.updatedAt > doc.updatedAt
            ? was
            : { ...was, title: doc.title, updatedAt: doc.updatedAt },
      }),
    FailedRenameDoc: ($, { reason }) => $.evolve({ error: reason }),
    SucceededArchiveDoc: ($, { doc }) =>
      $.evolve({
        busy: false,
        doc: (was) => (was === null ? doc : { ...was, archived: doc.archived === true }),
      }).emit(
        DocPageEvents.Noticed({
          text: doc.archived === true ? `Archived ${doc.title}.` : `Unarchived ${doc.title}.`,
        }),
      ),
    FailedArchiveDoc: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedCancelDelete: ($) => $.evolve({ deleting: false }),
    ClickedConfirmDelete: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(DeleteOneDoc.make({ id: $.props.id })),
    SucceededDeleteDoc: ($) =>
      $.evolve({ busy: false, deleting: false })
        .run(Router.push(AppRoute, docsRoute).pipe(Command.asNoop))
        .emit(DocPageEvents.Noticed({ text: `Deleted ${$.model.doc?.title ?? "the doc"}.` })),
    FailedDeleteDoc: ($, { reason }) => $.evolve({ busy: false, deleting: false, error: reason }),
  },
  view: (h, model) => {
    const { id, narrow, now } = h.props
    const doc = model.doc
    if (model.missing) {
      return h.div
        .class("view ground flex min-h-full flex-col p-6 max-md:p-3")
        .children(
          h.div
            .class(
              "gone flex max-w-field flex-col items-start gap-3 rounded-surface border border-line bg-plate p-6",
            )
            .children(
              h.h1.class("view-title text-22 font-medium text-strong").children("This doc is gone"),
              h.p.class("text-13 text-muted").children("It was deleted or the link is old."),
              ButtonLink(h, href(docsRoute), { label: "All docs" }),
            ),
        )
    }
    if (doc === null) {
      return h.div
        .class("view ground flex min-h-full flex-col p-6")
        .children(h.p.class("text-13 text-muted").children(model.error ?? "Loading…"))
    }
    const level = model.liveLevel ?? doc.level
    const mayEdit = rank(level) >= rank("edit")
    const mayManage = rank(level) >= rank("manage")
    const meta = [
      level === "view" ? "view only" : "",
      ...(model.live === "offline" ? ["Reconnecting…"] : []),
      ...(model.people.length > 0 ? [`with ${model.people.join(", ")}`] : []),
    ].filter((one) => one !== "")

    const historyPanel = model.historyOpen
      ? h.aside
          .class(
            "doc-history flex w-history flex-none flex-col overflow-y-auto border-l border-line bg-plate max-md:w-full max-md:max-h-history",
          )
          .attr("aria-label", "History")
          .children(
            h.div
              .class("flex h-bar flex-none items-center gap-2 border-b border-line px-3")
              .children(
                h.h2.class("flex-1 text-13 font-medium text-strong").children("Snapshots"),
                model.viewing !== null &&
                  Button(h, { kind: "quiet", label: "Newest" }).on(
                    "click",
                    DocPageMessage.ClickedViewLatest(),
                  ),
              ),
            model.history === null
              ? h.p.class("p-3 text-12 text-muted").children("Loading…")
              : h.ul.class("flex flex-col").children(
                  model.history.map((item) =>
                    h.li
                      .key(String(item.n))
                      .class(
                        "doc-history-item flex flex-col gap-1 border-b border-line px-3 py-2",
                        model.viewing === item.n && "bg-here",
                      )
                      .children(
                        h.div
                          .class("flex items-center gap-2 text-12")
                          .children(
                            h.span.class("font-mono text-strong").children(`#${item.n}`),
                            h.span
                              .class("min-w-0 flex-1 truncate-1 text-muted")
                              .children(
                                [item.by ?? "", item.reason ?? ""]
                                  .filter((one) => one !== "")
                                  .join(" · "),
                              ),
                            h.span
                              .class("font-mono text-11 text-muted")
                              .children(ago(now, Date.parse(item.at))),
                          ),
                        h.div.class("flex items-center gap-2").children(
                          Button(h, { kind: "link", label: "View" }).on(
                            "click",
                            DocPageMessage.ClickedViewHistory({ n: item.n }),
                          ),
                          mayManage &&
                            Button(h, { kind: "link", label: "Restore" })
                              .disabled(model.busy)
                              .on("click", DocPageMessage.ClickedRestore({ n: item.n })),
                        ),
                      ),
                  ),
                ),
          )
      : false

    /** A past snapshot's Markdown, on the paper, read only. */
    const preview = (text: string) =>
      text.trim() === ""
        ? h.p.class("text-14 text-muted").children("Nothing here.")
        : h.div.class("doc-type").children(Prose(h, text, { image: () => null }))

    const created = Date.parse(doc.createdAt)
    const byline = [
      Number.isNaN(created)
        ? ""
        : new Date(created).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          }),
      doc.createdBy === "owner" ? "You" : doc.createdBy,
    ]
      .filter((one) => one !== "")
      .join(" · ")
    const ownTitle = model.ownTitle
    const editing = mayEdit && model.editing
    const headings = model.headings

    const menuButton = (
      target: OpenMenu["target"],
      options: { label: string; icon?: Parameters<typeof Icon>[1]; text?: string; hook: string },
    ) =>
      h.button
        .class(
          options.hook,
          "doc-tool inline-flex h-control flex-none cursor-pointer items-center gap-1 rounded-control px-2 text-13 hover:bg-hover hover:text-strong",
          target === "mode" ? "text-muted" : "text-ink",
          model.menu?.target === target && "bg-here text-strong",
        )
        .attr("type", "button")
        .attr("aria-label", options.label)
        .attr("aria-haspopup", "menu")
        .attr("title", options.label)
        .on("click", ({ x, y }) => DocPageMessage.OpenedMenu({ target, x, y }))
        .children(
          options.icon !== undefined && Icon(h, options.icon),
          options.text !== undefined && h.span.children(options.text),
          options.text !== undefined &&
            h.span
              .class("doc-caret grid rotate-90 place-items-center text-muted")
              .attr("aria-hidden", "true")
              .children(Icon(h, "chevron")),
        )

    const toolButton = (
      label: string,
      icon: Parameters<typeof Icon>[1],
      action: typeof Action.Type,
      hook: string,
    ) =>
      h.button
        .class(
          hook,
          "doc-tool grid size-control flex-none cursor-pointer place-items-center rounded-control text-ink hover:bg-hover hover:text-strong",
        )
        .attr("type", "button")
        .attr("aria-label", label)
        .attr("title", label)
        .on("click", DocPageMessage.ClickedTool({ action }))
        .children(Icon(h, icon))

    const toolbar = () =>
      h.div
        .class("doc-toolbar absolute inset-x-0 z-10 mx-auto flex w-fit max-w-full justify-center")
        .attr("role", "toolbar")
        .attr("aria-label", "Formatting")
        .children(
          h.div
            .class(
              "doc-pill flex max-w-full items-center gap-1 rounded-full border border-line p-1",
            )
            .children(
              model.link !== null
                ? [
                    h.input
                      .class(fieldClass("doc-link-field min-w-0 w-link"))
                      .attr("type", "url")
                      .attr("aria-label", "Link address")
                      .attr("placeholder", "https://")
                      .value(model.link)
                      .onMount(FocusAndSelect())
                      .on("input", ({ value }) => DocPageMessage.TypedLink({ text: value }))
                      .on("keydown", ({ key }) =>
                        key === "Enter"
                          ? DocPageMessage.SavedLink()
                          : key === "Escape"
                            ? DocPageMessage.CancelledLink()
                            : undefined,
                      ),
                    Button(h, { kind: "quiet", label: "Link", hook: "doc-link-save" }).on(
                      "click",
                      DocPageMessage.SavedLink(),
                    ),
                    Button(h, { kind: "quiet", label: "Cancel" }).on(
                      "click",
                      DocPageMessage.CancelledLink(),
                    ),
                  ]
                : [
                    menuButton("style", {
                      label: "Text style",
                      icon: "text-style",
                      hook: "doc-style",
                    }),
                    toolButton("Insert a table", "table", { _tag: "Table" }, "doc-table"),
                    toolButton("Checklist", "checklist", { _tag: "Checklist" }, "doc-checklist"),
                    menuButton("insert", {
                      label: "More formatting",
                      icon: "more",
                      hook: "doc-insert",
                    }),
                  ],
            ),
        )

    const outline = () =>
      model.outline &&
      h.nav
        .class(
          "doc-outline absolute left-4 top-8 mt-2 z-20 flex max-h-outline w-outline flex-col overflow-y-auto rounded-surface border border-faint bg-surface-deep py-2 shadow-float max-md:left-3",
        )
        .attr("aria-label", "Outline")
        .children(
          headings.length === 0
            ? h.p.class("px-3 py-1 text-12 text-muted").children("No headings yet.")
            : headings.map((heading, n) =>
                h.button
                  .key(`h${n}`)
                  .class(
                    "doc-outline-item truncate-1 cursor-pointer px-3 py-1 text-left text-13 text-ink hover:bg-hover hover:text-strong",
                    heading.level === 2 && "pl-6",
                    heading.level >= 3 && "pl-8 text-muted",
                  )
                  .attr("type", "button")
                  .attr("title", heading.text)
                  .on("click", DocPageMessage.ClickedHeading({ n }))
                  .children(heading.text),
              ),
        )

    const menus = () => {
      const menu = model.menu
      if (menu === null) return false
      const items: ReadonlyArray<MenuItem> =
        menu.target === "mode"
          ? [
              { id: "editing", label: "Editing", danger: false, checked: model.editing },
              { id: "viewing", label: "Viewing", danger: false, checked: !model.editing },
            ]
          : menu.target === "style"
            ? (
                [
                  ["paragraph", "Paragraph"],
                  ["h1", "Heading 1"],
                  ["h2", "Heading 2"],
                  ["h3", "Heading 3"],
                  ["quote", "Quote"],
                  ["code", "Code block"],
                ] as const
              ).map(([id, label]) => ({ id, label, danger: false, checked: model.block === id }))
            : menu.target === "insert"
              ? [
                  { id: "bullets", label: "Bulleted list", danger: false },
                  { id: "numbers", label: "Numbered list", danger: false },
                  { id: "divider", label: "Divider", danger: false },
                  { id: "link", label: "Link…", danger: false },
                ]
              : [
                  {
                    id: "history",
                    label: model.historyOpen ? "Hide history" : "History",
                    danger: false,
                  },
                  ...(mayManage
                    ? [
                        doc.archived === true
                          ? { id: "unarchive", label: "Unarchive", danger: false, apart: true }
                          : { id: "archive", label: "Archive", danger: false, apart: true },
                        { id: "delete", label: "Delete…", danger: true, apart: true },
                      ]
                    : []),
                ]
      return RowMenu(h, {
        key: `doc-menu-${menu.n}`,
        x: menu.x,
        y: menu.y,
        label:
          menu.target === "mode"
            ? "Mode"
            : menu.target === "style"
              ? "Text style"
              : menu.target === "insert"
                ? "More formatting"
                : "Doc",
        items,
        onChose: (id) => DocPageMessage.ChoseMenuItem({ target: menu.target, id }),
        onDismissed: DocPageMessage.ClosedMenu(),
      })
    }

    const paperTitle = (editable: boolean) => [
      editable
        ? h.input
            .class("doc-title block w-full bg-transparent")
            .attr("aria-label", "Document title")
            .attr("maxlength", "200")
            .value(model.paperDraft ?? doc.title)
            .on("input", ({ value }) => DocPageMessage.TypedPaperTitle({ text: value }))
            .on("keydown", ({ key, composing }) => {
              if (composing) return undefined
              if (key === "Enter") return DocPageMessage.SavedTitle({ enter: true })
              if (key === "Escape") return DocPageMessage.CancelledRename()
              return undefined
            })
            .on("blur", () => DocPageMessage.SavedTitle({ enter: false }))
        : h.h1.class("doc-title").children(doc.title),
      h.p.class("doc-byline").children(byline),
    ]

    const snapshot = () => {
      if (model.viewing === null) return false
      return h.div
        .class("doc-scroll min-h-0 min-w-0 flex-1 overflow-y-auto px-6 max-md:px-0")
        .children(
          h.p
            .class("doc-note mx-auto flex max-w-doc items-center px-4 pt-4 text-12 text-muted")
            .children(`Snapshot #${model.viewing}, read only.`),
          h.article
            .class("doc-paper")
            .children(
              model.pastText === null
                ? h.p.class("text-14 text-muted").children("Loading…")
                : [
                    ...(!/^#\s+/.test(model.pastText) ? paperTitle(false) : []),
                    preview(model.pastText),
                  ],
            ),
        )
    }
    // Keep the replica and its offline edits alive while reading a snapshot.
    const docBody = () => {
      const scroll = h.div
        .class(
          "doc-scroll relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto",
          editing && "doc-scroll-editing",
        )
        .children(
          h.div
            .class(
              "doc-tools mx-auto flex w-full max-w-doc flex-none items-center justify-between px-2 pt-3",
            )
            .children(
              h.button
                .class(
                  "doc-outline-toggle grid size-control cursor-pointer place-items-center rounded-control text-muted hover:bg-hover hover:text-strong",
                  model.outline && "bg-here text-strong",
                )
                .attr("type", "button")
                .attr("aria-label", "Outline")
                .attr("aria-pressed", model.outline ? "true" : "false")
                .attr("title", "Outline")
                .on("click", DocPageMessage.ToggledOutline())
                .children(Icon(h, "outline")),
              mayEdit
                ? menuButton("mode", {
                    label: model.editing ? "Editing" : "Viewing",
                    icon: model.editing ? "pen" : "eye",
                    text: model.editing ? "Editing" : "Viewing",
                    hook: "doc-mode",
                  })
                : h.span
                    .class("doc-viewing inline-flex items-center gap-1 px-2 text-13 text-muted")
                    .children(Icon(h, "eye"), "Viewing"),
            ),
          outline(),
          h.article.class("doc-paper flex-none", editing && "doc-paper-editing").children(
            !ownTitle && paperTitle(editing && mayManage),
            h.div
              .key(id)
              .class("doc-rich min-w-0")
              .onMount(
                RichDoc({
                  id,
                  editable: editing,
                  byline: ownTitle ? byline : "",
                  placeholder: mayEdit ? "Write something, or type # for a heading" : "",
                }).pipe(Mount.map(editorMessage)),
              ),
          ),
          editing &&
            h.div
              .class("doc-end flex-auto cursor-text")
              .attr("aria-hidden", "true")
              .on("click", DocPageMessage.ClickedTool({ action: { _tag: "FocusEnd" } })),
        )
      return h.div
        .key("live")
        .class(
          "doc-pane relative min-h-0 min-w-0 flex-1 flex-col",
          model.viewing === null ? "flex" : "hidden",
        )
        .children(scroll, editing && toolbar())
    }

    return h.div
      .class("view view-doc flex h-full min-h-0 flex-col")
      .attr("data-landing", `doc:${id}`)
      .children(
        HeaderBar(h, {
          hook: "doc-bar",
          title: h.span
            .class("flex min-w-0 items-center gap-2")
            .children(
              h.span
                .class("grid size-4 flex-none place-items-center text-muted")
                .attr("aria-hidden", "true")
                .children(Icon(h, "file")),
              h.span.class("min-w-0 truncate-1").children(doc.title),
            ),
          titleText: doc.title,
          meta,
          back: narrow ? { href: href(docsRoute), label: "Library" } : null,
          ...(mayManage
            ? {
                rename: {
                  start: DocPageMessage.StartedRename(),
                  editing:
                    model.renaming === null
                      ? null
                      : {
                          draft: model.renaming,
                          typed: (text: string) => DocPageMessage.TypedTitle({ text }),
                          save: DocPageMessage.SavedTitle({ enter: false }),
                          cancel: DocPageMessage.CancelledRename(),
                        },
                },
              }
            : {}),
          controls: model.deleting
            ? [
                Button(h, { kind: "quiet", label: "Keep" }).on(
                  "click",
                  DocPageMessage.ClickedCancelDelete(),
                ),
                Button(h, {
                  kind: "danger",
                  label: model.busy ? "Deleting…" : "Delete",
                  pending: model.busy,
                  hook: "doc-delete-confirm",
                }).on("click", DocPageMessage.ClickedConfirmDelete()),
              ]
            : [
                mayManage &&
                  Button(h, { label: "Share" })
                    .attr("id", docShareTrigger(id))
                    .attr("aria-haspopup", "dialog")
                    .on("click", DocPageMessage.SetSharing({ open: true })),
                Button(h, {
                  kind: "icon",
                  icon: "history",
                  ariaLabel: "History",
                  pressed: model.historyOpen,
                  hook: "doc-history-toggle",
                })
                  .attr("title", "History")
                  .on("click", DocPageMessage.ClickedHistory()),
                Button(h, {
                  kind: "icon",
                  icon: "more",
                  ariaLabel: "More for this doc",
                  hook: "doc-more",
                })
                  .attr("aria-haspopup", "menu")
                  .attr("title", "More")
                  .on("click", ({ x, y }) => DocPageMessage.OpenedMenu({ target: "more", x, y })),
              ],
        }),
        model.error !== null &&
          h.p
            .class(
              "doc-error flex-none border-b border-line bg-plate px-page py-2 text-12 text-bad",
            )
            .attr("role", "alert")
            .children(model.error),
        level === "view" &&
          model.error === null &&
          h.p
            .class("flex-none border-b border-line bg-plate px-page py-2 text-12 text-muted")
            .children(
              "This server provides read-only access. To edit, open the doc on the primary Throne server.",
            ),
        doc.archived === true &&
          h.p
            .class(
              "doc-archived flex-none border-b border-line bg-plate px-page py-2 text-12 text-muted",
            )
            .children(`This doc is archived.${mayManage ? " Unarchive it from More." : ""}`),
        h.div
          .class("doc-body flex min-h-0 flex-1 max-md:flex-col")
          .children(docBody(), snapshot(), historyPanel),
        menus(),
        mayManage &&
          model.sharing &&
          ShareDialog(h, {
            key: id,
            props: { id, title: doc.title, mode: "modal" },
            onEmit: { Closed: () => DocPageMessage.SetSharing({ open: false }) },
          }),
      )
  },
})

const editorMessage = (event: RichEditorEvent): DocPageMessage => {
  switch (event._tag) {
    case "Outline":
      return DocPageMessage.OutlineChanged({ headings: event.headings, ownTitle: event.ownTitle })
    case "Live":
      return DocPageMessage.WentLive({ level: event.level })
    case "Offline":
      return DocPageMessage.WentOffline()
    case "Gone":
      return DocPageMessage.LostDoc()
    case "Refused":
      return DocPageMessage.RefusedChange({ reason: event.reason })
    case "People":
      return DocPageMessage.ChangedPeople({ names: event.names })
    case "Block":
      return DocPageMessage.ChangedBlock({ block: event.block })
  }
}
