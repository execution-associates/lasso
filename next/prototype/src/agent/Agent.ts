import type { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import { childrenOf, idOf, machineOf, projectOf, titleOf } from "../domain/fleet.ts"
import type { AgentDetail, FileChange } from "../domain/world.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, viewOf } from "../model.ts"
import { agentRoute, agentsRoute, type AgentTab, href } from "../routes.ts"
import { Bar, MoreButton } from "../ui.ts"
import { Tag } from "../ui/Badge.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { foldClass, unfoldClass } from "../ui/HeaderBar.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Counts, DiffTable } from "./Chat.ts"
import { AgentWork, mainIsWide } from "./Splits.ts"

const statusText: Record<FileChange["status"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
}

/** One file's part of the diff, a line per row, its gutter saying + or − so hue is never the only cue. */
const Diff = (h: Html.H<AppMessage>, change: FileChange) =>
  h.div
    .class("diff min-h-0 flex-1 overflow-auto")
    .attr("role", "region")
    .attr("aria-label", `Diff of ${change.path}`)
    .attr("tabindex", "0")
    .children(DiffTable(h, change.diff, "−"))

/** The Changes tab: the files the agent changed, and the selected one's diff. */
export const Changes = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  detail: AgentDetail | undefined,
) => {
  const id = idOf(terminal)
  const files = detail?.files ?? []
  if (files.length === 0) {
    return h.div
      .class("changes-empty px-page py-6")
      .children(h.p.class("empty text-13 text-muted").children("No changes in its folder."))
  }
  const picked = files.find((file) => file.path === model.files[id]) ?? files[0]!
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  return h.div.class("changes flex min-h-0 flex-1 flex-col bg-plate").children(
    h.div.class("changes-files max-h-1/3 flex-none overflow-auto border-b border-line").children(
      h.div
        .class("changes-summary flex items-center gap-3 border-b border-line px-page py-2")
        .children(
          h.span
            .class("label font-label text-11 tracking-label text-muted")
            .children(`${files.length} files`),
          Counts(h, added, removed, "−"),
          detail?.dirty
            ? Tag(h, "Uncommitted", { tone: "accent" }).class("ml-auto")
            : Tag(h, "Committed", { hook: "tag tag-quiet" }).class("ml-auto"),
        ),
      h.ul
        .class("files")
        .attr("role", "listbox")
        .attr("aria-label", "Changed files")
        .children(
          files.map((file) =>
            h.li.key(file.path).children(
              h.button
                .class(
                  "file flex w-full cursor-pointer items-baseline gap-3 border-b border-line px-page py-2 text-left font-mono text-12",
                  file.path === picked.path
                    ? "file-on bg-here text-strong"
                    : "text-ink hover:bg-hover",
                )
                .attr("type", "button")
                .attr("role", "option")
                .attr("aria-selected", file.path === picked.path ? "true" : "false")
                .on("click", AppMessage.PickedFile({ id, path: file.path }))
                .children(
                  h.span
                    .class("file-status w-2 flex-none text-muted")
                    .attr("title", file.status)
                    .children(statusText[file.status]),
                  h.span
                    .class("file-path min-w-0 flex-1 wrap-anywhere")
                    .children(
                      h.span
                        .class("file-dir text-muted")
                        .children(
                          file.path.includes("/")
                            ? file.path.slice(0, file.path.lastIndexOf("/") + 1)
                            : "",
                        ),
                      file.path.slice(file.path.lastIndexOf("/") + 1),
                    ),
                  h.span
                    .class("file-counts flex flex-none gap-2")
                    .children(Counts(h, file.added, file.removed, "−")),
                ),
            ),
          ),
        ),
    ),
    h.div
      .class("changes-diff flex min-h-0 flex-1 flex-col bg-stage")
      .children(
        h.div
          .class("changes-diff-head border-b border-line px-page py-2 text-strong wrap-anywhere")
          .children(h.span.class("mono font-mono text-12").children(picked.path)),
        Diff(h, picked),
      ),
  )
}

/**
 * An agent's page is its terminal. The header is one row: title, where it
 * runs, a "Changes" toggle and the menu. The changes open beside the
 * terminal where there is room (a container query), else in its place.
 */
export const AgentView = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  tab: AgentTab,
) => {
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
  const wide = mainIsWide(model)
  return h.div.class("view view-work view-agent ground flex h-full min-h-0 flex-col").children(
    Bar(h, {
      title: titleOf(terminal),
      meta,
      back: model.narrow ? { href: href(agentsRoute), label: "Agents" } : null,
      controls: [
        terminal.program === "claude" &&
          Segmented(h, {
            label: "Show",
            hook: "view-toggle",
            items: (["chat", "terminal"] as const).map((view) => ({
              label: view === "chat" ? "Chat" : "Terminal",
              on: viewOf(model, terminal) === view,
              message: AppMessage.ToggledAgentView({ id, view }),
              key: view,
            })),
          }).attr("title", "Chat or Terminal (⌘⇧J)"),
        terminal.program === "claude" &&
          files > 0 &&
          ButtonLink(h, href(agentRoute(id, changes ? "terminal" : "changes")), {
            hook: cx("toggle changes-toggle", changes && "toggle-on", foldClass),
            label: "Changes",
            badge: { text: String(files) },
            pressed: changes,
          }).attr("role", "button"),
        Button(h, {
          hook: cx("toggle split-toggle", foldClass),
          label: "Split",
          ...(kids > 0 ? { badge: { text: String(kids) } } : {}),
        })
          .attr("aria-keyshortcuts", "Meta+D Control+D")
          .attr("title", "Open a shell beside this terminal (⌘D)")
          .on("click", AppMessage.ClickedSplit({ id })),
        // The wide ⋯ carries the menu; folded below 520px, its twin also carries Changes and Split.
        MoreButton(
          h,
          `More for ${titleOf(terminal)}`,
          (x, y) => AppMessage.OpenedMenu({ target: `agent:${id}`, x, y }),
          cx("more-wide", foldClass),
        ),
        // The folded ⋯ shows only when the header has folded.
        MoreButton(
          h,
          `More for ${titleOf(terminal)}`,
          (x, y) => AppMessage.OpenedMenu({ target: `agentf:${id}`, x, y }),
          `more-fold ${unfoldClass}`,
        ),
      ],
    }),
    AgentWork(
      h,
      model,
      terminal,
      changes &&
        h.aside
          // Beside the terminal where the main area is 1200px or wider, else in its place.
          .class(
            "work-side flex min-w-0 flex-1 flex-col",
            wide && "resize-x overflow-hidden border-l border-line",
          )
          .attr("aria-label", "Changes")
          .children(Changes(h, model, terminal, detail)),
    ),
  )
}
