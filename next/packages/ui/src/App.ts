import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { absent, request } from "./api.ts"
import { Deck } from "./deck/Deck.ts"
import { Strip } from "./deck/Strip.ts"
import { MenuAt, MenuItem, menuItems, menuKey, TerminalMenu } from "./deck/TerminalMenu.ts"
import {
  Fleet,
  nextNeedingYou,
  queue,
  type Seen,
  type Terminal,
  terminalOfBot,
  titleOf,
  unseen,
} from "./domain/fleet.ts"
import { Ask, AsksAnswer, openAsks, withAsk, withOpenAsks } from "./domain/parley.ts"
import { Now } from "./now/Now.ts"
import { AccessPage } from "./pages/access/AccessPage.ts"
import { BotPage } from "./pages/bots/BotPage.ts"
import { BotsPage } from "./pages/bots/BotsPage.ts"
import { MachinesPage } from "./pages/machines/MachinesPage.ts"
import { ModelsPage } from "./pages/models/ModelsPage.ts"
import { parleyEvents } from "./parley/stream.ts"
import { AppRoute, botThreadRoute, nowRoute, routeOf, terminalRoute } from "./routes.ts"
import { closeTerminal, keptNotice, parkTerminal } from "./terminal/actions.ts"

/** Where an address is shown; one the fleet does not list goes on the stage. */
const routeTo = (terminals: ReadonlyArray<Terminal>, address: string): AppRoute => {
  const terminal = terminals.find((one) => one.address === address)
  return terminal ? routeOf(terminal) : terminalRoute(address)
}

const SeenMarks = Schema.Record(Schema.String, Schema.Number)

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
  ResumedAgentNow: { address: Schema.String },
  ChangedVisibility: { visible: Schema.Boolean },
  TickedSeen: {},
  SucceededLoadSeen: { marks: Schema.Number, seen: SeenMarks },
  FailedLoadSeen: {},
  SucceededMarkSeen: { terminal: Schema.String, turn: Schema.Number, seen: SeenMarks },
  FailedMarkSeen: { terminal: Schema.String, turn: Schema.Number },
  SucceededLoadAsks: { asks: Schema.Array(Ask), now: Schema.Number },
  FailedLoadAsks: { absent: Schema.Boolean },
  OpenedParleyStream: {},
  ChangedAsk: { ask: Ask, now: Schema.Number },
  SettledAskNow: { ask: Ask },
  SettledAskBot: { ask: Ask },
  RequestedOpenThreadNow: { bot: Schema.String, thread: Schema.String },
  OpenedStripMenu: { address: Schema.String, x: Schema.Number, y: Schema.Number },
  ChoseStripMenu: { address: Schema.String, item: MenuItem, n: Schema.Number },
  DismissedStripMenu: { n: Schema.Number },
  SucceededCloseStrip: { n: Schema.Number, kept: Schema.NullOr(Schema.String) },
  SucceededParkStrip: {},
  FailedStripAction: { n: Schema.Number, reason: Schema.String },
  TickedStripNotice: { n: Schema.Number },
})

const decodeSeen = Schema.decodeUnknownSync(Schema.Struct({ seen: SeenMarks }))

/**
 * Reads the seen marks every browser shares. `marks` is how many marks this
 * page had made when it asked, so an answer older than a mark is told apart.
 */
export const LoadSeen = Command.make(
  "app/LoadSeen",
  { args: { marks: Schema.Number } },
  ({ marks }) =>
    Effect.promise(async () => {
      const answer = await request("GET", "/api/seen")
      if (!answer.ok) return AppMessage.FailedLoadSeen()
      try {
        return AppMessage.SucceededLoadSeen({ marks, seen: decodeSeen(answer.body).seen })
      } catch {
        return AppMessage.FailedLoadSeen()
      }
    }),
)

/** Tells the server the person has looked at a terminal's turn. */
export const MarkSeen = Command.make(
  "app/MarkSeen",
  { args: { terminal: Schema.String, turn: Schema.Number } },
  ({ terminal, turn }) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/seen", { terminal, turn })
      if (!answer.ok) return AppMessage.FailedMarkSeen({ terminal, turn })
      try {
        return AppMessage.SucceededMarkSeen({ terminal, turn, seen: decodeSeen(answer.body).seen })
      } catch {
        return AppMessage.FailedMarkSeen({ terminal, turn })
      }
    }),
)

const decodeAsks = Schema.decodeUnknownSync(AsksAnswer)

/**
 * Reads the asks parley holds open for the person. A lasso with no parley
 * answers 404, which is not a failure: there are simply no asks.
 */
export const LoadAsks = Command.make("app/LoadAsks", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/parley/asks")
    if (!answer.ok) return AppMessage.FailedLoadAsks({ absent: absent(answer) })
    try {
      return AppMessage.SucceededLoadAsks({
        asks: decodeAsks(answer.body).asks,
        now: Date.now(),
      })
    } catch {
      return AppMessage.FailedLoadAsks({ absent: false })
    }
  }),
)

/**
 * Ends a terminal from the strip's menu. `n` is the menu's, so the line it
 * may leave is told apart from a later one.
 */
export const CloseFromStrip = Command.make(
  "app/CloseFromStrip",
  { args: { terminal: Schema.String, n: Schema.Number } },
  ({ terminal, n }) =>
    Effect.promise(async () => {
      const closed = await closeTerminal(terminal)
      return closed.ok
        ? AppMessage.SucceededCloseStrip({ n, kept: closed.kept })
        : AppMessage.FailedStripAction({ n, reason: closed.reason })
    }),
)

/** Parks an agent from the strip's menu; Now lists it at its next reading. */
export const ParkFromStrip = Command.make(
  "app/ParkFromStrip",
  { args: { terminal: Schema.String, n: Schema.Number } },
  ({ terminal, n }) =>
    Effect.promise(async () => {
      const answer = await parkTerminal(terminal)
      return answer.ok
        ? AppMessage.SucceededParkStrip()
        : AppMessage.FailedStripAction({ n, reason: answer.reason })
    }),
)

/** How long the strip's line about its menu stays. */
export const stripNoticeFor = "8 seconds"

/** How often the shared seen marks are read again while the page is in view. */
export const seenEvery = "15 seconds"

const decodeFleet = Schema.decodeUnknownSync(Fleet)

/** How long the fleet stream may be down before the page says so. */
const fleetGrace = 6000

/**
 * The server's fleet, whole on every change, for as long as it is read, and
 * null once the stream has been down for longer than a reconnect takes. The
 * browser reopens a dropped stream by itself, within seconds, and that is
 * not worth a word; one the server refused outright is opened again after a
 * pause.
 */
const fleetChanges: Stream.Stream<Fleet | null> = Stream.callback<Fleet | null>(
  Effect.fnUntraced(function* (changes) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        let source: EventSource | undefined
        let again: ReturnType<typeof setTimeout> | undefined
        let down: ReturnType<typeof setTimeout> | undefined
        const open = () => {
          const next = new EventSource("/api/fleet")
          next.onmessage = (event) => {
            clearTimeout(down)
            down = undefined
            try {
              Queue.offerUnsafe(changes, decodeFleet(JSON.parse(event.data)))
            } catch {
              // A frame that does not decode is skipped; the next one is whole.
            }
          }
          next.onerror = () => {
            down ??= setTimeout(() => Queue.offerUnsafe(changes, null), fleetGrace)
            if (next.readyState !== EventSource.CLOSED) return
            next.close()
            again = setTimeout(open, 2000)
          }
          source = next
        }
        open()
        return () => {
          clearTimeout(again)
          clearTimeout(down)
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
  /** The turn of each terminal the person has looked at, as the server last said. */
  seen: SeenMarks,
  /** Marks on their way to the server; a card they hide comes back if one fails. */
  marking: SeenMarks,
  /** How many marks this page has made, to tell an older answer from a newer one. */
  marks: Schema.Number,
  /** Whether the page is in view; the shared marks are read again only then. */
  visible: Schema.Boolean,
  /** A terminal lasso just started, to put on stage once the fleet lists it. */
  awaiting: Schema.NullOr(Schema.String),
  /** The bots' asks parley holds for the person: open, or dropped a moment ago. */
  asks: Schema.Array(Ask),
  /** Whether lasso has a parley: not known until it first answers, and never asked again once it has none. */
  parley: Schema.Literals(["unknown", "absent", "present"]),
  /** The strip's terminal menu, while one is open. */
  menu: Schema.NullOr(MenuAt),
  /** How many menus have opened, so a late word from an old one is told apart. */
  menus: Schema.Number,
  /** What the strip's menu last did, when that is worth a line; `n` is that menu's. */
  stripNotice: Schema.NullOr(
    Schema.Struct({ text: Schema.String, error: Schema.Boolean, n: Schema.Number }),
  ),
})
export type AppModel = typeof AppModel.Type

/** What the person has seen: the server's marks, and the ones still on their way. */
export const seenOf = (model: AppModel): Seen => ({ ...model.seen, ...model.marking })

/** The mark that looking at a terminal makes, or undefined when it is seen already. */
const markOf = (model: AppModel, address: string) =>
  unseen(model.fleet.terminals, seenOf(model), address)

const without = (marks: Seen, terminal: string, turn: number): Seen =>
  marks[terminal] === turn
    ? Object.fromEntries(Object.entries(marks).filter(([address]) => address !== terminal))
    : marks

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

/** The terminal the route puts on stage, whether or not the fleet has it. */
export const stageOf = (route: AppRoute, terminals: ReadonlyArray<Terminal>): string | null =>
  route._tag === "Terminal"
    ? route.params["*"]
    : route._tag === "Bot" || route._tag === "BotThread" || route._tag === "BotFace"
      ? (terminalOfBot(terminals, route.params.name)?.address ?? null)
      : null

/** How many things wait in the Now queue: terminals, and the bots' open asks. */
export const waitingOf = (model: AppModel): number =>
  queue(model.fleet.terminals, seenOf(model)).length + openAsks(model.asks).length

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
    const start = $.set({
      fleet: empty,
      route: $.props.route,
      seen: {},
      marking: {},
      marks: 0,
      visible: true,
      awaiting: null,
      asks: [],
      parley: "unknown",
      menu: null,
      menus: 0,
      stripNotice: null,
    })
      .run(LoadSeen.make({ marks: 0 }))
      .run(LoadAsks.make())
    return $.props.route._tag === "NotFound"
      ? start.run(Router.replace(AppRoute, nowRoute).pipe(Command.asNoop))
      : start
  },
  update: {
    ChangedRoute: ($, { route }) => {
      const mark = route._tag === "Terminal" ? markOf($.model, route.params["*"]) : undefined
      const moved = $.evolve({ route })
      const next = mark
        ? moved
            .evolve({ marking: (marks) => ({ ...marks, [mark.terminal]: mark.turn }) })
            .run(MarkSeen.make(mark))
        : moved
      return route._tag === "NotFound"
        ? next.run(Router.replace(AppRoute, nowRoute).pipe(Command.asNoop))
        : next
    },
    ChangedFleet: ($, { fleet }) => {
      const present = (address: string | null): address is string =>
        address !== null &&
        fleet.terminals.some((terminal) => terminal.live && terminal.address === address)
      const awaiting = $.model.awaiting
      // One that ended before it was ever seen live is not waited for any longer.
      const ended = fleet.terminals.some(
        (terminal) => !terminal.live && terminal.address === awaiting,
      )
      const next = $.evolve({ fleet, awaiting: present(awaiting) || ended ? null : awaiting })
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
      const next = nextNeedingYou(terminals, seenOf($.model), stageOf($.model.route, terminals))
      return next ? $.run(go(routeOf(next))) : $.model
    },
    // The card goes at once; the mark is the server's to keep.
    RequestedDismissNow: ($, { address }) => {
      const mark = markOf($.model, address)
      return mark
        ? $.evolve({ marking: (marks) => ({ ...marks, [mark.terminal]: mark.turn }) }).run(
            MarkSeen.make(mark),
          )
        : $.model
    },
    StartedAgentNow: ($, { address }) => $.evolve({ awaiting: address }),
    // Its new terminal goes on stage once the fleet lists it.
    ResumedAgentNow: ($, { address }) => $.evolve({ awaiting: address }),
    ChangedVisibility: ($, { visible }) => {
      if (!visible || $.model.visible) return $.evolve({ visible })
      const back = $.evolve({ visible }).run(LoadSeen.make({ marks: $.model.marks }))
      return $.model.parley === "absent" ? back : back.run(LoadAsks.make())
    },
    // The stream says when an ask changes; reading them again is for the day it does not.
    TickedSeen: ($) => {
      const read = $.run(LoadSeen.make({ marks: $.model.marks }))
      return $.model.parley === "absent" ? read : read.run(LoadAsks.make())
    },
    // An answer asked for before a mark landed may not hold it; the next one will.
    SucceededLoadSeen: ($, { marks, seen }) =>
      marks === $.model.marks ? $.evolve({ seen }) : $.model,
    FailedLoadSeen: ($) => $.model,
    SucceededMarkSeen: ($, { terminal, turn, seen }) =>
      $.evolve({
        seen,
        marking: (marks) => without(marks, terminal, turn),
        marks: (count) => count + 1,
      }),
    // The mark never landed, so whatever it hid is back.
    FailedMarkSeen: ($, { terminal, turn }) =>
      $.evolve({ marking: (marks) => without(marks, terminal, turn) }),
    SucceededLoadAsks: ($, { asks, now }) =>
      $.evolve({ parley: "present", asks: (held) => withOpenAsks(held, asks, now) }),
    // No parley, no asks, and nothing to say about it.
    FailedLoadAsks: ($, { absent: gone }) =>
      gone && $.model.parley === "unknown" ? $.evolve({ parley: "absent", asks: [] }) : $.model,
    // A stream that opened again may have missed an ask.
    OpenedParleyStream: ($) => $.run(LoadAsks.make()),
    ChangedAsk: ($, { ask, now }) => $.evolve({ asks: (held) => withAsk(held, ask, now) }),
    // The undo of a drop is the card's to time; the next reading drops what ran out.
    SettledAskNow: ($, { ask }) => $.evolve({ asks: (held) => withAsk(held, ask, 0) }),
    SettledAskBot: ($, { ask }) => $.evolve({ asks: (held) => withAsk(held, ask, 0) }),
    RequestedOpenThreadNow: ($, { bot, thread }) => $.run(go(botThreadRoute(bot, thread))),
    OpenedStripMenu: ($, { address, x, y }) =>
      $.evolve({
        menu: { address, x, y, n: $.model.menus + 1 },
        menus: (n) => n + 1,
        stripNotice: null,
      }),
    ChoseStripMenu: ($, { address, item, n }) =>
      $.evolve({ menu: null, stripNotice: null }).run(
        item === "park"
          ? ParkFromStrip.make({ terminal: address, n })
          : CloseFromStrip.make({ terminal: address, n }),
      ),
    DismissedStripMenu: ($, { n }) => ($.model.menu?.n === n ? $.evolve({ menu: null }) : $.model),
    // Its chip is gone, which says it; a worktree left behind is worth a line.
    SucceededCloseStrip: ($, { n, kept }) =>
      kept === null
        ? $.model
        : $.evolve({ stripNotice: { text: keptNotice(kept), error: false, n } }),
    SucceededParkStrip: ($) => $.model,
    FailedStripAction: ($, { n, reason }) =>
      $.evolve({ stripNotice: { text: reason, error: true, n } }),
    TickedStripNotice: ($, { n }) =>
      $.model.stripNotice?.n === n ? $.evolve({ stripNotice: null }) : $.model,
  },
  subscriptions: ({ model }) => [
    model.stripNotice !== null &&
      Subscription.make("strip-notice", model.stripNotice.n, (n) =>
        Stream.tick(stripNoticeFor).pipe(
          Stream.drop(1),
          Stream.take(1),
          Stream.map(() => AppMessage.TickedStripNotice({ n })),
        ),
      ),
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    HtmlSubscription.onVisibility((visible) => AppMessage.ChangedVisibility({ visible })),
    // So a card dismissed on another device goes away here too.
    model.visible &&
      Subscription.make("seen", seenEvery, (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => AppMessage.TickedSeen()),
        ),
      ),
    model.parley === "present" &&
      Subscription.make("asks", "live", () =>
        parleyEvents.pipe(
          Stream.map((event) =>
            event.type === "ask"
              ? AppMessage.ChangedAsk({ ask: event.ask, now: Date.now() })
              : event.type === "hello"
                ? AppMessage.OpenedParleyStream()
                : null,
          ),
          Stream.filter((message) => message !== null),
        ),
      ),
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
    const seen = seenOf(model)
    const onNow = route._tag === "Now" || route._tag === "NotFound"
    const staged = stageOf(route, terminals)
    const focused =
      terminals.find((terminal) => terminal.live && terminal.address === staged)?.address ?? null
    const menu = model.menu
    const menuFor =
      menu === null ? undefined : terminals.find((one) => one.live && one.address === menu.address)
    return h.div.class("app").children(
      Strip(h, {
        terminals,
        focused,
        here: onNow
          ? "now"
          : route._tag === "Bots" ||
              route._tag === "Bot" ||
              route._tag === "BotThread" ||
              route._tag === "BotFace"
            ? "bots"
            : route._tag === "Access"
              ? "access"
              : route._tag === "Machines"
                ? "machines"
                : route._tag === "Models"
                  ? "models"
                  : null,
        waiting: waitingOf(model),
        connected: model.fleet.connected,
        notice: model.stripNotice,
        onNow: AppMessage.ClickedNow(),
        onTerminal: (address) => AppMessage.ClickedTerminal({ address }),
        onMenu: (address, x, y) => AppMessage.OpenedStripMenu({ address, x, y }),
      }),
      menu !== null &&
        menuFor !== undefined &&
        menuItems(menuFor).length > 0 &&
        TerminalMenu(h, {
          key: menuKey(menu),
          props: { x: menu.x, y: menu.y, label: titleOf(menuFor), items: menuItems(menuFor) },
          onEmit: {
            Chose: ({ item }) =>
              AppMessage.ChoseStripMenu({ address: menu.address, item, n: menu.n }),
            Dismissed: () => AppMessage.DismissedStripMenu({ n: menu.n }),
          },
        }),
      h.main.class("stage").children(
        h.div
          .class("stage-now")
          .attr("hidden", onNow ? undefined : "")
          .children(
            Now(h, {
              props: { terminals, seen, asks: model.asks, active: onNow },
              onEmit: {
                SettledAsk: ({ ask }) => AppMessage.SettledAskNow({ ask }),
                RequestedOpenThread: ({ bot, thread }) =>
                  AppMessage.RequestedOpenThreadNow({ bot, thread }),
                RequestedOpen: ({ address }) => AppMessage.RequestedOpenNow({ address }),
                RequestedDismiss: ({ address }) => AppMessage.RequestedDismissNow({ address }),
                StartedAgent: ({ address }) => AppMessage.StartedAgentNow({ address }),
                ResumedAgent: ({ address }) => AppMessage.ResumedAgentNow({ address }),
              },
            }),
          ),
        route._tag === "Terminal" &&
          focused !== null &&
          Deck(h, {
            key: focused,
            props: { terminals, focused, seen },
            onEmit: {
              RequestedFocus: ({ address }) => AppMessage.RequestedFocusDeck({ address }),
            },
          }),
        route._tag === "Bots" &&
          h.div.class("stage-page").children(BotsPage(h, { props: { terminals } })),
        (route._tag === "Bot" || route._tag === "BotThread" || route._tag === "BotFace") &&
          BotPage(h, {
            key: route.params.name,
            props: {
              name: route.params.name,
              terminals,
              face: route._tag === "BotFace" ? route.params.face : null,
              thread: route._tag === "BotThread" ? route.params.thread : null,
              asks: model.asks,
            },
            onEmit: { SettledAsk: ({ ask }) => AppMessage.SettledAskBot({ ask }) },
          }),
        route._tag === "Access" && h.div.class("stage-page").children(AccessPage(h, {})),
        route._tag === "Machines" && h.div.class("stage-page").children(MachinesPage(h, {})),
        route._tag === "Models" && h.div.class("stage-page").children(ModelsPage(h, {})),
      ),
    )
  },
})
