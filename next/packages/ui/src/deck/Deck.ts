import { Command, Component, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { attention, peeks, projectOf, summary, Terminal, titleOf } from "../domain/fleet.ts"
import { remember, remembered } from "../storage.ts"
import { TerminalPane } from "../terminal/TerminalPane.ts"
import { ChangesFace } from "./ChangesFace.ts"

const peeksKey = "lasso.peeks"

export const DeckMessage = UiSchema.TaggedEnum({
  ClickedPeek: { address: Schema.String },
  PressedEnterOnPeek: { address: Schema.String },
  ClickedTogglePeeks: {},
  ClickedTerminalFace: {},
  ClickedChangesFace: {},
  PressedChangesKey: {},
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

/**
 * Hands the keyboard back to the terminal on stage. It lost it while another
 * face covered it, and nothing in the view can reach xterm's own input.
 */
export const FocusTerminal = Command.make("deck/FocusTerminal", {}, () =>
  Effect.sync(() => {
    document.querySelector<HTMLElement>(".deck-stage .pane .xterm-helper-textarea")?.focus()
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
  model: Schema.Struct({
    peeksOpen: Schema.Boolean,
    /** What the stage shows: the terminal, or what its folder has changed. */
    face: Schema.Literals(["terminal", "changes"]),
  }),
  restore: false,
  message: DeckMessage,
  events: DeckEvents,
}).make({
  init: ($) => $.set({ peeksOpen: remembered(peeksKey) !== "closed", face: "terminal" }),
  update: {
    ClickedPeek: ($, { address }) => $.emit(DeckEvents.RequestedFocus({ address })),
    PressedEnterOnPeek: ($, { address }) => $.emit(DeckEvents.RequestedFocus({ address })),
    ClickedTogglePeeks: ($) =>
      $.evolve({ peeksOpen: (open) => !open }).run(
        RememberPeeks.make({ open: !$.model.peeksOpen }),
      ),
    ClickedTerminalFace: ($) => $.evolve({ face: "terminal" }).run(FocusTerminal.make()),
    ClickedChangesFace: ($) => $.evolve({ face: "changes" }),
    PressedChangesKey: ($) =>
      $.model.face === "changes"
        ? $.evolve({ face: "terminal" }).run(FocusTerminal.make())
        : $.evolve({ face: "changes" }),
  },
  subscriptions: () => [
    // In the capture phase, so the key works while the terminal has focus.
    HtmlSubscription.onDocument(
      "keydown",
      ({ alt, code, ctrl, meta, repeat }) =>
        alt && !ctrl && !meta && !repeat && code === "KeyC"
          ? DeckMessage.PressedChangesKey()
          : undefined,
      { capture: true, preventDefault: true },
    ),
  ],
  view: (h, model) => {
    const { terminals, focused, seen } = h.props
    const onStage = terminals.find((terminal) => terminal.address === focused)
    const others = peeks(terminals, seen, focused)
    const showing = model.peeksOpen && others.length > 0
    return h.div.class("deck").children(
      h.div.class(showing ? "deck-body deck-body-peeks" : "deck-body").children(
        h.div.class("deck-stage").children(
          // The terminal stays mounted and connected under the other face, so
          // coming back to it is instant; `inert` keeps keys out of it meanwhile.
          h.div
            .class("deck-face")
            .attr("inert", model.face === "terminal" ? undefined : "")
            .children(
              TerminalPane(h, {
                key: focused,
                props: { address: focused, watching: false, cols: 0, rows: 0 },
              }),
            ),
          model.face === "changes" &&
            ChangesFace(h, { key: focused, props: { address: focused, turn: onStage?.turn ?? 0 } }),
        ),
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
        h.div
          .class("bar-faces")
          .attr("role", "tablist")
          .attr("aria-label", "What the stage shows")
          .children(
            h.button
              .class("bar-face")
              .attr("role", "tab")
              .attr("aria-selected", model.face === "terminal" ? "true" : "false")
              .on("click", DeckMessage.ClickedTerminalFace())
              .children("Terminal"),
            h.button
              .class("bar-face")
              .attr("role", "tab")
              .attr("aria-selected", model.face === "changes" ? "true" : "false")
              .attr("title", "Alt+C")
              .on("click", DeckMessage.ClickedChangesFace())
              .children("Changes"),
          ),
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
