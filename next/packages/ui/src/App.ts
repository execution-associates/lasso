import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Deck } from "./deck/Deck.ts"
import { Strip } from "./deck/Strip.ts"
import { Fleet, look, nextNeedingYou, queue, type Terminal, terminalOfBot } from "./domain/fleet.ts"
import { Now } from "./now/Now.ts"
import { BotPage } from "./pages/bots/BotPage.ts"
import { BotsPage } from "./pages/bots/BotsPage.ts"
import { MachinesPage } from "./pages/machines/MachinesPage.ts"
import { AppRoute, nowRoute, routeOf, terminalRoute } from "./routes.ts"

/** Where an address is shown; one the fleet does not list goes on the stage. */
const routeTo = (terminals: ReadonlyArray<Terminal>, address: string): AppRoute => {
  const terminal = terminals.find((one) => one.address === address)
  return terminal ? routeOf(terminal) : terminalRoute(address)
}

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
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

export const AppProps = Schema.Struct({ route: AppRoute })

export const AppModel = Schema.Struct({
  fleet: Fleet,
  /** Where the person is: the URL, as the Router last reported it. */
  route: AppRoute,
  /** The turn each finished terminal was at when the person last looked. */
  seen: Schema.Record(Schema.String, Schema.Number),
  /** A terminal lasso just started, to put on stage once the fleet lists it. */
  awaiting: Schema.NullOr(Schema.String),
})
export type AppModel = typeof AppModel.Type

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

/** The terminal the route puts on stage, whether or not the fleet has it. */
export const stageOf = (route: AppRoute, terminals: ReadonlyArray<Terminal>): string | null =>
  route._tag === "Terminal"
    ? route.params["*"]
    : route._tag === "Bot"
      ? (terminalOfBot(terminals, route.params.name)?.address ?? null)
      : null

/**
 * The cockpit: a strip of every terminal, and under it the screen the URL
 * names: Now, one terminal on stage, the bots or the machines. Now stays
 * mounted behind the others, so a half-written prompt is still there on the
 * way back.
 */
export const App = Html.component({
  name: "App",
  props: AppProps,
  model: AppModel,
  message: AppMessage,
  // The fleet is live and the route is the URL's: neither comes from history.
  restore: false,
}).make({
  init: ($) => {
    const start = $.set({ fleet: empty, route: $.props.route, seen: {}, awaiting: null })
    return $.props.route._tag === "NotFound"
      ? start.run(Router.replace(AppRoute, nowRoute).pipe(Command.asNoop))
      : start
  },
  update: {
    ChangedRoute: ($, { route }) => {
      const next = $.evolve({
        route,
        seen:
          route._tag === "Terminal"
            ? look($.model.fleet.terminals, $.model.seen, route.params["*"])
            : $.model.seen,
      })
      return route._tag === "NotFound"
        ? next.run(Router.replace(AppRoute, nowRoute).pipe(Command.asNoop))
        : next
    },
    ChangedFleet: ($, { fleet }) => {
      const present = (address: string | null): address is string =>
        address !== null &&
        fleet.terminals.some((terminal) => terminal.live && terminal.address === address)
      const awaiting = $.model.awaiting
      const next = $.evolve({ fleet, awaiting: present(awaiting) ? null : awaiting })
      if (present(awaiting)) return next.run(go(terminalRoute(awaiting)))
      const route = $.model.route
      // A terminal that is gone has no stage to be on.
      return route._tag === "Terminal" && !present(route.params["*"])
        ? next.run(Router.replace(AppRoute, nowRoute).pipe(Command.asNoop))
        : next
    },
    // The terminals stay as they were last known; only the link is down.
    LostFleet: ($) => $.evolve({ fleet: (fleet) => ({ ...fleet, connected: false }) }),
    ClickedNow: ($) => $.run(go(nowRoute)),
    PressedNowKey: ($) => $.run(go(nowRoute)),
    ClickedTerminal: ($, { address }) => $.run(go(routeTo($.model.fleet.terminals, address))),
    RequestedOpenNow: ($, { address }) => $.run(go(routeTo($.model.fleet.terminals, address))),
    RequestedFocusDeck: ($, { address }) => $.run(go(routeTo($.model.fleet.terminals, address))),
    PressedNextKey: ($) => {
      const terminals = $.model.fleet.terminals
      const next = nextNeedingYou(terminals, $.model.seen, stageOf($.model.route, terminals))
      return next ? $.run(go(routeOf(next))) : $.model
    },
    RequestedDismissNow: ($, { address }) =>
      $.evolve({ seen: look($.model.fleet.terminals, $.model.seen, address) }),
    StartedAgentNow: ($, { address }) => $.evolve({ awaiting: address }),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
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
    const route = model.route
    const onNow = route._tag === "Now" || route._tag === "NotFound"
    const staged = stageOf(route, terminals)
    const focused =
      terminals.find((terminal) => terminal.live && terminal.address === staged)?.address ?? null
    return h.div.class("app").children(
      Strip(h, {
        terminals,
        focused,
        here: onNow
          ? "now"
          : route._tag === "Bots" || route._tag === "Bot"
            ? "bots"
            : route._tag === "Machines"
              ? "machines"
              : null,
        waiting: queue(terminals, model.seen).length,
        core: model.fleet.core,
        connected: model.fleet.connected,
        onNow: AppMessage.ClickedNow(),
        onTerminal: (address) => AppMessage.ClickedTerminal({ address }),
      }),
      h.main.class("stage").children(
        h.div
          .class("stage-now")
          .attr("hidden", onNow ? undefined : "")
          .children(
            Now(h, {
              props: { terminals, seen: model.seen, active: onNow },
              onEmit: {
                RequestedOpen: ({ address }) => AppMessage.RequestedOpenNow({ address }),
                RequestedDismiss: ({ address }) => AppMessage.RequestedDismissNow({ address }),
                StartedAgent: ({ address }) => AppMessage.StartedAgentNow({ address }),
              },
            }),
          ),
        route._tag === "Terminal" &&
          focused !== null &&
          Deck(h, {
            key: focused,
            props: { terminals, focused, seen: model.seen },
            onEmit: {
              RequestedFocus: ({ address }) => AppMessage.RequestedFocusDeck({ address }),
            },
          }),
        route._tag === "Bots" &&
          h.div.class("stage-page").children(BotsPage(h, { props: { terminals } })),
        route._tag === "Bot" &&
          BotPage(h, {
            key: route.params.name,
            props: { name: route.params.name, terminals },
          }),
        route._tag === "Machines" && h.div.class("stage-page").children(MachinesPage(h, {})),
      ),
    )
  },
})
