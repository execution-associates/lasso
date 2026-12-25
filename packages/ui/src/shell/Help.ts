import type { Html } from "@effect/ui/html"
import { keyLabel } from "../domain/shortcuts.ts"
import { Icon } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import { buttonClass } from "../ui/Button.ts"
import { Modal } from "../ui/Modal.ts"

const groups = (): ReadonlyArray<{
  readonly title: string
  readonly keys: ReadonlyArray<readonly [string, string]>
}> => [
  {
    title: "Anywhere",
    keys: [
      [keyLabel("palette"), "Jump to an agent, a bot or a setting"],
      [keyLabel("git-agent"), "New Git agent"],
      [keyLabel("scratch-agent"), "New Scratch agent"],
      [keyLabel("terminal"), "New terminal"],
      [keyLabel("pane-terminal"), "A new terminal, a tab beside the agent on screen"],
      [keyLabel("turn-tabs"), "The agent's tabs: beside it or below it"],
      [
        keyLabel("expand"),
        "From its tabs: expand them over the agent; from the agent: hide or show its pane",
      ],
      [keyLabel("agent-view"), "An agent or a bot: Chat or Terminal"],
      ["Esc", "In an agent's chat while it works: interrupt"],
      ["/", "In an agent's chat: Claude Code's commands"],
      [keyLabel("inbox"), "The inbox: what needs you, one at a time (its key again closes it)"],
      [keyLabel("now"), "Now"],
      [keyLabel("new-task"), "New task: one line, on the area or project in view"],
      ["g n  ·  g p  ·  g l", "Now, Plan, Library"],
      [keyLabel("sidebar"), "Hide or show the sidebar"],
      [keyLabel("pane"), "Hide or show the pane beside an agent or a bot"],
      [keyLabel("mode"), "Appearance: System, Light, Dark"],
      [["?", keyLabel("help")].filter(Boolean).join("  ·  "), "These keys"],
      ["Esc", "Close a menu, the palette or this"],
    ],
  },
  {
    title: "On Now",
    keys: [
      ["j / k", "Next or previous card"],
      ["1 to 9", "Pick that option on the card"],
      ["y / d", "Allow or deny, approve or decline"],
      ["Enter", "Open the card's agent or bot"],
      ["n", "New agent"],
    ],
  },
  {
    title: "On Plan",
    keys: [
      ["j / k", "Next or previous row"],
      ["→", "Peek: a row's projects or tasks in place; a task's sheet"],
      ["← · Esc", "Fold the peek, or up a level"],
      ["Enter", "Open the area, the project or the task"],
      ["v", "On an area, a project or Tasks: list or board"],
      ["b", "Only what is blocked"],
      ["[ / ]", "The task's status, back or on"],
      ["→ · ←", "On Tasks: open or fold a group"],
      ["⌘ Enter", "In the New task box: add it and start an agent on it"],
    ],
  },
  {
    title: "In the weekly review",
    keys: [
      ["j / k", "Next or previous row"],
      ["1 – 9", "The row's action, as its list's head numbers them"],
      ["a", "Prune: cancel every stale todo"],
      ["Enter", "Open the task, or the update's project"],
    ],
  },
  {
    title: "In a chat, a terminal or the new-agent dialog",
    keys: [
      ["⌘ Enter", "Create the agent"],
      ["Enter", "Send"],
      ["Shift Enter", "New line in a message"],
    ],
  },
]

/** A shortcut's words to search: its keys spelled out too, so "cmd j" finds ⌘J. */
const searchText = (group: string, key: string, what: string) =>
  [
    group,
    what,
    key,
    key
      .replaceAll("⌘", " cmd command ")
      .replaceAll("⇧", " shift ")
      .replaceAll("Alt", " alt option ")
      .replaceAll("Esc", " escape "),
  ]
    .join(" ")
    .toLowerCase()

/** The groups with only the shortcuts every word of the query is found in. */
export const helpMatches = (query: string) => {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
  return groups()
    .map((group) => ({
      ...group,
      keys: group.keys.filter(([key, what]) => {
        if (key === "") return false
        const text = searchText(group.title, key, what)
        return words.every((word) => text.includes(word))
      }),
    }))
    .filter((group) => group.keys.length > 0)
}

/** The keyboard shortcuts, opened with ? or the footer's keys button; the field filters them as it is typed in. */
export const Help = (h: Html.H<AppMessage>, open: boolean, query: string) => {
  const shown = helpMatches(query)
  return Modal(h, {
    key: "help",
    open,
    onClose: AppMessage.ClosedHelp(),
    popupClass: "help flex max-h-full flex-col overflow-hidden",
    content: (dialog) => [
      h.div
        .class(
          "help-head flex flex-none items-center justify-between gap-3 border-b border-line py-2 pl-4 pr-2",
        )
        .children(
          dialog
            .title(h.h2.class("help-title text-16 font-medium text-strong"))
            .children("Keyboard shortcuts"),
          dialog
            .close(h.button.class("button button-small button-quiet", buttonClass("quiet")))
            .children("Close"),
        ),
      h.div
        .class("help-field flex flex-none items-center gap-3 border-b border-line px-4")
        .children(
          h.span.class("flex-none text-muted").children(Icon(h, "search")),
          // The field takes focus as the dialog opens, so typing filters at once.
          dialog
            .initialFocus(h.input)
            .class(
              "help-input min-w-0 flex-1 bg-transparent py-3 text-14 text-strong placeholder:text-muted focus:outline-none",
            )
            .attr("type", "search")
            .attr("aria-label", "Search shortcuts")
            .attr("autocomplete", "off")
            .attr("spellcheck", "false")
            .attr("placeholder", "Search shortcuts…")
            .value(query)
            .on("input", ({ value }) => AppMessage.ChangedHelpQuery({ value })),
        ),
      h.div.class("help-groups grid min-h-0 gap-4 overflow-y-auto px-4 pb-4 pt-2").children(
        shown.length === 0
          ? h.p.class("help-empty py-4 text-13 text-muted").children("No shortcut matches.")
          : false,
        shown.map((group) =>
          h.section
            .key(group.title)
            .class("help-group")
            .children(
              h.h3
                .class("help-group-title mb-1 mt-2 text-12 font-medium text-muted")
                .children(group.title),
              h.dl.class("help-keys").children(
                group.keys.map(([key, what]) =>
                  h.div
                    .key(key)
                    .class("help-row grid grid-cols-4 gap-3 border-b border-line py-1 text-13")
                    .children(
                      h.dt.children(h.kbd.children(key)),
                      h.dd.class("col-span-3").children(what),
                    ),
                ),
              ),
            ),
        ),
      ),
    ],
  })
}
