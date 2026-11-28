import type { Html } from "@effect/ui/html"
import { AppMessage } from "../messages.ts"
import { buttonClass } from "../ui/Button.ts"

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
      ["Alt J", "The inbox: what needs you, one at a time"],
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
    .class(
      "help dialog m-auto w-dialog flex-col overflow-hidden border border-faint bg-surface-deep p-0 text-ink shadow-float open:flex",
      "backdrop:bg-surface-deep/70",
    )
    .attr("aria-labelledby", "help-title")
    .modal(true)
    .on("cancel", AppMessage.ClosedHelp())
    .children(
      h.div
        .class(
          "help-head flex flex-none items-center justify-between gap-3 border-b border-line py-2 pl-4 pr-2",
        )
        .children(
          h.h2
            .id("help-title")
            .class("help-title text-16 font-medium text-strong")
            .children("Keyboard shortcuts"),
          h.button
            .class("button button-small button-quiet", buttonClass("quiet"))
            .attr("type", "button")
            .on("click", AppMessage.ClosedHelp())
            .children("Close"),
        ),
      h.div.class("help-groups grid min-h-0 gap-4 overflow-y-auto px-4 pb-4 pt-2").children(
        groups.map((group) =>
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
    )
