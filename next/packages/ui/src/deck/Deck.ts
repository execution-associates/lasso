import { Command, Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { attention, peeks, projectOf, summary, Terminal, titleOf } from "../domain/fleet.ts"
import { remember, remembered } from "../storage.ts"
import { TerminalPane } from "../terminal/TerminalPane.ts"

const peeksKey = "lasso.peeks"

export const DeckMessage = UiSchema.TaggedEnum({
  ClickedPeek: { address: Schema.String },
  PressedEnterOnPeek: { address: Schema.String },
  ClickedTogglePeeks: {},
})

export const DeckEvents = UiSchema.TaggedEnum({
  /** The person picked another terminal for the stage. */
  RequestedFocus: { address: Schema.String },
})

export const RememberPeeks = Command.make(
  "deck/RememberPeeks",
  { args: { open: Schema.Boolean } },
  ({ open }) =>
    Effect.sync(() => {
      remember(peeksKey, open ? "open" : "closed")
      return Component.noop
    }),
)

const DeckProps = Schema.Struct({
  terminals: Schema.Array(Terminal),
  /** The terminal on stage. */
  focused: Schema.String,
  seen: Schema.Record(Schema.String, Schema.Number),
})

/**
 * One terminal on stage at full size, and beside it live miniatures of the
 * others that are moving or need the person. A miniature only watches: it
 * never types into its terminal or resizes it.
 */
export const Deck = Html.component({
  name: "Deck",
  props: DeckProps,
  model: Schema.Struct({ peeksOpen: Schema.Boolean }),
  message: DeckMessage,
  events: DeckEvents,
}).make({
  init: ($) => $.set({ peeksOpen: remembered(peeksKey) !== "closed" }),
  update: {
    ClickedPeek: ($, { address }) => $.emit(DeckEvents.RequestedFocus({ address })),
    PressedEnterOnPeek: ($, { address }) => $.emit(DeckEvents.RequestedFocus({ address })),
    ClickedTogglePeeks: ($) =>
      $.evolve({ peeksOpen: (open) => !open }).run(
        RememberPeeks.make({ open: !$.model.peeksOpen }),
      ),
  },
  view: (h, model) => {
    const { terminals, focused, seen } = h.props
    const onStage = terminals.find((terminal) => terminal.address === focused)
    const others = peeks(terminals, seen, focused)
    const showing = model.peeksOpen && others.length > 0
    return h.div.class("deck").children(
      h.div.class(showing ? "deck-body deck-body-peeks" : "deck-body").children(
        TerminalPane(h, {
          key: focused,
          props: { address: focused, watching: false, cols: 0, rows: 0 },
        }),
        showing &&
          h.aside
            .class("peeks")
            .attr("aria-label", "Other terminals")
            .children(
              others.map((terminal) =>
                h.div
                  .class("peek")
                  .attr("role", "button")
                  .attr("tabindex", "0")
                  .attr("aria-label", `Put ${titleOf(terminal)} on stage`)
                  .attr("data-attention", attention(terminal))
                  .on("click", DeckMessage.ClickedPeek({ address: terminal.address }))
                  .on(
                    "keydown",
                    ({ key }) =>
                      key === "Enter"
                        ? DeckMessage.PressedEnterOnPeek({ address: terminal.address })
                        : undefined,
                    { preventDefault: true },
                  )
                  .children(
                    h.div
                      .class("peek-head")
                      .children(
                        h.span.class("dot"),
                        h.span
                          .class("peek-who")
                          .children(`${projectOf(terminal)} · ${titleOf(terminal)}`),
                        h.span.class("peek-text").children(summary(terminal)),
                      ),
                    TerminalPane(h, {
                      key: `peek:${terminal.address}`,
                      props: {
                        address: terminal.address,
                        watching: true,
                        cols: terminal.cols,
                        rows: terminal.rows,
                      },
                    }),
                  ),
              ),
            ),
      ),
      h.footer.class("bar").children(
        h.span.children(focused),
        h.span.children(onStage?.program ?? ""),
        h.span.class("bar-cwd").children(onStage?.cwd ?? ""),
        h.span.class("bar-status").children(onStage?.status?.msg ?? onStage?.status?.state ?? ""),
        others.length > 0 &&
          h.button
            .class("bar-toggle")
            .attr("aria-pressed", model.peeksOpen ? "true" : "false")
            .on("click", DeckMessage.ClickedTogglePeeks())
            .children(model.peeksOpen ? "Hide peeks" : `Peeks · ${others.length}`),
      ),
    )
  },
})
