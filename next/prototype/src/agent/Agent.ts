import type { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import { childrenOf, idOf, machineOf, projectOf, titleOf } from "../domain/fleet.ts"
import type { AgentDetail, FileChange } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, viewOf } from "../model.ts"
import { agentRoute, agentsRoute, type AgentTab, href } from "../routes.ts"
import { Bar, MoreButton } from "../ui.ts"
import { AgentWork } from "./Splits.ts"

const statusText: Record<FileChange["status"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
}

/** One file's part of the diff, a line per row, its gutter saying + or − so hue is never the only cue. */
const Diff = (h: Html.H<AppMessage>, change: FileChange) =>
  h.div.class("diff").attr("role", "region").attr("aria-label", `Diff of ${change.path}`).attr("tabindex", "0").children(
    h.table.class("diff-table").children(
      h.tbody.children(
        change.diff.split("\n").map((line, index) => {
          const kind = line.startsWith("@@")
            ? "hunk"
            : line.startsWith("+")
              ? "add"
              : line.startsWith("-")
                ? "del"
                : "ctx"
          return h.tr.key(String(index)).class("diff-line", `diff-${kind}`).children(
            h.td.class("diff-gutter").attr("aria-hidden", "true").children(kind === "add" ? "+" : kind === "del" ? "−" : ""),
            h.td.class("diff-code").children(kind === "add" || kind === "del" ? line.slice(1) : line),
          )
        }),
      ),
    ),
  )

/** The Changes tab: the files the agent changed, and the selected one's diff. */
export const Changes = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, detail: AgentDetail | undefined) => {
  const id = idOf(terminal)
  const files = detail?.files ?? []
  if (files.length === 0) {
    return h.div.class("changes-empty").children(h.p.class("empty").children("No changes in its folder."))
  }
  const picked = files.find((file) => file.path === model.files[id]) ?? files[0]!
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  return h.div.class("changes").children(
    h.div.class("changes-files").children(
      h.div.class("changes-summary").children(
        h.span.class("label").children(`${files.length} files`),
        h.span.class("count-add").children(`+${added}`),
        h.span.class("count-del").children(`−${removed}`),
        detail?.dirty ? h.span.class("tag").children("Uncommitted") : h.span.class("tag tag-quiet").children("Committed"),
      ),
      h.ul.class("files").attr("role", "listbox").attr("aria-label", "Changed files").children(
        files.map((file) =>
          h.li.key(file.path).children(
            h.button
              .class("file", file.path === picked.path && "file-on")
              .attr("type", "button")
              .attr("role", "option")
              .attr("aria-selected", file.path === picked.path ? "true" : "false")
              .on("click", AppMessage.PickedFile({ id, path: file.path }))
              .children(
                h.span.class("file-status").attr("title", file.status).children(statusText[file.status]),
                h.span.class("file-path").children(
                  h.span.class("file-dir").children(file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/") + 1) : ""),
                  file.path.slice(file.path.lastIndexOf("/") + 1),
                ),
                h.span.class("file-counts").children(
                  h.span.class("count-add").children(`+${file.added}`),
                  h.span.class("count-del").children(`−${file.removed}`),
                ),
              ),
          ),
        ),
      ),
    ),
    h.div.class("changes-diff").children(
      h.div.class("changes-diff-head").children(h.span.class("mono").children(picked.path)),
      Diff(h, picked),
    ),
  )
}

/**
 * An agent's page is its terminal. The header is one row: title, where it
 * runs, a "Changes" toggle and the menu. The changes open beside the
 * terminal where there is room (a container query), else in its place.
 */
export const AgentView = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, tab: AgentTab) => {
  const id = idOf(terminal)
  const detail = model.world.details[terminal.address]
  const machine = machineOf(terminal.address) ?? "titan"
  const branch = terminal.labels["lasso.branch"]
  const files = detail?.files.length ?? 0
  const kids = childrenOf(model.world, terminal.address).length
  const changes = tab === "changes" && files > 0
  const meta = [
    projectOf(terminal).split(" · ")[0] ?? "",
    ...(branch ? [branch] : []),
    machine,
    ...(detail && detail.model !== "" ? [detail.model] : []),
  ]
  return h.div.class("view view-work view-agent").children(
    Bar(h, {
      title: titleOf(terminal),
      meta,
      back: model.narrow ? { href: href(agentsRoute), label: "Agents" } : null,
      controls: [
        terminal.program === "claude" &&
          h.div.class("seg view-toggle").attr("role", "radiogroup").attr("aria-label", "Show").children(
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
        terminal.program === "claude" &&
          files > 0 &&
          h.a
            .class("toggle changes-toggle", changes && "toggle-on")
            .attr("href", href(agentRoute(id, changes ? "terminal" : "changes")))
            .attr("aria-pressed", changes ? "true" : "false")
            .attr("role", "button")
            .children("Changes", h.span.class("toggle-count").children(String(files))),
        h.button
          .class("toggle split-toggle")
          .attr("type", "button")
          .attr("aria-keyshortcuts", "Meta+D Control+D")
          .attr("title", "Open a shell beside this terminal (⌘D)")
          .on("click", AppMessage.ClickedSplit({ id }))
          .children("Split", kids > 0 ? h.span.class("toggle-count").children(String(kids)) : false),
        // As the bot's: the folded ⋯ also carries Changes, for a header too narrow to show it.
        MoreButton(h, `More for ${titleOf(terminal)}`, (x, y) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }), "more-wide"),
        MoreButton(h, `More for ${titleOf(terminal)}`, (x, y) => AppMessage.OpenedMenu({ target: `agentf:${id}`, x, y }), "more-fold"),
      ],
    }),
    AgentWork(
      h,
      model,
      terminal,
      changes && h.aside.class("work-side").attr("aria-label", "Changes").children(Changes(h, model, terminal, detail)),
    ),
  )
}
