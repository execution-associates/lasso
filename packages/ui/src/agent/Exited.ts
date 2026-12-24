// An agent whose terminal finished: claude exited and nothing took its place
// (agents from before a shell stayed after it, or a resume that failed). Its
// last screen, Resume (its own conversation, in a new terminal in its folder)
// and a plain shell there. "Gone" is only for what was closed or never was.
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Terminal } from "@throne/protocol"
import { Effect, Schema, Stream } from "effect"
import { titleOf } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import { agentsRoute, href } from "../routes.ts"
import { Bar } from "../ui.ts"
import { Button } from "../ui/Button.ts"

/**
 * Fills its node with the terminal's last screen, as plain text (it is the
 * agent's output: data, never markup). Says so when there is none to read.
 */
export const LastScreen = Mount.makeStream(
  "ExitedLastScreen",
  { args: { address: Schema.String } },
  (node: HTMLElement, { address }) =>
    Stream.callback<never>(
      Effect.fnUntraced(function* () {
        yield* Effect.sync(() => {
          void fetch("/api/agents/read", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ agent: address, lines: 40 }),
          })
            .then(async (answer) => (answer.ok ? ((await answer.json()) as unknown) : undefined))
            .then((body) => {
              const text =
                typeof body === "object" && body !== null && "text" in body
                  ? String((body as { text: unknown }).text ?? "")
                  : typeof body === "string"
                    ? body
                    : ""
              node.textContent =
                text.trimEnd() === "" ? "Its last screen is not kept." : text.trimEnd()
            })
            .catch(() => {
              node.textContent = "Its last screen could not be read."
            })
        })
      }),
    ),
)

export const ExitedView = (h: Html.H<AppMessage>, terminal: Terminal) => {
  const agent = terminal.labels["throne.kind"] === "agent"
  const title = titleOf(terminal)
  return h.div.class("view view-exited flex min-h-full min-w-0 flex-col").children(
    Bar(h, {
      title,
      meta: [agent ? "Claude exited" : "Finished", ...(terminal.cwd ? [terminal.cwd] : [])],
      back: { href: href(agentsRoute), label: "Agents" },
      controls: [
        agent &&
          Button(h, { kind: "primary", label: "Resume", hook: "exited-resume" }).on(
            "click",
            AppMessage.ClickedResumeExited({ address: terminal.address }),
          ),
        terminal.cwd &&
          Button(h, { label: "Open a shell here", hook: "exited-shell" }).on(
            "click",
            AppMessage.ClickedShellHere({ address: terminal.address }),
          ),
      ],
    }),
    h.div.class("flex min-h-0 flex-1 flex-col gap-3 p-6 max-md:p-3").children(
      h.p
        .class("exited-note max-w-prose text-13 text-muted")
        .children(
          agent
            ? "Claude exited and its terminal finished. Resume brings its conversation back in the same folder."
            : "Its command finished.",
        ),
      h.pre
        .class(
          "exited-screen min-h-0 flex-1 overflow-auto rounded-surface border border-line bg-plate p-3 font-mono text-12 whitespace-pre text-ink",
        )
        .attr("aria-label", "Its last screen")
        .onMount(LastScreen({ address: terminal.address }))
        .children("Reading its last screen…"),
    ),
  )
}
