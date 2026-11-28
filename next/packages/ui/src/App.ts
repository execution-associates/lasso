import { Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema, Stream } from "effect"
import { attention, byProject, Fleet, fleetChanges, titleOf } from "./domain/fleet.ts"
import { TerminalPane } from "./terminal/TerminalPane.ts"

const AppMessage = UiSchema.TaggedEnum({
  ChangedFleet: { fleet: Fleet },
  ClickedTerminal: { address: Schema.String },
})

const empty: Fleet = { core: "", connected: false, terminals: [] }

export const App = Html.component({
  name: "App",
  model: Schema.Struct({
    fleet: Fleet,
    focused: Schema.NullOr(Schema.String),
  }),
  message: AppMessage,
}).make({
  init: () => ({ fleet: empty, focused: null }),
  update: {
    ChangedFleet: ($, { fleet }) => {
      const live = fleet.terminals.filter((terminal) => terminal.live)
      const still = live.some((terminal) => terminal.address === $.model.focused)
      return $.evolve({
        fleet,
        focused: still ? $.model.focused : (live[0]?.address ?? null),
      })
    },
    ClickedTerminal: ($, { address }) => $.evolve({ focused: address }),
  },
  subscriptions: () => [
    Subscription.make("fleet", "live", () =>
      fleetChanges.pipe(Stream.map((fleet) => AppMessage.ChangedFleet({ fleet }))),
    ),
  ],
  view: (h, model) => {
    const focused = model.fleet.terminals.find(
      (terminal) => terminal.address === model.focused,
    )
    return h.div.class("deck").children(
      h.nav.class("strip").children(
        byProject(model.fleet.terminals).map((project) =>
          h.div.class("strip-project").children(
            h.span.class("strip-name").children(project.name),
            project.terminals.map((terminal) =>
              h.button
                .class(
                  terminal.address === model.focused ? "chip chip-focused" : "chip",
                )
                .attr("data-attention", attention(terminal))
                .on("click", AppMessage.ClickedTerminal({ address: terminal.address }))
                .children(h.span.class("dot"), titleOf(terminal)),
            ),
          ),
        ),
        h.span
          .class("strip-core")
          .children(model.fleet.connected ? model.fleet.core : "herdr-core is not connected"),
      ),
      h.main.class("stage").children(
        focused
          ? TerminalPane(h, { key: focused.address, props: { address: focused.address } })
          : h.p.class("stage-empty").children("No terminals are running."),
      ),
      h.footer.class("bar").children(
        focused
          ? [
              h.span.children(focused.address),
              h.span.children(focused.program ?? ""),
              h.span.class("bar-cwd").children(focused.cwd ?? ""),
              h.span.children(focused.status?.msg ?? focused.status?.state ?? ""),
            ]
          : [],
      ),
    )
  },
})
