import type { Html } from "@effect/ui/html"
import { AppMessage } from "../messages.ts"

const groups: ReadonlyArray<{
  readonly title: string
  readonly keys: ReadonlyArray<readonly [string, string]>
}> = [
  {
    title: "Anywhere",
    keys: [
      ["⌘K", "Jump to an agent, a bot or a setting"],
      ["⌘O", "New Git agent"],
      ["⌘⇧O", "New Scratch agent"],
      ["⌘I", "New terminal"],
      ["⌘D", "Split: a shell beside the agent on screen"],
      ["⌘⇧Enter", "Expand the focused split over the others, or restore"],
      ["⌘⇧J", "An agent: Chat or Terminal"],
      ["Esc", "In an agent's chat while it works: interrupt"],
      ["/", "In an agent's chat: Claude Code's commands"],
      ["Alt J", "Next thing that needs you"],
      ["⌘B", "Hide or show the sidebar"],
      ["⌘⇧L", "Appearance: System, Light, Dark"],
      ["?", "These keys"],
      ["Esc", "Close a menu, the palette or this"],
    ],
  },
  {
    title: "On Now",
    keys: [
      ["j / k", "Next or previous card"],
      ["1 to 9", "Pick that option on the card"],
      ["y / d", "Allow or deny, approve or decline"],
      ["Enter", "Open the card's agent or thread"],
      ["n", "New agent"],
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

/** The keyboard shortcuts, opened with ?, closed with Esc. */
export const Help = (h: Html.H<AppMessage>) =>
  h.dialog
    .class("help")
    .attr("aria-labelledby", "help-title")
    .modal(true)
    .on("cancel", AppMessage.ClosedHelp())
    .children(
      h.div
        .class("help-head")
        .children(
          h.h2.id("help-title").class("help-title").children("Keyboard shortcuts"),
          h.button
            .class("button button-small button-quiet")
            .attr("type", "button")
            .on("click", AppMessage.ClosedHelp())
            .children("Close"),
        ),
      h.div.class("help-groups").children(
        groups.map((group) =>
          h.section
            .key(group.title)
            .class("help-group")
            .children(
              h.h3.class("help-group-title").children(group.title),
              h.dl.class("help-keys").children(
                group.keys.map(([key, what]) =>
                  h.div
                    .key(key)
                    .class("help-row")
                    .children(h.dt.children(h.kbd.children(key)), h.dd.children(what)),
                ),
              ),
            ),
        ),
      ),
    )
