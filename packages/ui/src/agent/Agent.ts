import type { Html } from "@effect/ui/html"
import type { Changes as FolderChanges, Terminal } from "@lasso/protocol"
import { UsageStrip } from "../shell/Usage.ts"
import { type DiffFile, parseDiff } from "../domain/diff.ts"
import { childrenOf, idOf, machineOf, parkable, projectOf, titleOf } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, hasClaudeSession, shownWorld, viewOf } from "../model.ts"
import { agentsRoute, type AgentTab, href } from "../routes.ts"
import { Bar, MoreButton } from "../ui.ts"
import { Tag } from "../ui/Badge.ts"
import { Button, RemoteLink } from "../ui/Button.ts"
import { Loading } from "../ui/Loading.ts"
import { ModeMenu } from "../ui/ModeMenu.ts"
import { agentOverflow } from "../shell/header.ts"
import { Counts, DiffTable } from "./Chat.ts"
import { ModPanes } from "./ModPanes.ts"
import { AgentWork } from "./Splits.ts"
import { FilesFace } from "../files/FilesFace.ts"
import { RightSidebar } from "../shell/RightSidebar.ts"
import { agentAsks } from "../domain/agentAsks.ts"
import { closedMs, closedWords, undoable } from "../domain/chat.ts"
import { ago } from "../domain/time.ts"
import { AskCard } from "../now/Cards.ts"
import { Kicker } from "../ui/Kicker.ts"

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
    .class("diff min-h-0 flex-1 overflow-auto")
    .attr("role", "region")
    .attr("aria-label", `Diff of ${change.path}`)
    .attr("tabindex", "0")
    .children(DiffTable(h, change.diff, "−"))

/** The Changes tab: the files the agent changed, and the selected one's diff. */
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
  // No file's path is empty, so that is the diff closed: only the list shows.
  const closed = model.files[id] === ""
  const picked = closed
    ? undefined
    : (files.find((file) => file.path === model.files[id]) ?? files[0]!)
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  return h.div.class("changes flex min-h-0 flex-1 flex-col bg-plate").children(
    h.div
      .class(
        "changes-files overflow-auto border-b border-line",
        picked ? "max-h-1/3 flex-none" : "min-h-0 flex-1",
      )
      .children(
        h.div
          .class("changes-summary flex items-center gap-3 border-b border-line px-page py-2")
          .children(
            h.span
              .class("label font-label text-11 tracking-label text-muted")
              .children(`${files.length} files`),
            Counts(h, added, removed, "−"),
            changes.branch !== null
              ? Tag(h, changes.branch, { hook: "tag tag-quiet" }).class("ml-auto")
              : false,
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
                    file.path === picked?.path
                      ? "file-on bg-here text-strong"
                      : "text-ink hover:bg-hover",
                  )
                  .attr("type", "button")
                  .attr("role", "option")
                  .attr("aria-selected", file.path === picked?.path ? "true" : "false")
                  // The open file's own row closes its diff again.
                  .on(
                    "click",
                    AppMessage.PickedFile({
                      id,
                      path: file.path === picked?.path ? "" : file.path,
                    }),
                  )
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
    picked &&
      h.div.class("changes-diff flex min-h-0 flex-1 flex-col bg-stage").children(
        h.div
          .class(
            "changes-diff-head flex items-center gap-2 border-b border-line px-page py-2 text-strong",
          )
          .children(
            h.span
              .class("mono min-w-0 flex-1 font-mono text-12 wrap-anywhere")
              .children(picked.path),
            terminal.cwd &&
              Button(h, { kind: "link", label: "Open in Files", hook: "changes-open-file" }).on(
                "click",
                AppMessage.OpenedChangeInFiles({
                  path: picked.path.startsWith("/")
                    ? picked.path
                    : `${terminal.cwd.replace(/\/$/, "")}/${picked.path}`,
                }),
              ),
            Button(h, {
              kind: "icon",
              icon: "close",
              ariaLabel: "Close the diff",
              hook: "changes-close-diff",
            })
              .attr("title", "Close the diff")
              .on("click", AppMessage.PickedFile({ id, path: "" })),
          ),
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
  _tab: AgentTab,
) => {
  const id = idOf(terminal)
  const folder = model.world.changes[terminal.address]
  const machine = machineOf(terminal.address) ?? (model.world.core || "this machine")
  const branch = terminal.labels["lasso.branch"] ?? folder?.branch ?? undefined
  const kids = childrenOf(model.world, terminal.address).length
  const meta = [projectOf(terminal).split(" · ")[0] ?? "", ...(branch ? [branch] : []), machine]
  // Where a split's terminals go, as AgentWork places them: the icon draws that.
  const chosen = model.splits[id]?.orientation
  const beside = chosen === undefined ? model.atLeast1024 : chosen === "beside"
  // The sidebar on screen: a phone's only while asked for, a desktop's as kept.
  const shownSidebar = model.narrow ? model.sidebarPhone : model.sidebar.open
  // What of the header's group folds into its ⋯ at this width.
  const folded = agentOverflow(model, terminal)
  // Its asks waiting on the person: the header's count, which opens them in the sidebar.
  const asking = agentAsks(shownWorld(model), terminal).open.length
  const onAsks = shownSidebar && model.sidebar.agentTab === "asks"
  return h.div.class("view view-work view-agent ground flex h-full min-h-0 flex-col").children(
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
              }
            : null,
      },
      controls: [
        // A phone has the Chat only, so nothing to choose.
        !model.narrow &&
          hasClaudeSession(terminal) &&
          ModeMenu(h, {
            key: `mode-${id}`,
            props: {
              label: "Show",
              current: viewOf(model, terminal),
              items: [
                { value: "chat", label: "Chat" },
                { value: "terminal", label: "Terminal" },
              ],
            },
            onEmit: {
              Chose: ({ value }) =>
                AppMessage.ToggledAgentView({ id, view: value === "chat" ? "chat" : "terminal" }),
            },
          }),
        !model.narrow &&
          !folded.includes("split") &&
          Button(h, {
            // With terminals open it carries their count like Changes does.
            kind: kids > 0 ? "secondary" : "icon",
            icon: beside ? "beside" : "below",
            hook: "toggle split-toggle",
            ariaLabel: kids > 0 ? `Split, ${kids} open` : "Split",
            ...(kids > 0 ? { label: String(kids) } : {}),
          })
            .attr("aria-keyshortcuts", "Meta+D Control+D")
            .attr(
              "title",
              `Split: a terminal ${beside ? "beside" : "below"} · right-click for more`,
            )
            .on("click", AppMessage.ClickedSplit({ id }))
            .on(
              "contextmenu",
              ({ x, y }) => AppMessage.OpenedMenu({ target: `split:${id}`, x, y }),
              {
                preventDefault: true,
              },
            ),
        // Its asks: the count of those open, opening the sidebar's Asks tab (closing it when on it).
        Button(h, {
          kind: asking > 0 ? "secondary" : "icon",
          icon: "asks",
          hook: "toggle agent-asks-toggle",
          ariaLabel: asking > 0 ? `Asks, ${asking} open` : "Asks",
          pressed: onAsks,
          ...(asking > 0 ? { label: String(asking) } : {}),
        })
          .attr(
            "title",
            asking === 0
              ? "Its asks"
              : `${asking} ${asking === 1 ? "ask waits" : "asks wait"} on you`,
          )
          .on(
            "click",
            onAsks
              ? AppMessage.ToggledSidebar()
              : AppMessage.PickedSidebarTab({ kind: "agent", tab: "asks" }),
          ),
        // The sidebar's toggle is the footer's; a phone, with no footer toggle, keeps one here.
        model.narrow &&
          Button(h, {
            kind: "icon",
            icon: "threads",
            hook: "toggle sidebar-toggle",
            ariaLabel: shownSidebar ? "Hide the sidebar" : "Show the sidebar",
            pressed: shownSidebar,
          })
            .attr("aria-keyshortcuts", "Meta+Backslash Control+Backslash")
            .attr("title", `${shownSidebar ? "Hide" : "Show"} the files (⌘\\)`)
            .on("click", AppMessage.ToggledSidebar()),
        // Remote control on: the session's own page on claude.ai.
        typeof model.remote[terminal.address] === "string" &&
          !folded.includes("remote") &&
          RemoteLink(h, model.remote[terminal.address]!),
        parkable(terminal) &&
          !folded.includes("park") &&
          Button(h, { kind: "icon", icon: "park", hook: "agent-park", ariaLabel: "Park" })
            .attr("title", "Mark done: end its terminal, keep its conversation to resume later")
            .on("click", AppMessage.ChoseMenu({ target: `agent:${id}`, id: "park" })),
        !folded.includes("close") &&
          Button(h, { kind: "icon", icon: "close-agent", hook: "agent-close", ariaLabel: "Close" })
            .attr("title", "Close")
            .on("click", AppMessage.ChoseMenu({ target: `agent:${id}`, id: "close" })),
        // The ⋯ only when the group did not fit, holding just what folded.
        folded.length > 0 &&
          MoreButton(h, `More for ${titleOf(terminal)}`, (x, y) =>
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
    // The work, and the right sidebar beside it (over it on a tablet, the whole screen on a phone).
    h.div
      .class("agent-body relative flex min-h-0 flex-1")
      .children(
        AgentWork(h, model, terminal),
        (model.narrow ? model.sidebarPhone : model.sidebar.open) &&
          AgentSidebar(h, model, terminal),
      ),
  )
}

/**
 * An agent's right sidebar: its Files, rooted at the folder of the pane last
 * focused (a split's terminal its own), on the agent's machine.
 */
const AgentSidebar = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  const focused = model.focusedPane
  const pane =
    focused !== null && focused !== terminal.address
      ? childrenOf(model.world, terminal.address).find((kid) => kid.address === focused)
      : undefined
  const at = pane ?? terminal
  const ask = model.openAsk
  // Changes: the agent's folder's, its count on the tab; only where there is a repository.
  const changed = model.world.changes[terminal.address]
  const count = changed?.files.length ?? 0
  const asks = agentAsks(shownWorld(model), terminal)
  const tab =
    model.sidebar.agentTab === "asks"
      ? "asks"
      : model.sidebar.agentTab === "changes" && changed?.repository !== false
        ? "changes"
        : "files"
  // A file an agent asked to show is this page's when it came from this agent or its panes.
  const mine =
    ask !== null &&
    (ask.terminal === null ||
      ask.terminal === terminal.address ||
      childrenOf(model.world, terminal.address).some((kid) => kid.address === ask.terminal))
  return RightSidebar(h, {
    label: `${titleOf(terminal)}'s sidebar`,
    tabs: [
      { id: "files", label: "Files", icon: "folder" },
      ...(changed === undefined || changed.repository
        ? [
            {
              id: "changes" as const,
              label: "Changes",
              icon: "changes" as const,
              ...(count > 0 ? { count } : {}),
            },
          ]
        : []),
      {
        id: "asks",
        label: "Asks",
        icon: "asks",
        ...(asks.open.length > 0 ? { count: asks.open.length } : {}),
      },
    ],
    active: tab,
    width: model.sidebar.width,
    dragging: model.sidebarDrag,
    picked: (picked) => AppMessage.PickedSidebarTab({ kind: "agent", tab: picked }),
    close: AppMessage.ToggledSidebar(),
    dragStart: AppMessage.StartedSidebarDrag(),
    dragTo: (width) => AppMessage.DraggedSidebar({ width }),
    dragEnd: AppMessage.EndedSidebarDrag(),
    reset: AppMessage.ResetSidebarWidth(),
    nudge: (by) => AppMessage.NudgedSidebar({ by }),
    content:
      tab === "asks"
        ? AsksTab(h, model, asks)
        : tab === "changes"
          ? Changes(h, model, terminal)
          : at.cwd === null || at.cwd === undefined || at.cwd === ""
            ? h.p
                .class("px-3 py-2 text-13 text-muted")
                .children("Lasso does not know its folder yet.")
            : FilesFace(h, {
                key: `files-${terminal.address}`,
                props: {
                  host: machineOf(at.address) ?? null,
                  root: at.cwd,
                  request:
                    mine && ask !== null ? { seq: ask.seq, path: ask.path, line: ask.line } : null,
                },
                onEmit: { OpenedImage: ({ src }) => AppMessage.OpenedChatImage({ src }) },
              }),
  })
}

/**
 * The Asks tab: what the agent asked the person. The open ones are the
 * Inbox's own cards, answered here as there; below them, those settled in
 * the last week, each saying how it ended.
 */
const AsksTab = (h: Html.H<AppMessage>, model: AppModel, asks: ReturnType<typeof agentAsks>) => {
  if (asks.open.length === 0 && asks.closed.length === 0)
    return h.div
      .class("agent-asks-empty px-page py-6")
      .children(
        h.p
          .class("empty text-13 text-muted")
          .children(
            model.world.chat === "unknown"
              ? "Loading its asks…"
              : "It has not asked you anything. What it asks with ask_user lands here and in the Inbox.",
          ),
      )
  return h.div.class("agent-asks min-h-0 flex-1 overflow-auto").children(
    asks.open.length > 0 &&
      h.section
        .class("agent-asks-open flex flex-col gap-3 px-3 py-3")
        .attr("aria-label", "Waiting on you")
        .children(
          h.h3.children(Kicker(h, "Waiting on you", asks.open.length)),
          ...asks.open.map((ask) => AskCard(h, model, ask, false)),
        ),
    asks.closed.length > 0 &&
      h.section
        .class("agent-asks-closed flex flex-col", asks.open.length > 0 && "border-t border-line")
        .attr("aria-label", "Settled")
        .children(
          h.h3.class("px-page pt-3 pb-2").children(Kicker(h, "Settled", asks.closed.length)),
          h.ul.children(
            ...asks.closed.map((ask) =>
              h.li
                .key(ask.id)
                .class("agent-ask flex items-start gap-3 border-t border-line px-page py-2")
                .children(
                  h.div
                    .class("min-w-0 flex-1")
                    .children(
                      h.p.class("text-13 text-ink wrap-anywhere").children(ask.question),
                      h.p.class("text-12 text-muted wrap-anywhere").children(closedWords(ask)),
                    ),
                  undoable(ask, model.now)
                    ? Button(h, {
                        kind: "secondary",
                        label: "Undo",
                        hook: "agent-ask-reopen",
                        ariaLabel: "Undo dismissing it",
                      }).on("click", AppMessage.ClickedReopenAsk({ id: ask.id }))
                    : h.span
                        .class("flex-none font-mono text-11 text-muted")
                        .children(ago(model.now, closedMs(ask))),
                ),
            ),
          ),
        ),
  )
}
