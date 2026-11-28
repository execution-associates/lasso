import type { Html } from "@effect/ui/html"
import type { Changes as FolderChanges, Terminal } from "@lasso/protocol"
import { type DiffFile, parseDiff } from "../domain/diff.ts"
import { childrenOf, idOf, machineOf, projectOf, titleOf } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, viewOf } from "../model.ts"
import { agentRoute, agentsRoute, type AgentTab, href } from "../routes.ts"
import { Bar, MoreButton } from "../ui.ts"
import { AgentWork } from "./Splits.ts"

const statusText = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
} as const

/** How many diff lines are drawn for one file; a longer one says it was cut. */
const drawnLines = 4000

/** One changed file with its part of the diff and its counts. */
export interface FileChange {
  readonly path: string
  readonly status: keyof typeof statusText
  readonly added: number
  readonly removed: number
  readonly diff: DiffFile | undefined
}

/** The folder's changes file by file: the server's list, each with its share of the diff. */
export const fileChanges = (changes: FolderChanges): ReadonlyArray<FileChange> => {
  const diffs = parseDiff(changes.diff)
  return changes.files.map((file) => {
    const diff = diffs.find((one) => one.path === file.path)
    return {
      path: file.path,
      status: file.status,
      added: diff?.lines.filter((line) => line.kind === "added").length ?? 0,
      removed: diff?.lines.filter((line) => line.kind === "removed").length ?? 0,
      diff,
    }
  })
}

/** One file's part of the diff, a line per row, its gutter saying + or − so hue is never the only cue. */
const Diff = (h: Html.H<AppMessage>, change: FileChange, truncated: boolean) => {
  const lines = change.diff?.lines ?? []
  return h.div
    .class("diff")
    .attr("role", "region")
    .attr("aria-label", `Diff of ${change.path}`)
    .attr("tabindex", "0")
    .children(
      lines.length === 0
        ? h.p
            .class("empty")
            .children(
              change.status === "untracked" ? "A new file, not yet tracked." : "No text diff.",
            )
        : h.table.class("diff-table").children(
            h.tbody.children(
              lines.slice(0, drawnLines).map((line, index) => {
                const kind =
                  line.kind === "hunk"
                    ? "hunk"
                    : line.kind === "added"
                      ? "add"
                      : line.kind === "removed"
                        ? "del"
                        : "ctx"
                return h.tr
                  .key(String(index))
                  .class("diff-line", `diff-${kind}`)
                  .children(
                    h.td
                      .class("diff-gutter")
                      .attr("aria-hidden", "true")
                      .children(kind === "add" ? "+" : kind === "del" ? "−" : ""),
                    h.td.class("diff-code").children(line.text),
                  )
              }),
            ),
          ),
      (lines.length > drawnLines || truncated) &&
        h.p.class("empty").children("The diff is longer than this; the rest is not shown."),
    )
}

/** The Changes pane: the files the agent's folder changed, and the selected one's diff. */
export const Changes = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  const changes = model.world.changes[terminal.address]
  if (!changes)
    return h.div.class("changes-empty").children(h.p.class("empty").children("Reading…"))
  if (!changes.repository) {
    return h.div
      .class("changes-empty")
      .children(h.p.class("empty").children("Its folder is not in a git repository."))
  }
  const files = fileChanges(changes)
  if (files.length === 0) {
    return h.div
      .class("changes-empty")
      .children(h.p.class("empty").children("No changes in its folder."))
  }
  const picked = files.find((file) => file.path === model.files[id]) ?? files[0]!
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  return h.div.class("changes").children(
    h.div.class("changes-files").children(
      h.div
        .class("changes-summary")
        .children(
          h.span
            .class("label")
            .children(`${files.length} ${files.length === 1 ? "file" : "files"}`),
          h.span.class("count-add").children(`+${added}`),
          h.span.class("count-del").children(`−${removed}`),
          changes.branch !== null ? h.span.class("tag tag-quiet").children(changes.branch) : false,
        ),
      h.ul
        .class("files")
        .attr("role", "listbox")
        .attr("aria-label", "Changed files")
        .children(
          files.map((file) =>
            h.li.key(file.path).children(
              h.button
                .class("file", file.path === picked.path && "file-on")
                .attr("type", "button")
                .attr("role", "option")
                .attr("aria-selected", file.path === picked.path ? "true" : "false")
                .on("click", AppMessage.PickedFile({ id, path: file.path }))
                .children(
                  h.span
                    .class("file-status")
                    .attr("title", file.status)
                    .children(statusText[file.status]),
                  h.span
                    .class("file-path")
                    .children(
                      h.span
                        .class("file-dir")
                        .children(
                          file.path.includes("/")
                            ? file.path.slice(0, file.path.lastIndexOf("/") + 1)
                            : "",
                        ),
                      file.path.slice(file.path.lastIndexOf("/") + 1),
                    ),
                  h.span
                    .class("file-counts")
                    .children(
                      h.span.class("count-add").children(`+${file.added}`),
                      h.span.class("count-del").children(`−${file.removed}`),
                    ),
                ),
            ),
          ),
        ),
    ),
    h.div
      .class("changes-diff")
      .children(
        h.div.class("changes-diff-head").children(h.span.class("mono").children(picked.path)),
        Diff(h, picked, changes.truncated),
      ),
  )
}

/**
 * An agent's page is its terminal. The header is one row: title, where it
 * runs, a "Changes" toggle, Split and the menu. The changes open beside the
 * terminal where there is room (a container query), else in its place.
 */
export const AgentView = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  tab: AgentTab,
) => {
  const id = idOf(terminal)
  const changes = model.world.changes[terminal.address]
  const machine = machineOf(terminal.address) ?? (model.world.core || "this machine")
  const branch = terminal.labels["lasso.branch"] ?? changes?.branch ?? undefined
  const files = changes?.files.length ?? 0
  const kids = childrenOf(model.world, terminal.address).length
  const showing = tab === "changes"
  const meta = [projectOf(terminal).split(" · ")[0] ?? "", ...(branch ? [branch] : []), machine]
  return h.div.class("view view-work view-agent").children(
    Bar(h, {
      title: titleOf(terminal),
      meta,
      back: model.narrow ? { href: href(agentsRoute), label: "Agents" } : null,
      controls: [
        terminal.program === "claude" &&
          h.div
            .class("seg view-toggle")
            .attr("role", "radiogroup")
            .attr("aria-label", "Show")
            .children(
              (["chat", "terminal"] as const).map((view) =>
                h.button
                  .key(view)
                  .class("seg-item", viewOf(model, terminal) === view && "seg-on")
                  .attr("type", "button")
                  .attr("role", "radio")
                  .attr("aria-checked", viewOf(model, terminal) === view ? "true" : "false")
                  .attr("title", "Chat or Terminal (⌘⇧J)")
                  .on("click", AppMessage.ToggledAgentView({ id, view }))
                  .children(view === "chat" ? "Chat" : "Terminal"),
              ),
            ),
        (files > 0 || showing) &&
          h.a
            .class("toggle changes-toggle", showing && "toggle-on")
            .attr("href", href(agentRoute(id, showing ? "terminal" : "changes")))
            .attr("aria-pressed", showing ? "true" : "false")
            .attr("role", "button")
            .children("Changes", h.span.class("toggle-count").children(String(files))),
        h.button
          .class("toggle split-toggle")
          .attr("type", "button")
          .attr("aria-keyshortcuts", "Meta+D Control+D")
          .attr("title", "Open a shell beside this terminal (⌘D)")
          .on("click", AppMessage.ClickedSplit({ id }))
          .children(
            "Split",
            kids > 0 ? h.span.class("toggle-count").children(String(kids)) : false,
          ),
        // Two ⋯: the header's own width (a container query) shows the folded one, which also carries Changes.
        MoreButton(
          h,
          `More for ${titleOf(terminal)}`,
          (x, y) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }),
          "more-wide",
        ),
        MoreButton(
          h,
          `More for ${titleOf(terminal)}, with Changes`,
          (x, y) => AppMessage.OpenedMenu({ target: `agentf:${id}`, x, y }),
          "more-fold",
        ),
      ],
    }),
    AgentWork(
      h,
      model,
      terminal,
      showing &&
        h.aside
          .class("work-side")
          .attr("aria-label", "Changes")
          .children(Changes(h, model, terminal)),
    ),
  )
}
