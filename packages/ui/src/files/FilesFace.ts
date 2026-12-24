// A page's Files tab: a folder's tree, read a level at a time, and the
// file picked from it, shown (text with its lines, Markdown read, a picture)
// and edited in place. As in today's throne, a save goes over the version the
// file was read at (a newer copy on disk is never overwritten), and a file an
// agent opens (open_file) never replaces edits not yet saved: the person is
// asked first. The folder is on the agent's machine, through throne's files API.
// The tree starts at the agent's folder; the person can go up from it, or type
// a path (~ is the home folder there) to go to a folder or open a file. A
// folder's right click shows that folder in the tree; a file's opens or
// downloads it.
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { Icon } from "../icons.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Failed, Loading, Skeleton } from "../ui/Loading.ts"
import { Prose } from "../ui/Prose.ts"
import { relativeTo } from "../ui/proseHtml.ts"
import { RowMenu } from "../shell/Menu.ts"
import { highlightLines } from "./highlight.ts"

export const FileEntry = Schema.Struct({
  name: Schema.String,
  dir: Schema.Boolean,
  link: Schema.Boolean,
  ignored: Schema.Boolean,
})
export type FileEntry = typeof FileEntry.Type

export const FileContent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("text"),
    path: Schema.String,
    text: Schema.String,
    version: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("media"),
    path: Schema.String,
    media: Schema.Literals(["image", "video", "audio", "pdf"]),
    mediaType: Schema.String,
    size: Schema.Number,
    version: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("binary"),
    path: Schema.String,
    size: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({ kind: Schema.Literal("missing"), path: Schema.String }),
])
export type FileContent = typeof FileContent.Type

/** A file someone asked to show (open_file): its sequence number tells a new ask from the last. */
export const OpenAsk = Schema.Struct({
  seq: Schema.Number,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
})

const FilesFaceProps = Schema.Struct({
  /** The machine the folder is on; null for throne's own. */
  host: Schema.NullOr(Schema.String),
  /** The folder the tree starts at: the agent's working folder. */
  root: Schema.String,
  request: Schema.NullOr(OpenAsk),
  /** Files are shown, never edited. */
  readOnly: Schema.optionalKey(Schema.Boolean),
  /** What the button back to `root` is called; the agent's folder unless said. */
  rootName: Schema.optionalKey(Schema.String),
})

const Listing = Schema.Union([
  Schema.Struct({ state: Schema.Literal("loading") }),
  Schema.Struct({ state: Schema.Literal("ok"), entries: Schema.Array(FileEntry) }),
  Schema.Struct({ state: Schema.Literal("error"), reason: Schema.String }),
])

const Opened = Schema.Struct({
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  content: Schema.NullOr(FileContent),
  error: Schema.NullOr(Schema.String),
})

const FilesFaceModel = Schema.Struct({
  /** The agent's folder: where the tree starts, and where "back to the agent's folder" goes. */
  home: Schema.String,
  /** The folder the tree shows now. */
  root: Schema.String,
  /** The path being typed; null while the box shows the tree's folder. */
  goDraft: Schema.NullOr(Schema.String),
  going: Schema.Boolean,
  goError: Schema.NullOr(Schema.String),
  listings: Schema.Record(Schema.String, Listing),
  expanded: Schema.Record(Schema.String, Schema.Boolean),
  open: Schema.NullOr(Opened),
  /** The text being edited; null while it is only shown. */
  draft: Schema.NullOr(Schema.String),
  saving: Schema.Boolean,
  saveError: Schema.NullOr(Schema.String),
  /** The file changed on disk since it was read: the save was refused. */
  conflict: Schema.Boolean,
  /** A file asked to open while edits were unsaved: it waits for the person's word. */
  waiting: Schema.NullOr(
    Schema.Struct({ path: Schema.String, line: Schema.NullOr(Schema.Number) }),
  ),
  /** Markdown shown as its source rather than read. */
  source: Schema.Boolean,
  /** A row's right-click menu, where it was opened; `n` counts openings. */
  menu: Schema.NullOr(
    Schema.Struct({
      path: Schema.String,
      dir: Schema.Boolean,
      x: Schema.Number,
      y: Schema.Number,
      n: Schema.Number,
    }),
  ),
  /** The last open ask taken, so one is taken once. */
  seenSeq: Schema.Number,
})
type FilesFaceModel = typeof FilesFaceModel.Type

export const FilesFaceMessage = UiSchema.TaggedEnum({
  SetRoot: { root: Schema.String },
  TypedGo: { value: Schema.String },
  SubmittedGo: {},
  PressedGoEscape: {},
  Found: { path: Schema.String, kind: Schema.Literals(["dir", "file", "none"]) },
  FailedFind: { reason: Schema.String },
  ClickedUp: {},
  OpenedMenu: { path: Schema.String, dir: Schema.Boolean, x: Schema.Number, y: Schema.Number },
  ClosedMenu: {},
  ChoseMenu: { value: Schema.String },
  ClickedHome: {},
  ToggledDir: { path: Schema.String },
  ListedDir: { path: Schema.String, entries: Schema.Array(FileEntry) },
  FailedListDir: { path: Schema.String, reason: Schema.String },
  RetriedDir: { path: Schema.String },
  ClickedFile: { path: Schema.String },
  AskedOpen: { seq: Schema.Number, path: Schema.String, line: Schema.NullOr(Schema.Number) },
  ReadFile: { content: FileContent },
  FailedRead: { path: Schema.String, reason: Schema.String },
  ClickedBack: {},
  ClickedEdit: {},
  TypedDraft: { value: Schema.String },
  ClickedSave: {},
  Saved: { version: Schema.String },
  FailedSave: { reason: Schema.String, conflict: Schema.Boolean },
  ClickedDiscard: {},
  ClickedReload: {},
  ClickedSaveThenOpen: {},
  ClickedDiscardThenOpen: {},
  ClickedKeepEditing: {},
  ToggledSource: {},
  PressedKey: { key: Schema.String, meta: Schema.Boolean },
  /** A picture clicked: the shell shows it full size. */
  ClickedImage: { src: Schema.String },
})
const M = FilesFaceMessage

export const FilesFaceEvents = UiSchema.TaggedEnum({
  /** A picture to show full size. */
  OpenedImage: { src: Schema.String },
  /** The person opened a file, or went back to the tree (null): what the page keeps. */
  Showed: { path: Schema.NullOr(Schema.String) },
})

const decodeList = Schema.decodeUnknownSync(
  Schema.Struct({ path: Schema.String, entries: Schema.Array(FileEntry) }),
)
const decodeContent = Schema.decodeUnknownSync(FileContent)
const decodeSaved = Schema.decodeUnknownSync(Schema.Struct({ version: Schema.String }))
const decodeFound = Schema.decodeUnknownSync(
  Schema.Struct({ path: Schema.String, kind: Schema.Literals(["dir", "file", "none"]) }),
)

const query = (host: string | null, path: string) =>
  `path=${encodeURIComponent(path)}${host === null ? "" : `&host=${encodeURIComponent(host)}`}`

export const ListDir = Command.make(
  "files/ListDir",
  { args: { host: Schema.NullOr(Schema.String), path: Schema.String } },
  ({ host, path }) =>
    Effect.promise(async () => {
      const answer = await request("GET", `/api/files?${query(host, path)}`)
      if (!answer.ok) return M.FailedListDir({ path, reason: answer.reason })
      try {
        return M.ListedDir({ path, entries: decodeList(answer.body).entries })
      } catch {
        return M.FailedListDir({ path, reason: "throne's answer made no sense" })
      }
    }),
)

/** Where a typed path leads on the machine: ~ and a path relative to the tree's folder resolved there. */
export const FindPath = Command.make(
  "files/FindPath",
  { args: { host: Schema.NullOr(Schema.String), path: Schema.String, from: Schema.String } },
  ({ host, path, from }) =>
    Effect.promise(async () => {
      const answer = await request(
        "GET",
        `/api/files/find?${query(host, path)}&from=${encodeURIComponent(from)}`,
      )
      if (!answer.ok) return M.FailedFind({ reason: answer.reason })
      try {
        return M.Found(decodeFound(answer.body))
      } catch {
        return M.FailedFind({ reason: "throne's answer made no sense" })
      }
    }),
)

export const ReadFileCmd = Command.make(
  "files/ReadFile",
  { args: { host: Schema.NullOr(Schema.String), path: Schema.String } },
  ({ host, path }) =>
    Effect.promise(async () => {
      const answer = await request("GET", `/api/file?${query(host, path)}`)
      if (!answer.ok) return M.FailedRead({ path, reason: answer.reason })
      try {
        return M.ReadFile({ content: decodeContent(answer.body) })
      } catch {
        return M.FailedRead({ path, reason: "throne's answer made no sense" })
      }
    }),
)

export const WriteFile = Command.make(
  "files/WriteFile",
  {
    args: {
      host: Schema.NullOr(Schema.String),
      path: Schema.String,
      text: Schema.String,
      base: Schema.String,
    },
  },
  ({ host, path, text, base }) =>
    Effect.promise(async () => {
      const answer = await request("PUT", "/api/file", {
        path,
        text,
        base,
        ...(host === null ? {} : { host }),
      })
      if (!answer.ok)
        return M.FailedSave({ reason: answer.reason, conflict: answer.status === 409 })
      try {
        return M.Saved(decodeSaved(answer.body))
      } catch {
        return M.FailedSave({ reason: "throne's answer made no sense", conflict: false })
      }
    }),
)

const lineRef = Html.ref("FilesFace.line", "span")

/** The text shown or edited, and whether edits are unsaved. */
const shownText = (model: FilesFaceModel) =>
  model.open?.content?.kind === "text" ? model.open.content.text : null
export const unsaved = (model: FilesFaceModel) =>
  model.draft !== null && model.draft !== shownText(model)

const markdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path)

const join = (dir: string, name: string) => (dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`)

/** A path as the header shows it: from the root when it is inside it. */
const shown = (root: string, path: string) =>
  path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path

/** The folder a path is in; the top folder is its own. */
const parentOf = (path: string) => {
  const at = path.lastIndexOf("/")
  return at <= 0 ? "/" : path.slice(0, at)
}

export const FilesFace = Html.component({
  name: "FilesFace",
  props: FilesFaceProps,
  model: FilesFaceModel,
  message: FilesFaceMessage,
  events: FilesFaceEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      home: $.props.root,
      root: $.props.root,
      goDraft: null,
      going: false,
      goError: null,
      listings: { [$.props.root]: { state: "loading" } },
      expanded: {},
      open: null,
      draft: null,
      saving: false,
      saveError: null,
      conflict: false,
      waiting: null,
      source: false,
      menu: null,
      // An ask made before the sidebar opened is still taken.
      seenSeq: 0,
    }).run(ListDir.make({ host: $.props.host, path: $.props.root })),
  update: {
    // The agent's folder moved (a split's terminal focused, another agent): the tree starts over.
    SetRoot: ($, { root }) =>
      root === $.model.home
        ? $.model
        : $.evolve({ home: root, ...browsing(root) }).run(
            ListDir.make({ host: $.props.host, path: root }),
          ),
    TypedGo: ($, { value }) => $.evolve({ goDraft: value, goError: null }),
    PressedGoEscape: ($) => $.evolve({ goDraft: null, goError: null }),
    SubmittedGo: ($) => {
      const typed = ($.model.goDraft ?? "").trim()
      if (typed === "" || typed === $.model.root || $.model.going)
        return $.evolve({ goDraft: null, goError: null })
      return $.evolve({ going: true, goError: null }).run(
        FindPath.make({ host: $.props.host, path: typed, from: $.model.root }),
      )
    },
    Found: ($, { path, kind }) => {
      if (kind === "none")
        return $.evolve({ going: false, goError: `Nothing at ${$.model.goDraft ?? path}` })
      if (kind === "dir")
        return $.evolve({ going: false, ...browsing(path) }).run(
          ListDir.make({ host: $.props.host, path }),
        )
      // A file: the tree moves to its folder, and the file opens.
      const dir = parentOf(path)
      return $.evolve({ going: false, ...browsing(dir), ...opening(path, null) })
        .run(ListDir.make({ host: $.props.host, path: dir }))
        .run(ReadFileCmd.make({ host: $.props.host, path }))
        .emit(FilesFaceEvents.Showed({ path }))
    },
    FailedFind: ($, { reason }) => $.evolve({ going: false, goError: reason }),
    ClickedUp: ($) => {
      const up = parentOf($.model.root)
      return up === $.model.root
        ? $.model
        : $.evolve(browsing(up)).run(ListDir.make({ host: $.props.host, path: up }))
    },
    OpenedMenu: ($, { path, dir, x, y }) =>
      $.evolve({ menu: (menu) => ({ path, dir, x, y, n: (menu?.n ?? 0) + 1 }) }),
    ClosedMenu: ($) => $.evolve({ menu: null }),
    ChoseMenu: ($, { value }) => {
      const menu = $.model.menu
      const closed = $.evolve({ menu: null })
      if (menu === null) return closed
      if (value === "focus" && menu.dir)
        return closed
          .evolve(browsing(menu.path))
          .run(ListDir.make({ host: $.props.host, path: menu.path }))
      if (value === "open" && !menu.dir)
        return closed
          .evolve(opening(menu.path, null))
          .run(ReadFileCmd.make({ host: $.props.host, path: menu.path }))
          .emit(FilesFaceEvents.Showed({ path: menu.path }))
      // Download is the item's own link: the browser saves the file.
      return closed
    },
    ClickedHome: ($) =>
      $.model.root === $.model.home
        ? $.model
        : $.evolve(browsing($.model.home)).run(
            ListDir.make({ host: $.props.host, path: $.model.home }),
          ),
    ToggledDir: ($, { path }) => {
      const open = $.model.expanded[path] === true
      const next = $.evolve({ expanded: (all) => ({ ...all, [path]: !open }) })
      if (open || $.model.listings[path]?.state === "ok") return next
      return next
        .evolve({ listings: (all) => ({ ...all, [path]: { state: "loading" as const } }) })
        .run(ListDir.make({ host: $.props.host, path }))
    },
    RetriedDir: ($, { path }) =>
      $.evolve({
        listings: (all) => ({ ...all, [path]: { state: "loading" as const } }),
      }).run(ListDir.make({ host: $.props.host, path })),
    ListedDir: ($, { path, entries }) =>
      $.evolve({ listings: (all) => ({ ...all, [path]: { state: "ok" as const, entries } }) }),
    FailedListDir: ($, { path, reason }) =>
      $.evolve({ listings: (all) => ({ ...all, [path]: { state: "error" as const, reason } }) }),
    ClickedFile: ($, { path }) =>
      $.evolve(opening(path, null))
        .run(ReadFileCmd.make({ host: $.props.host, path }))
        .emit(FilesFaceEvents.Showed({ path })),
    AskedOpen: ($, { seq, path, line }) => {
      if (seq <= $.model.seenSeq) return $.model
      // The file already shown, with no line to go to: nothing to read again.
      if ($.model.open?.path === path && line === null) return $.evolve({ seenSeq: seq })
      // Unsaved edits are never replaced: the person decides.
      if (unsaved($.model)) return $.evolve({ seenSeq: seq, waiting: { path, line } })
      return $.evolve({ seenSeq: seq, ...opening(path, line) }).run(
        ReadFileCmd.make({ host: $.props.host, path }),
      )
    },
    ReadFile: ($, { content }) => {
      const open = $.model.open
      if (open === null || open.path !== content.path) return $.model
      const next = $.evolve({ open: { ...open, content, error: null } })
      return open.line !== null && content.kind === "text"
        ? next.run(HtmlCommand.scrollIntoView(lineRef, () => Component.noop, { block: "center" }))
        : next
    },
    FailedRead: ($, { path, reason }) => {
      const open = $.model.open
      return open === null || open.path !== path
        ? $.model
        : $.evolve({ open: { ...open, error: reason } })
    },
    ClickedBack: ($) =>
      unsaved($.model)
        ? $.evolve({ waiting: { path: "", line: null } })
        : $.evolve(closing).emit(FilesFaceEvents.Showed({ path: null })),
    ClickedEdit: ($) => {
      const text = shownText($.model)
      return text === null ? $.model : $.evolve({ draft: text, saveError: null, conflict: false })
    },
    TypedDraft: ($, { value }) => $.evolve({ draft: value }),
    ClickedSave: ($) => {
      const save = saveOf($.model, $.props.host)
      return save === null ? $.model : $.evolve({ saving: true, saveError: null }).run(save)
    },
    Saved: ($, { version }) => {
      const open = $.model.open
      const draft = $.model.draft
      if (open === null || open.content?.kind !== "text" || draft === null)
        return $.evolve({ saving: false })
      const saved = {
        open: { ...open, content: { ...open.content, text: draft, version } },
        draft: null,
        saving: false,
        saveError: null,
        conflict: false,
      }
      // Saved on the way to a file someone asked to open, or out of the file.
      const waiting = $.model.waiting
      if (waiting === null) return $.evolve(saved)
      if (waiting.path === "") {
        return $.evolve({ ...saved, ...closing }).emit(FilesFaceEvents.Showed({ path: null }))
      }
      return $.evolve({ ...saved, ...opening(waiting.path, waiting.line) })
        .run(ReadFileCmd.make({ host: $.props.host, path: waiting.path }))
        .emit(FilesFaceEvents.Showed({ path: waiting.path }))
    },
    FailedSave: ($, { reason, conflict }) =>
      $.evolve({ saving: false, saveError: reason, conflict, waiting: null }),
    ClickedDiscard: ($) => $.evolve({ draft: null, saveError: null, conflict: false }),
    // The copy on disk, read again: what was being edited is let go.
    ClickedReload: ($) => {
      const open = $.model.open
      return open === null
        ? $.model
        : $.evolve({
            draft: null,
            saveError: null,
            conflict: false,
            open: { ...open, content: null, error: null },
          }).run(ReadFileCmd.make({ host: $.props.host, path: open.path }))
    },
    ClickedSaveThenOpen: ($) => {
      const save = saveOf($.model, $.props.host)
      return save === null ? $.model : $.evolve({ saving: true, saveError: null }).run(save)
    },
    ClickedDiscardThenOpen: ($) => {
      const waiting = $.model.waiting
      if (waiting === null) return $.evolve({ draft: null, saveError: null, conflict: false })
      if (waiting.path === "") return $.evolve(closing).emit(FilesFaceEvents.Showed({ path: null }))
      return $.evolve(opening(waiting.path, waiting.line))
        .run(ReadFileCmd.make({ host: $.props.host, path: waiting.path }))
        .emit(FilesFaceEvents.Showed({ path: waiting.path }))
    },
    ClickedKeepEditing: ($) => $.evolve({ waiting: null }),
    ClickedImage: ($, { src }) => $.emit(FilesFaceEvents.OpenedImage({ src })),
    ToggledSource: ($) => $.evolve({ source: (on) => !on }),
    PressedKey: ($, { key, meta }) => {
      const save = meta && key === "s" ? saveOf($.model, $.props.host) : null
      return save === null ? $.model : $.evolve({ saving: true, saveError: null }).run(save)
    },
  },
  subscriptions: ({ props }) => [
    Subscription.make("root", props.root, (root) => Stream.make(M.SetRoot({ root }))),
    props.request !== null &&
      Subscription.make("ask", String(props.request.seq), () =>
        Stream.make(
          M.AskedOpen({
            seq: props.request!.seq,
            path: props.request!.path,
            line: props.request!.line,
          }),
        ),
      ),
  ],
  view: (h, model) => {
    const open = model.open
    return h.div
      .class("files flex min-h-0 flex-1 flex-col")
      .on(
        "keydown",
        // ⌘S / Ctrl+S saves; the browser's own save is held back only then.
        ({ key, meta, ctrl }) =>
          (meta || ctrl) && key === "s" ? M.PressedKey({ key, meta: true }) : undefined,
        { preventDefault: true },
      )
      .children(
        open === null
          ? Tree(h, model, h.props.host, h.props.rootName ?? "The agent's folder")
          : Viewer(h, model, open, h.props.host, h.props.readOnly === true),
      )
  },
})

/** What opening a file sets: it, reading, and nothing left of the last one. */
const opening = (path: string, line: number | null) => ({
  open: { path, line, content: null, error: null },
  draft: null,
  saveError: null,
  conflict: false,
  waiting: null,
  source: false,
})

/** What showing a folder in the tree sets: it, read afresh, nothing typed. */
const browsing = (root: string) => ({
  root,
  listings: { [root]: { state: "loading" as const } },
  expanded: {},
  goDraft: null,
  goError: null,
})

const closing = { open: null, draft: null, saveError: null, conflict: false, waiting: null }

/** The save of the text being edited, over the version it was read at; none when there is none. */
const saveOf = (model: FilesFaceModel, host: string | null) => {
  const open = model.open
  const draft = model.draft
  if (open === null || open.content?.kind !== "text" || draft === null || model.saving) return null
  return WriteFile.make({ host, path: open.path, text: draft, base: open.content.version })
}

const rowClass =
  "files-row flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-control py-0.5 pr-2 text-left text-13 hover:bg-here"

const Tree = (
  h: Html.H<typeof FilesFaceMessage.Type>,
  model: FilesFaceModel,
  host: string | null,
  rootName: string,
) => {
  const level = (
    dir: string,
    depth: number,
  ): ReadonlyArray<Html.Element<any, never, any, any, any> | false> => {
    const listing = model.listings[dir]
    if (listing === undefined || listing.state === "loading") {
      return [
        h.div
          .key(`loading:${dir}`)
          .style({ paddingLeft: `${depth * 12 + 8}px` })
          .children(
            depth === 0
              ? Skeleton(h, { label: "Loading the files", rows: 6 })
              : Loading(h, "Loading…"),
          ),
      ]
    }
    if (listing.state === "error") {
      return [
        h.div
          .key(`error:${dir}`)
          .class("px-2 py-1")
          .style({ paddingLeft: `${depth * 12 + 8}px` })
          .children(Failed(h, listing.reason, M.RetriedDir({ path: dir }))),
      ]
    }
    const entries = listing.entries.filter((entry) => entry.name !== ".git")
    if (entries.length === 0 && depth === 0) {
      return [
        h.p
          .key(`empty:${dir}`)
          .class("px-3 py-2 text-13 text-muted")
          .children("This folder is empty."),
      ]
    }
    return entries.flatMap((entry) => {
      const path = join(dir, entry.name)
      const expanded = model.expanded[path] === true
      const quiet = entry.ignored || entry.name.startsWith(".")
      const row = h.button
        .key(`row:${path}`)
        .class(rowClass, quiet ? "text-muted" : "text-ink", entry.ignored && "italic")
        .style({ paddingLeft: `${depth * 12 + 8}px` })
        .attr("type", "button")
        .attr("title", path)
        .attr("aria-expanded", entry.dir ? (expanded ? "true" : "false") : undefined)
        .on("click", entry.dir ? M.ToggledDir({ path }) : M.ClickedFile({ path }))
        .on("contextmenu", ({ x, y }) => M.OpenedMenu({ path, dir: entry.dir, x, y }), {
          preventDefault: true,
        })
        .children(
          h.span
            .class("flex-none text-muted")
            .attr("aria-hidden", "true")
            .children(Icon(h, entry.dir ? (expanded ? "folder-open" : "folder") : "file")),
          h.span.class("min-w-0 truncate-1").children(entry.name),
          entry.link && h.span.class("flex-none text-11 text-muted").children("↗"),
        )
      return entry.dir && expanded ? [row, ...level(path, depth + 1)] : [row]
    })
  }
  return h.div
    .class("files-tree min-h-0 flex-1 overflow-y-auto py-1")
    .attr("role", "tree")
    .attr("aria-label", `Files in ${model.root}`)
    .children(GoBar(h, model, rootName), ...level(model.root, 0), RowsMenu(h, model, host))
}

/** A row's right-click menu: a folder shown in the tree; a file opened or downloaded. */
const RowsMenu = (
  h: Html.H<typeof FilesFaceMessage.Type>,
  model: FilesFaceModel,
  host: string | null,
) => {
  const menu = model.menu
  if (menu === null) return false
  return RowMenu(h, {
    key: `files-menu-${menu.n}`,
    x: menu.x,
    y: menu.y,
    label: menu.path.slice(menu.path.lastIndexOf("/") + 1),
    items: menu.dir
      ? [{ id: "focus", label: "Show this folder", danger: false, icon: "folder-open" }]
      : [
          { id: "open", label: "Open", danger: false, icon: "file" },
          {
            id: "download",
            label: "Download",
            danger: false,
            icon: "download",
            href: rawUrl(host, menu.path, true),
            download: true,
          },
        ],
    onChose: (value) => M.ChoseMenu({ value }),
    onDismissed: M.ClosedMenu(),
  })
}

/**
 * The tree's folder as a path box: type a folder to go to it, or a file to
 * open it (~ is the home folder on the agent's machine; a relative path is
 * from this folder). Up goes to the folder above; the agent's folder is a
 * click away once the tree has left it.
 */
const GoBar = (h: Html.H<typeof FilesFaceMessage.Type>, model: FilesFaceModel, rootName: string) =>
  h.div.class("files-go flex flex-col gap-1 px-2 pb-1").children(
    h.form
      .class("flex items-center gap-1")
      .on("submit", M.SubmittedGo(), { preventDefault: true })
      .children(
        Button(h, { kind: "quiet", icon: "up", ariaLabel: "Up a folder", hook: "files-up" })
          .attr("title", "Up a folder")
          .disabled(parentOf(model.root) === model.root)
          .on("click", M.ClickedUp()),
        model.root !== model.home &&
          Button(h, {
            kind: "quiet",
            icon: "locate",
            ariaLabel: rootName,
            hook: "files-home",
          })
            .attr("title", `${rootName}: ${model.home}`)
            .on("click", M.ClickedHome()),
        h.input
          .class(fieldClass("files-path flex-1 font-mono text-12"))
          .attr("type", "text")
          .attr("aria-label", "Go to a folder or file")
          .attr("placeholder", "~/path/to/folder-or-file")
          .attr("title", model.root)
          .attr("spellcheck", "false")
          .attr("autocapitalize", "off")
          .attr("autocomplete", "off")
          .attr("enterkeyhint", "go")
          .disabled(model.going)
          .value(model.goDraft ?? model.root)
          .on("input", ({ value }) => M.TypedGo({ value }))
          .on("keydown", ({ key }) => (key === "Escape" ? M.PressedGoEscape() : undefined)),
      ),
    model.goError !== null &&
      h.p.class("px-1 text-12 text-bad").attr("role", "alert").children(model.goError),
  )

const Viewer = (
  h: Html.H<typeof FilesFaceMessage.Type>,
  model: FilesFaceModel,
  open: typeof Opened.Type,
  host: string | null,
  readOnly: boolean,
) => {
  const content = open.content
  const editing = model.draft !== null
  const dirty = unsaved(model)
  const text = content?.kind === "text" ? content : null
  return h.div.class("files-viewer flex min-h-0 flex-1 flex-col").children(
    h.div
      .class("files-head flex flex-none items-center gap-1 border-b border-line px-2 py-1")
      .children(
        Button(h, { kind: "quiet", label: [Icon(h, "left"), "Files"], hook: "files-back" }).on(
          "click",
          M.ClickedBack(),
        ),
        h.span.class("flex min-w-0 flex-1 font-mono text-12 text-ink").children(
          // Cut from the left, so the file's name stays in view; the mark keeps the slashes in place.
          h.span
            .class("files-path truncate-1")
            .attr("dir", "rtl")
            .attr("title", open.path)
            .children(`‎${shown(model.root, open.path)}`),
          dirty && h.span.class("flex-none whitespace-pre text-accent").children(" •"),
        ),
        // The file as it is on disk, saved by the browser.
        content !== null &&
          content.kind !== "missing" &&
          ButtonLink(h, rawUrl(host, open.path, true), {
            kind: "quiet",
            icon: "download",
            ariaLabel: "Download",
            hook: "files-download",
          })
            .attr("download", "")
            .attr("title", "Download"),
        text !== null &&
          markdown(open.path) &&
          !editing &&
          Button(h, {
            kind: "quiet",
            label: model.source ? "Read" : "Source",
            hook: "files-source",
          }).on("click", M.ToggledSource()),
        !readOnly &&
          text !== null &&
          !editing &&
          Button(h, { kind: "quiet", label: "Edit", hook: "files-edit" }).on(
            "click",
            M.ClickedEdit(),
          ),
        editing &&
          Button(h, { kind: "quiet", label: "Discard", hook: "files-discard" })
            .disabled(model.saving)
            .on("click", M.ClickedDiscard()),
        editing &&
          Button(h, {
            kind: "primary",
            label: model.saving ? "Saving…" : "Save",
            pending: model.saving,
            hook: "files-save",
          })
            .attr("aria-keyshortcuts", "Meta+S Control+S")
            .attr("title", "Save (⌘S)")
            .disabled(!dirty || model.saving)
            .on("click", M.ClickedSave()),
      ),
    // A file an agent asked to show, held back while edits are unsaved.
    model.waiting !== null &&
      h.div
        .class(
          "files-waiting flex flex-none flex-wrap items-center gap-2 border-b border-line bg-here px-3 py-2 text-12",
        )
        .attr("role", "alert")
        .children(
          h.span
            .class("min-w-0 flex-1")
            .children(
              model.waiting.path === ""
                ? "Unsaved edits. Save them first?"
                : `Asked to open ${shown(model.root, model.waiting.path)}, but your edits here are not saved.`,
            ),
          Button(h, {
            kind: "secondary",
            label: "Save",
            hook: "files-waiting-save",
            ariaLabel: "Save and open",
          }).on("click", M.ClickedSaveThenOpen()),
          Button(h, {
            kind: "quiet",
            label: "Discard",
            hook: "files-waiting-discard",
            ariaLabel: "Discard and open",
          }).on("click", M.ClickedDiscardThenOpen()),
          Button(h, { kind: "quiet", label: "Keep editing", hook: "files-waiting-keep" }).on(
            "click",
            M.ClickedKeepEditing(),
          ),
        ),
    model.saveError !== null &&
      h.div
        .class(
          "files-error flex flex-none flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-12 text-bad",
        )
        .attr("role", "alert")
        .children(
          h.span.class("min-w-0 flex-1").children(`Not saved: ${model.saveError}`),
          model.conflict &&
            Button(h, { kind: "link", label: "Reload, losing my edits" }).on(
              "click",
              M.ClickedReload(),
            ),
        ),
    // A file's contents sit on a solid ground; the sidebar around them is see-through.
    h.div.class("files-body min-h-0 flex-1 overflow-auto bg-surface-deep").children(
      open.error !== null
        ? h.div.class("p-3").children(Failed(h, open.error, M.ClickedReload()))
        : content === null
          ? h.div.class("p-3").children(Loading(h, "Loading the file"))
          : content.kind === "missing"
            ? h.p.class("p-3 text-13 text-muted").children("There is no such file.")
            : content.kind === "binary"
              ? h.div
                  .class("files-binary flex flex-wrap items-center gap-2 p-3 text-13 text-muted")
                  .children(
                    `Binary file${content.size === null ? "" : ` · ${sizeOf(content.size)}`}`,
                  )
              : content.kind === "media"
                ? Media(h, host, open.path, content)
                : editing
                  ? h.textarea
                      .class(
                        areaClass(
                          "files-editor h-full min-h-full resize-none rounded-none border-0 font-mono text-12 leading-normal",
                        ),
                      )
                      .attr("spellcheck", "false")
                      // Fills the pane; it never grows with its text (ui/keyboard.ts).
                      .attr("data-fixed-height", "")
                      .attr("aria-label", `Editing ${shown(model.root, open.path)}`)
                      .value(model.draft ?? "")
                      .on("input", ({ value }) => M.TypedDraft({ value }))
                  : markdown(open.path) && !model.source
                    ? h.div
                        .class("chat-text px-4 py-3")
                        .children(FileProse(h, host, open.path, fenced(content.text)))
                    : Lines(h, open.path, content.text, open.line),
    ),
  )
}

/** Markdown's front matter as a YAML block; read as Markdown it runs into one paragraph. */
const fenced = (text: string) =>
  text.replace(
    // A key on the first line, so a document that opens with a rule is left alone.
    /^\uFEFF?---[ \t]*\r?\n(?=[\w-]+:)([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/,
    "~~~~yaml\n$1\n~~~~",
  )

const sizeOf = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${(bytes / 1024).toFixed(1)} KB`
      : bytes < 1024 ** 3
        ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
        : `${(bytes / 1024 ** 3).toFixed(1)} GB`

/** A file's bytes as throne serves them for the viewer (Range for video), or as a download. */
/**
 * A Markdown file read as GitHub shows it: its HTML as the Markdown it stands
 * for, its pictures fetched from beside it on its machine, and a link to
 * another file opening that file here.
 */
const FileProse = (
  h: Html.H<typeof FilesFaceMessage.Type>,
  host: string | null,
  file: string,
  text: string,
) =>
  Prose(h, text, {
    html: true,
    image: (url) => {
      const path = relativeTo(file, url)
      return path === undefined ? undefined : rawUrl(host, path)
    },
    link: (inner, url, content) => {
      // A link within the page has nowhere to go here: it reads as its text.
      if (url.startsWith("#")) return inner.span.children(content as never)
      const path = relativeTo(file, url)
      if (path === undefined) return undefined
      return inner.button
        .class("prose-link prose-file-link")
        .attr("type", "button")
        .attr("title", path)
        .on("click", M.ClickedFile({ path }))
        .children(content as never)
    },
  })

export const rawUrl = (host: string | null, path: string, download = false, version = "") =>
  `/api/file/raw?path=${encodeURIComponent(path)}${host === null ? "" : `&host=${encodeURIComponent(host)}`}${download ? "&download=1" : ""}${version === "" ? "" : `&v=${encodeURIComponent(version)}`}`

/**
 * A picture (fit to the panel, full size on a click), a video or a sound with
 * the browser's controls (seeking through Range), or a PDF in the browser's viewer.
 */
const Media = (
  h: Html.H<typeof FilesFaceMessage.Type>,
  host: string | null,
  path: string,
  content: Extract<FileContent, { kind: "media" }>,
) => {
  const src = rawUrl(host, path, false, content.version)
  const name = path.slice(path.lastIndexOf("/") + 1)
  const foot = h.div
    .class("files-media-foot flex items-center gap-2 px-3 pb-3 text-12 text-muted")
    .children(`${content.mediaType} · ${sizeOf(content.size)}`)
  switch (content.media) {
    case "image":
      return h.div
        .class("files-media")
        .children(
          h.div
            .class("p-3")
            .children(
              h.button
                .class("block cursor-zoom-in")
                .attr("type", "button")
                .attr("title", "Full size")
                .attr("aria-label", `${name}, full size`)
                .on("click", M.ClickedImage({ src }))
                .children(
                  h.img.class("max-w-full rounded-input").attr("alt", name).attr("src", src),
                ),
            ),
          foot,
        )
    case "video":
      return h.div
        .class("files-media")
        .children(
          h.div
            .class("p-3")
            .children(
              h.video
                .class("max-h-full w-full rounded-input bg-ink-deep")
                .attr("src", src)
                .attr("controls", "")
                .attr("preload", "metadata")
                .attr("playsinline", "")
                .attr("aria-label", name),
            ),
          foot,
        )
    case "audio":
      return h.div
        .class("files-media")
        .children(
          h.div
            .class("p-3")
            .children(
              h.audio
                .class("w-full")
                .attr("src", src)
                .attr("controls", "")
                .attr("preload", "metadata")
                .attr("aria-label", name),
            ),
          foot,
        )
    case "pdf":
      return h.div
        .class("files-media flex h-full min-h-0 flex-col")
        .children(
          h.iframe
            .class("min-h-0 w-full flex-1 border-0 bg-paper")
            .attr("src", src)
            .attr("title", name),
          foot,
        )
  }
}

/**
 * A text file's lines, numbered and highlighted for its language; the line
 * asked for is marked and scrolled to. The gutter is as wide as the last
 * line's number, so short files do not carry an empty column.
 */
const Lines = (
  h: Html.H<typeof FilesFaceMessage.Type>,
  path: string,
  text: string,
  line: number | null,
) => {
  const lines = highlightLines(path, text)
  return h.pre
    .class("files-lines m-0 py-3 font-mono text-12 leading-normal")
    .style({ "--files-gutter": `${String(lines.length).length}ch` })
    .children(
      ...lines.map((pieces, at) => {
        const n = at + 1
        const here = n === line
        const row = h.span
          .key(`l${n}`)
          .class(cx("flex", here && "bg-here"))
          .children(
            h.span
              .class("files-gutter flex-none select-none pl-4 pr-3 text-right text-muted")
              .attr("aria-hidden", "true")
              .children(String(n)),
            h.span
              .class("min-w-0 flex-1 whitespace-pre-wrap wrap-break-word pr-4 text-ink")
              .children(
                ...(pieces.length === 0
                  ? [" "]
                  : pieces.map((one) =>
                      one.kind === null ? one.text : h.span.class(one.kind).children(one.text),
                    )),
              ),
          )
        return here ? row.ref(lineRef) : row
      }),
    )
}
