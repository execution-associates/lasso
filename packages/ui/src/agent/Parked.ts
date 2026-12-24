// A done agent's page (parked, in the code): its conversation, read from the
// session throne kept when it was marked done, without starting it again. Writing to it resumes it with the
// message as its first turn; Resume brings it back as it was.
import type { Html } from "@effect/ui/html"
import type { Parked, Terminal } from "@throne/protocol"
import { ago } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { agentsRoute, href } from "../routes.ts"
import { Bar, MoreButton } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { ChatView } from "./Chat.ts"

/** The address its chat goes by: not a terminal, so nothing typed reaches one. */
export const parkedAddress = (id: number): string => `parked:${id}`

/** The done agent an old link to an agent's page meant: the newest that was that terminal. */
export const parkedByAgentId = (parked: ReadonlyArray<Parked>, id: string): Parked | undefined =>
  parked.find((one) => one.name === id || one.address?.replaceAll("/", "~") === id)

/** A parked agent as the chat sees a quiet, finished terminal. */
export const parkedTerminal = (parked: Parked): Terminal => ({
  address: parkedAddress(parked.id),
  name: null,
  title: parked.title,
  cwd: parked.cwd,
  program: "claude",
  live: false,
  status: null,
  statusMs: null,
  turn: 0,
  labels: parked.labels,
  cols: 0,
  rows: 0,
  createdMs: parked.parkedMs,
  parent: null,
})

export const ParkedView = (h: Html.H<AppMessage>, model: AppModel, parked: Parked) =>
  h.div.class("view view-parked flex min-h-full min-w-0 flex-col").children(
    Bar(h, {
      title: parked.title,
      meta: [
        `done ${ago(model.now, parked.parkedMs)}`,
        ...(parked.machine ? [parked.machine] : []),
      ],
      back: { href: href(agentsRoute), label: "Agents" },
      controls: [
        Button(h, { kind: "primary", label: "Resume", hook: "parked-resume" }).on(
          "click",
          AppMessage.ClickedResume({ id: parked.id }),
        ),
        MoreButton(h, `More for ${parked.title}`, (x, y) =>
          AppMessage.OpenedMenu({ target: `parked:${parked.id}`, x, y }),
        ),
      ],
    }),
    parked.session
      ? ChatView(h, model, parkedTerminal(parked))
      : h.p
          .class("empty max-w-prose p-6 text-13 text-muted")
          .children(
            "This agent was marked done before throne kept its session, so its conversation cannot be shown here. Resume brings it back.",
          ),
  )
