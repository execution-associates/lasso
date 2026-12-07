import type { Html } from "@effect/ui/html"
import type { Changes as FolderChanges, Terminal } from "@lasso/protocol"
import { UsageStrip } from "../shell/Usage.ts"
import { type DiffFile, parseDiff } from "../domain/diff.ts"
import { endLabel, idOf, machineOf, parkable, projectOf, titleOf } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, hasClaudeSession, viewOf } from "../model.ts"
import { agentsRoute, type AgentTab, href } from "../routes.ts"
import { Bar } from "../ui.ts"
import { Icon } from "../icons.ts"
import { Tag } from "../ui/Badge.ts"
import { Button, HeaderMenuButton, RemoteLink } from "../ui/Button.ts"
import { Loading } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { agentOverflow } from "../shell/header.ts"
import { Counts, DiffTable } from "./Chat.ts"
import { ModPanes } from "./ModPanes.ts"
import { filesRoot, paneHasChanges, paneTabs, PaneWork } from "./Pane.ts"
import { ChatOrLoading } from "./ChatLoading.ts"
import { Screen } from "./Screen.ts"
import { horizontalOf, sideOpen } from "../domain/pane.ts"
import { PaneToggle } from "../ui/PaneToggle.ts"

const statusText = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
} as const

/** One changed file with its part of the diff, as text, and its counts. */
export interface FileChange {
  readonly path: string
  readonly status: keyof typeof statusText
  readonly added: number
  readonly removed: number
  readonly diff: string
}

/** How many diff lines are drawn for one file. */
const drawnLines = 4000

const textOf = (file: DiffFile | undefined): string =>
  (file?.lines ?? [])
    .slice(0, drawnLines)
    .map((line) =>
      line.kind === "added"
        ? `+${line.text}`
        : line.kind === "removed"
          ? `-${line.text}`
          : line.kind === "context"
            ? ` ${line.text}`
            : line.text,
    )
    .join("\n")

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
      diff: textOf(diff),
    }
  })
}

/** One file's part of the diff, a line per row, its gutter saying + or − so hue is never the only cue. */
const Diff = (h: Html.H<AppMessage>, change: FileChange) =>
  h.div
    .class("diff overflow-x-auto")
    .attr("role", "region")
    .attr("aria-label", `Diff of ${change.path}`)
    .attr("tabindex", "0")
    .children(DiffTable(h, change.diff, "−"))

/**
 * The Changes tab: the files the agent changed, each a row that unfolds its
 * diff beneath it (several at once), as lasso 8 had them. They start folded;
 * Expand all and Collapse all act on every one.
 */
export const Changes = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const id = idOf(terminal)
  const changes = model.world.changes[terminal.address]
  const empty = (text: string) =>
    h.div
      .class("changes-empty px-page py-6")
      .children(h.p.class("empty text-13 text-muted").children(text))
  if (!changes)
    return h.div.class("changes-empty px-page py-6").children(Loading(h, "Loading its changes…"))
  if (!changes.repository) return empty("Its folder is not in a git repository.")
  const files = fileChanges(changes)
  if (files.length === 0) return empty("No changes in its folder.")
  const open = model.diffsOpen[id] ?? []
  const allOpen = files.every((file) => open.includes(file.path))
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  return h.div.class("changes flex min-h-0 flex-1 flex-col").children(
    h.div
      .class("changes-summary flex flex-none items-center gap-3 border-b border-line px-page py-2")
      .children(
        h.span
          .class("label flex-none font-label text-11 tracking-label whitespace-nowrap text-muted")
          .children(`${files.length} files`),
        h.span.class("flex flex-none gap-2").children(Counts(h, added, removed, "−")),
        // The branch takes what room is left, cut short before Expand all.
        h.span
          .class("min-w-0 flex-1")
          .children(
            changes.branch !== null &&
              Tag(h, changes.branch, { hook: "tag tag-quiet" })
                .class("max-w-full truncate-1 align-middle")
                .attr("title", changes.branch),
          ),
        Button(h, {
          kind: "link",
          label: allOpen ? "Collapse all" : "Expand all",
          hook: "changes-all",
        })
          .class("flex-none")
          .on(
            "click",
            AppMessage.SetDiffsOpen({ id, paths: allOpen ? [] : files.map((file) => file.path) }),
          ),
      ),
    h.ul
      .class("files changes-files min-h-0 flex-1 overflow-auto")
      .attr("aria-label", "Changed files")
      .children(
        files.map((file) => {
          const unfolded = open.includes(file.path)
          return h.li
            .key(file.path)
            .class("border-b border-line")
            .children(
              h.button
                .class(
                  "file flex w-full cursor-pointer items-baseline gap-2 px-page py-2 text-left font-mono text-12 hover:bg-hover",
                  unfolded ? "file-on text-strong" : "text-ink",
                )
                .attr("type", "button")
                .attr("aria-expanded", unfolded ? "true" : "false")
                .attr("title", unfolded ? "Fold its diff" : "Show its diff")
                .on("click", AppMessage.ToggledDiff({ id, path: file.path }))
                .children(
                  h.span
                    .class(
                      // On the first line of a path that wraps, beside its start.
                      "file-caret grid h-lh flex-none self-start place-items-center text-muted transition-transform [&_svg]:size-3",
                      unfolded && "rotate-90",
                    )
                    .attr("aria-hidden", "true")
                    .children(Icon(h, "chevron")),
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
              // A diff is a file's contents: it sits on the solid ground the Files viewer has.
              unfolded &&
                h.div.class("changes-diff bg-surface-deep").children(
                  Diff(h, file),
                  terminal.cwd &&
                    h.div.class("changes-diff-foot flex justify-end px-page py-1").children(
                      Button(h, {
                        kind: "link",
                        label: "Open in Files",
                        hook: "changes-open-file",
                      }).on(
                        "click",
                        AppMessage.OpenedChangeInFiles({
                          path: file.path.startsWith("/")
                            ? file.path
                            : `${terminal.cwd.replace(/\/$/, "")}/${file.path}`,
                        }),
                      ),
                    ),
                ),
            )
        }),
      ),
  )
}

/**
 * An agent's page is its pane. The header is one row: title, where it runs,
 * Chat or Terminal, the pane's button and the menu.
 */
export const AgentView = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  _tab: AgentTab,
) => {
  const id = idOf(terminal)
  const folder = model.world.changes[terminal.address]
  const machine = machineOf(terminal.address) ?? (model.world.core || "this machine")
  const branch = terminal.labels["lasso.branch"] ?? folder?.branch ?? undefined
  const meta = [projectOf(terminal).split(" · ")[0] ?? "", ...(branch ? [branch] : []), machine]
  const changed = model.world.changes[terminal.address]
  const hasChanges = paneHasChanges(model, id, terminal)
  // Whether its side area shows, for the header's pane button to say.
  const pane = model.panes[id]
  const tabs = paneTabs(model, id)
  const paneOpen = model.narrow ? pane?.phone === "side" : sideOpen(pane, tabs)
  const count = changed?.files.length ?? 0
  // What of the header's group folds into its ⋯ at this width.
  const folded = agentOverflow(model, terminal)
  // data-landing: where the palette's pick puts the keys (FocusLanding).
  const page = h.div
    .class("view view-work view-agent ground flex h-full min-h-0 flex-col")
    .attr("data-landing", id)
  return page.children(
    Bar(h, {
      title: titleOf(terminal),
      meta,
      back: model.narrow ? { href: href(agentsRoute), label: "Agents" } : null,
      // Its title renames it: a double or right click, edited in place.
      rename: {
        start: AppMessage.StartedRename({ id }),
        editing:
          model.renaming?.inline === true && model.renaming.id === id
            ? {
                draft: model.renaming.draft,
                typed: (text) => AppMessage.TypedRename({ text }),
                save: AppMessage.SubmittedRename(),
                cancel: AppMessage.CancelledRename(),
                ai: AppMessage.NamedWithAi(),
              }
            : null,
      },
      controls: [
        // A phone has the Chat only, so nothing to choose.
        !model.narrow &&
          hasClaudeSession(terminal) &&
          Segmented(h, {
            label: "Show",
            hook: "mode-toggle",
            items: (["chat", "terminal"] as const).map((view) => ({
              label: view === "chat" ? "Chat" : "Terminal",
              icon: view,
              on: viewOf(model, terminal) === view,
              message: AppMessage.ToggledAgentView({ id, view }),
            })),
          }),
        // Its pane: the side area put away, or shown again. A phone's switch under the header does that.
        !model.narrow &&
          PaneToggle(h, {
            shown: paneOpen,
            // What waits there besides its Files.
            tabs: tabs.filter((tab) => tab !== "files").length,
            beside: horizontalOf(pane, model.atLeast1024),
            message: AppMessage.ToggledPane({ page: id }),
          }),
        // Remote control on: the session's own page on claude.ai.
        typeof model.remote[terminal.address] === "string" &&
          !folded.includes("remote") &&
          RemoteLink(h, model.remote[terminal.address]!),
        // Archive is how an agent ends; Delete, which keeps nothing to resume, is its right click.
        parkable(terminal) &&
          !folded.includes("park") &&
          Button(h, { kind: "icon", icon: "park", hook: "agent-park", ariaLabel: "Archive" })
            .attr(
              "title",
              "Archive: end its terminal, keep its conversation to resume later · right-click to delete",
            )
            .on("click", AppMessage.ChoseMenu({ target: `agent:${id}`, id: "park" }))
            .on(
              "contextmenu",
              ({ x, y }) => AppMessage.OpenedMenu({ target: `park:${id}`, x, y }),
              {
                preventDefault: true,
              },
            ),
        !parkable(terminal) &&
          !folded.includes("close") &&
          Button(h, {
            kind: "icon",
            icon: "close-agent",
            hook: "agent-close",
            ariaLabel: endLabel(terminal),
          })
            .attr("title", endLabel(terminal))
            .on("click", AppMessage.ChoseMenu({ target: `agent:${id}`, id: "close" })),
        // The menu holds every action but the view.
        folded.length > 0 &&
          HeaderMenuButton(h, `More for ${titleOf(terminal)}`, (x, y) =>
            // Its own target: a row's right click on this same agent opens the row's menu.
            AppMessage.OpenedMenu({ target: `agentf:${id}`, x, y }),
          ),
      ],
    }),
    // A phone's usage bar under the header, on the chat.
    model.narrow && viewOf(model, terminal) === "chat" && UsageStrip(h, model),
    // Other mods' panes, mirrored by the lasso mod, above the chat (the terminal draws its own).
    viewOf(model, terminal) === "chat" &&
      h.section
        .key(`panes-${terminal.address}`)
        .class("mod-panes flex-none border-b border-line bg-plate")
        .attr("aria-label", "Mod panes")
        .onMount(ModPanes({ address: terminal.address })),
    // The work: the agent, and its side area of tabs beside or below it.
    h.div.class("agent-body relative flex min-h-0 flex-1").children(
      PaneWork(h, model, {
        page: id,
        host: terminal,
        mainLabel: "Agent",
        main:
          viewOf(model, terminal) === "chat"
            ? ChatOrLoading(h, model, terminal)
            : Screen(h, model, terminal),
        files: filesRoot(model, terminal),
        ...(hasChanges ? { changes: () => Changes(h, model, terminal), changed: count } : {}),
      }),
    ),
  )
}
