import type { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import { attention, idOf, machineOf, parkable, projectOf, statusLine, titleOf } from "../domain/fleet.ts"
import type { AgentDetail, FileChange } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { agentRoute, agentsRoute, type AgentTab, href } from "../routes.ts"
import { stepOf, timeOf } from "../shell/Rail.ts"
import { Mark, Tabs, ViewHead } from "../ui.ts"
import { Screen } from "./Screen.ts"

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

/** An agent's page: who and where, its status, and its terminal or its changes. */
export const AgentView = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, tab: AgentTab) => {
  const id = idOf(terminal)
  const detail = model.world.details[terminal.address]
  const kind = attention(terminal)
  const machine = machineOf(terminal.address) ?? "titan"
  const branch = terminal.labels["lasso.branch"]
  const meta = [
    projectOf(terminal).split(" · ")[0] ?? "",
    ...(branch ? [branch] : []),
    machine,
    ...(detail && detail.model !== "" ? [detail.model] : []),
  ]
  return h.div.class("view agent").children(
    ViewHead(h, {
      title: titleOf(terminal),
      meta,
      back: model.narrow ? { href: href(agentsRoute), label: "All agents" } : null,
      status: h.p.class("view-status").attr("data-kind", kind).children(
        Mark(h, kind),
        h.span.children(statusLine(terminal, stepOf(model, terminal))),
        h.span.class("view-status-time").children(timeOf(model, terminal)),
      ),
      actions: [
        parkable(terminal) &&
          h.button
            .class("button")
            .attr("type", "button")
            .on("click", AppMessage.ClickedPark({ id }))
            .children("Park"),
        h.button
          .class("button")
          .attr("type", "button")
          .on("click", AppMessage.ClickedClose({ id }))
          .children("Close"),
        h.button
          .class("button button-icon")
          .attr("type", "button")
          .attr("aria-label", `More for ${titleOf(terminal)}`)
          .on("click", ({ x, y }) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }))
          .children("⋯"),
      ],
    }),
    terminal.program === "claude" &&
      Tabs(h, "Agent", [
        { href: href(agentRoute(id)), label: "Terminal", on: tab === "terminal" },
        { href: href(agentRoute(id, "changes")), label: "Changes", on: tab === "changes", count: detail?.files.length ?? 0 },
      ]),
    h.div.class("view-body").children(
      tab === "changes" ? Changes(h, model, terminal, detail) : Screen(h, model, terminal, detail),
    ),
  )
}
