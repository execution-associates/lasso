import { Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Deck } from "./deck/Deck.ts"
import { Strip } from "./deck/Strip.ts"
import { Fleet, look, nextNeedingYou, queue } from "./domain/fleet.ts"
import { Now } from "./now/Now.ts"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedFleet: { fleet: Fleet },
  LostFleet: {},
  ClickedNow: {},
  ClickedTerminal: { address: Schema.String },
  PressedNowKey: {},
  PressedNextKey: {},
  RequestedOpenNow: { address: Schema.String },
  RequestedDismissNow: { address: Schema.String },
  StartedAgentNow: { address: Schema.NullOr(Schema.String) },
  RequestedFocusDeck: { address: Schema.String },
})

const decodeFleet = Schema.decodeUnknownSync(Fleet)

/**
 * The server's fleet, whole on every change, for as long as it is read, and
 * null each time the stream drops. The browser reopens a dropped stream by
 * itself; one the server refused outright is opened again after a pause.
 */
const fleetChanges: Stream.Stream<Fleet | null> = Stream.callback<Fleet | null>(
  Effect.fnUntraced(function* (changes) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        let source: EventSource | undefined
        let again: ReturnType<typeof setTimeout> | undefined
        const open = () => {
          const next = new EventSource("/api/fleet")
          next.onmessage = (event) => {
            try {
              Queue.offerUnsafe(changes, decodeFleet(JSON.parse(event.data)))
            } catch {
              // A frame that does not decode is skipped; the next one is whole.
            }
          }
          next.onerror = () => {
            Queue.offerUnsafe(changes, null)
            if (next.readyState !== EventSource.CLOSED) return
            next.close()
            again = setTimeout(open, 2000)
          }
          source = next
        }
        open()
        return () => {
          clearTimeout(again)
          source?.close()
        }
      }),
      (close) => Effect.sync(close),
    )
  }),
)

const empty: Fleet = { core: "", connected: false, terminals: [] }

export const AppModel = Schema.Struct({
  fleet: Fleet,
  /** The terminal on stage, or null for the Now screen. */
  focused: Schema.NullOr(Schema.String),
  /** The turn each finished terminal was at when the person last looked. */
  seen: Schema.Record(Schema.String, Schema.Number),
  /** A terminal lasso just started, to put on stage once the fleet lists it. */
  awaiting: Schema.NullOr(Schema.String),
})
export type AppModel = typeof AppModel.Type

/**
 * The cockpit: a strip of every terminal, and under it either the Now screen
 * or one terminal on stage. Now stays mounted behind the stage, so a
 * half-written prompt is still there on the way back.
 */
export const App = Html.component({
  name: "App",
  model: AppModel,
  message: AppMessage,
}).make({
  init: ($) => $.set({ fleet: empty, focused: null, seen: {}, awaiting: null }),
  update: {
    ChangedFleet: ($, { fleet }) => {
      const present = (address: string | null) =>
        address !== null &&
        fleet.terminals.some((terminal) => terminal.live && terminal.address === address)
      const arrived = present($.model.awaiting)
      return $.evolve({
        fleet,
        focused: arrived ? $.model.awaiting : present($.model.focused) ? $.model.focused : null,
        awaiting: arrived ? null : $.model.awaiting,
      })
    },
    // The terminals stay as they were last known; only the link is down.
    LostFleet: ($) => $.evolve({ fleet: (fleet) => ({ ...fleet, connected: false }) }),
    ClickedNow: ($) => $.evolve({ focused: null }),
    PressedNowKey: ($) => $.evolve({ focused: null }),
    ClickedTerminal: ($, { address }) =>
      $.evolve({ focused: address, seen: look($.model.fleet.terminals, $.model.seen, address) }),
    RequestedOpenNow: ($, { address }) =>
      $.evolve({ focused: address, seen: look($.model.fleet.terminals, $.model.seen, address) }),
    RequestedFocusDeck: ($, { address }) =>
      $.evolve({ focused: address, seen: look($.model.fleet.terminals, $.model.seen, address) }),
    PressedNextKey: ($) => {
      const next = nextNeedingYou($.model.fleet.terminals, $.model.seen, $.model.focused)
      return next
        ? $.evolve({
            focused: next.address,
            seen: look($.model.fleet.terminals, $.model.seen, next.address),
          })
        : $.model
    },
    RequestedDismissNow: ($, { address }) =>
      $.evolve({ seen: look($.model.fleet.terminals, $.model.seen, address) }),
    StartedAgentNow: ($, { address }) => $.evolve({ awaiting: address }),
  },
  subscriptions: () => [
    Subscription.make("fleet", "live", () =>
      fleetChanges.pipe(
        Stream.map((fleet) =>
          fleet === null ? AppMessage.LostFleet() : AppMessage.ChangedFleet({ fleet }),
        ),
      ),
    ),
    // In the capture phase, so the keys work while a terminal has focus.
    // Matched by position: Alt changes what a key types on a Mac.
    HtmlSubscription.onDocument(
      "keydown",
      ({ alt, code, ctrl, meta, repeat }) =>
        !alt || ctrl || meta || repeat
          ? undefined
          : code === "KeyN"
            ? AppMessage.PressedNowKey()
            : code === "KeyJ"
              ? AppMessage.PressedNextKey()
              : undefined,
      { capture: true, preventDefault: true },
    ),
  ],
  view: (h, model) => {
    const terminals = model.fleet.terminals
    const focused =
      terminals.find((terminal) => terminal.live && terminal.address === model.focused)?.address ??
      null
    return h.div.class("app").children(
      Strip(h, {
        terminals,
        focused,
        waiting: queue(terminals, model.seen).length,
        core: model.fleet.core,
        connected: model.fleet.connected,
        onNow: AppMessage.ClickedNow(),
        onTerminal: (address) => AppMessage.ClickedTerminal({ address }),
      }),
      h.main.class("stage").children(
        h.div
          .class("stage-now")
          .attr("hidden", focused !== null ? "" : undefined)
          .children(
            Now(h, {
              props: { terminals, seen: model.seen, active: focused === null },
              onEmit: {
                RequestedOpen: ({ address }) => AppMessage.RequestedOpenNow({ address }),
                RequestedDismiss: ({ address }) => AppMessage.RequestedDismissNow({ address }),
                StartedAgent: ({ address }) => AppMessage.StartedAgentNow({ address }),
              },
            }),
          ),
        focused !== null &&
          Deck(h, {
            props: { terminals, focused, seen: model.seen },
            onEmit: {
              RequestedFocus: ({ address }) => AppMessage.RequestedFocusDeck({ address }),
            },
          }),
      ),
    )
  },
})
