import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Option, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { MenuAt, MenuItem, menuItems, menuKey, TerminalMenu } from "../deck/TerminalMenu.ts"
import {
  asksTrust,
  attention,
  botOf,
  botsRunning,
  finished,
  parkable,
  projectOf,
  questionOf,
  quiet,
  startedByLasso,
  summary,
  Terminal,
  titleOf,
  working,
} from "../domain/fleet.ts"
import { ago, Parked, parkedNotice, projectOfParked } from "../domain/parked.ts"
import { Ask, waiting } from "../domain/parley.ts"
import { AskCard } from "../parley/AskCard.ts"
import { Project, projectChoices, projectLabel } from "../domain/projects.ts"
import { remember, remembered } from "../storage.ts"
import { closeTerminal, keptNotice, parkTerminal } from "../terminal/actions.ts"

const projectKey = "lasso.project"
const checkoutsKey = "lasso.checkouts"

/** Where a new agent works: in the repository itself, or in a worktree of its own. */
const Checkout = Schema.Literals(["none", "worktree"])
type Checkout = typeof Checkout.Type

const decodeCheckouts = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Checkout)),
)

/** The choice each project was last started with, as this browser remembers it. */
const rememberedCheckouts = (): Readonly<Record<string, Checkout>> =>
  Option.getOrElse(decodeCheckouts(remembered(checkoutsKey) ?? "{}"), () => ({}))
/** How many projects the picker lists at once; typing narrows them. */
const listed = 8

export const NowMessage = UiSchema.TaggedEnum({
  ClickedOpen: { address: Schema.String },
  ClickedDismiss: { address: Schema.String },
  ClickedOption: { address: Schema.String, choice: Schema.Number, expect: Schema.String },
  ClickedClose: { address: Schema.String },
  ClickedTrust: { address: Schema.String },
  FailedTrustFolder: { reason: Schema.String },
  SucceededCloseTerminal: { kept: Schema.NullOr(Schema.String) },
  PressedEnter: {},
  PressedDismiss: {},
  PressedDigit: { digit: Schema.Number },
  PressedSlash: {},
  FailedAnswer: { reason: Schema.String },
  FailedCloseTerminal: { reason: Schema.String },
  SucceededListProjects: { projects: Schema.Array(Project) },
  FailedListProjects: {},
  FocusedProject: {},
  BlurredProject: {},
  UpdatedProjectFilter: { value: Schema.String },
  PressedProjectKey: { key: Schema.String },
  ClickedProject: { path: Schema.String },
  ClickedInRepo: {},
  ClickedOwnWorktree: {},
  UpdatedPrompt: { value: Schema.String },
  SubmittedAgent: {},
  SucceededStartAgent: { address: Schema.NullOr(Schema.String) },
  FailedStartAgent: { reason: Schema.String },
  ClickedPark: { address: Schema.String },
  SucceededParkTerminal: {},
  FailedParkTerminal: { reason: Schema.String },
  ClickedParkQuiet: {},
  CompletedParkQuiet: {
    parked: Schema.Number,
    refused: Schema.Number,
    reason: Schema.NullOr(Schema.String),
  },
  Ticked: {},
  SucceededListParked: { parked: Schema.Array(Parked), now: Schema.Number },
  FailedListParked: {},
  ClickedParked: {},
  ClickedResume: { id: Schema.Number },
  SucceededResumeParked: { id: Schema.Number, address: Schema.String },
  FailedResumeParked: { reason: Schema.String },
  ClickedForget: { id: Schema.Number },
  ClickedKeepParked: {},
  ClickedConfirmForget: { id: Schema.Number },
  CompletedForgetParked: { reason: Schema.NullOr(Schema.String) },
  SettledAskCard: { ask: Ask },
  OpenedMenu: { address: Schema.String, x: Schema.Number, y: Schema.Number },
  ChoseMenu: { address: Schema.String, item: MenuItem },
  DismissedMenu: { n: Schema.Number },
})

export const NowEvents = UiSchema.TaggedEnum({
  /** The person wants a terminal on stage. */
  RequestedOpen: { address: Schema.String },
  /** The person has seen a finished terminal's result and wants its card gone. */
  RequestedDismiss: { address: Schema.String },
  /** An agent was started; its terminal's address, when lasso knows it. */
  StartedAgent: { address: Schema.NullOr(Schema.String) },
  /** A parked agent is back, in a new terminal. */
  ResumedAgent: { address: Schema.String },
  /** Parley's word on an ask the person just answered, dropped or brought back. */
  SettledAsk: { ask: Ask },
  /** The person wants a bot's thread in front of them. */
  RequestedOpenThread: { bot: Schema.String, thread: Schema.String },
})

const post = async (
  path: string,
  body: unknown,
): Promise<{ readonly ok: boolean; readonly answer: Record<string, unknown>; status: number }> => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>
  return { ok: response.ok, answer, status: response.status }
}

const reasonOf = (answer: Record<string, unknown>, status: number) =>
  typeof answer.error === "string" ? answer.error : `HTTP ${status}`

export const StartAgent = Command.make(
  "now/StartAgent",
  { args: { cwd: Schema.String, prompt: Schema.String, checkout: Checkout } },
  (body) =>
    Effect.promise(async () => {
      try {
        const { ok, answer, status } = await post("/api/agents", body)
        return ok
          ? NowMessage.SucceededStartAgent({
              address: typeof answer.address === "string" ? answer.address : null,
            })
          : NowMessage.FailedStartAgent({ reason: reasonOf(answer, status) })
      } catch {
        return NowMessage.FailedStartAgent({ reason: "lasso did not answer" })
      }
    }),
)

export const Answer = Command.make(
  "now/Answer",
  { args: { terminal: Schema.String, choice: Schema.Number, expect: Schema.String } },
  (body) =>
    Effect.promise(async () => {
      try {
        const { ok, answer, status } = await post("/api/answer", body)
        return ok ? Component.noop : NowMessage.FailedAnswer({ reason: reasonOf(answer, status) })
      } catch {
        return NowMessage.FailedAnswer({ reason: "lasso did not answer" })
      }
    }),
)

export const CloseTerminal = Command.make(
  "now/CloseTerminal",
  { args: { terminal: Schema.String } },
  ({ terminal }) =>
    Effect.promise(async () => {
      const closed = await closeTerminal(terminal)
      return closed.ok
        ? NowMessage.SucceededCloseTerminal({ kept: closed.kept })
        : NowMessage.FailedCloseTerminal({ reason: closed.reason })
    }),
)

export const TrustFolder = Command.make(
  "now/TrustFolder",
  { args: { terminal: Schema.String } },
  (body) =>
    Effect.promise(async () => {
      try {
        const { ok, answer, status } = await post("/api/trust", body)
        return ok
          ? Component.noop
          : NowMessage.FailedTrustFolder({ reason: reasonOf(answer, status) })
      } catch {
        return NowMessage.FailedTrustFolder({ reason: "lasso did not answer" })
      }
    }),
)

/** Ends an agent's terminal and keeps what brings it back. */
export const ParkTerminal = Command.make(
  "now/ParkTerminal",
  { args: { terminal: Schema.String } },
  ({ terminal }) =>
    Effect.promise(async () => {
      const answer = await parkTerminal(terminal)
      return answer.ok
        ? NowMessage.SucceededParkTerminal()
        : NowMessage.FailedParkTerminal({ reason: answer.reason })
    }),
)

/** Parks each terminal in turn and counts how it went; one refusal stops none of the rest. */
export const ParkQuiet = Command.make(
  "now/ParkQuiet",
  { args: { terminals: Schema.Array(Schema.String) } },
  ({ terminals }) =>
    Effect.promise(async () => {
      let parked = 0
      let reason: string | null = null
      for (const terminal of terminals) {
        const answer = await parkTerminal(terminal)
        if (answer.ok) parked += 1
        else reason ??= answer.reason
      }
      return NowMessage.CompletedParkQuiet({
        parked,
        refused: terminals.length - parked,
        reason,
      })
    }),
)

const decodeParked = Schema.decodeUnknownSync(Schema.Struct({ parked: Schema.Array(Parked) }))

/** Reads the parked agents, and the time, which says how long each has been there. */
export const ListParked = Command.make("now/ListParked", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/parked")
    if (!answer.ok) return NowMessage.FailedListParked()
    try {
      return NowMessage.SucceededListParked({
        parked: decodeParked(answer.body).parked,
        now: Date.now(),
      })
    } catch {
      return NowMessage.FailedListParked()
    }
  }),
)

export const ResumeParked = Command.make(
  "now/ResumeParked",
  { args: { id: Schema.Number } },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/parked/${id}/resume`)
      if (!answer.ok) return NowMessage.FailedResumeParked({ reason: answer.reason })
      const address = (answer.body as { readonly address?: unknown }).address
      return typeof address === "string"
        ? NowMessage.SucceededResumeParked({ id, address })
        : NowMessage.FailedResumeParked({ reason: "lasso's answer made no sense" })
    }),
)

export const ForgetParked = Command.make(
  "now/ForgetParked",
  { args: { id: Schema.Number } },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", `/api/parked/${id}`)
      return NowMessage.CompletedForgetParked({ reason: answer.ok ? null : answer.reason })
    }),
)

/** How often the parked list is read again, so one parked elsewhere shows up. */
export const parkedEvery = "15 seconds"

const decodeProjects = Schema.decodeUnknownSync(Schema.Struct({ projects: Schema.Array(Project) }))

export const ListProjects = Command.make("now/ListProjects", {}, () =>
  Effect.promise(async () => {
    try {
      const response = await fetch("/api/projects")
      if (!response.ok) return NowMessage.FailedListProjects()
      return NowMessage.SucceededListProjects(decodeProjects(await response.json()))
    } catch {
      return NowMessage.FailedListProjects()
    }
  }),
)

export const RememberProject = Command.make(
  "now/RememberProject",
  { args: { path: Schema.String } },
  ({ path }) =>
    Effect.sync(() => {
      remember(projectKey, path)
      return Component.noop
    }),
)

export const RememberCheckout = Command.make(
  "now/RememberCheckout",
  { args: { path: Schema.String, checkout: Checkout } },
  ({ path, checkout }) =>
    Effect.sync(() => {
      remember(checkoutsKey, JSON.stringify({ ...rememberedCheckouts(), [path]: checkout }))
      return Component.noop
    }),
)

const Prompt = Html.ref("Now.prompt", "input")

const focusPrompt = HtmlCommand.focus(Prompt, () => Component.noop)

const NowProps = Schema.Struct({
  terminals: Schema.Array(Terminal),
  seen: Schema.Record(Schema.String, Schema.Number),
  /** The bots' asks parley holds for the person: open, or dropped a moment ago. */
  asks: Schema.Array(Ask),
  /** Whether Now is the screen the person is on; its keys work only then. */
  active: Schema.Boolean,
})

const NowModel = Schema.Struct({
  prompt: Schema.String,
  /** The folder a new agent starts in; empty until the person picks one. */
  folder: Schema.String,
  projects: Schema.Array(Project),
  /** The checkout each project was last started with; one not here gets a worktree. */
  checkouts: Schema.Record(Schema.String, Checkout),
  /** Whether the project list is open under its field. */
  picking: Schema.Boolean,
  filter: Schema.String,
  highlighted: Schema.Number,
  starting: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** Something worth one quiet line, such as a worktree a close left behind. */
  notice: Schema.NullOr(Schema.String),
  /** The parked agents, as the server last listed them, and when that was. */
  parked: Schema.Array(Parked),
  now: Schema.Number,
  /** Whether the parked list is unfolded. */
  parkedOpen: Schema.Boolean,
  /** The parked agent on its way back; nothing else resumes meanwhile. */
  resuming: Schema.NullOr(Schema.Number),
  /** The parked agent whose forgetting waits for a second press. */
  forgetting: Schema.NullOr(Schema.Number),
  /** Whether a round of parking is under way. */
  parking: Schema.Boolean,
  /** The terminal menu that is open, if one is. */
  menu: Schema.NullOr(MenuAt),
  /** How many menus have opened, so a late word from an old one is told apart. */
  menus: Schema.Number,
})
type NowModel = typeof NowModel.Type

/** The folder a new agent would start in: the picked one, else where a terminal already is. */
const folderOf = (model: NowModel, terminals: ReadonlyArray<Terminal>): string =>
  model.folder !== ""
    ? model.folder
    : (terminals.find((terminal) => terminal.live && terminal.cwd !== null)?.cwd ?? "")

const checkoutOf = (model: NowModel, folder: string): Checkout =>
  model.checkouts[folder] ?? "worktree"

const choicesOf = (model: NowModel) => projectChoices(model.projects, model.filter).slice(0, listed)

const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

/** The first thing blocked on the person that the keys `1`-`9` can answer. */
const keyedOf = (terminals: ReadonlyArray<Terminal>, asks: ReadonlyArray<Ask>) =>
  waiting(terminals, asks).find((one) =>
    one.kind === "ask" ? one.ask.options.length > 0 : questionOf(one.terminal) !== undefined,
  )

/**
 * The home screen: what needs the person first, one decision per card, then
 * what is working and what is quiet, and a launcher for a new agent.
 */
export const Now = Html.component({
  name: "Now",
  props: NowProps,
  model: NowModel,
  message: NowMessage,
  events: NowEvents,
}).make({
  init: ($) =>
    $.set({
      prompt: "",
      folder: remembered(projectKey) ?? "",
      projects: [],
      checkouts: rememberedCheckouts(),
      picking: false,
      filter: "",
      highlighted: 0,
      starting: false,
      error: null,
      notice: null,
      parked: [],
      now: 0,
      parkedOpen: false,
      resuming: null,
      forgetting: null,
      parking: false,
      menu: null,
      menus: 0,
    })
      .run(ListProjects.make())
      .run(ListParked.make()),
  update: {
    ClickedOpen: ($, { address }) => $.emit(NowEvents.RequestedOpen({ address })),
    ClickedDismiss: ($, { address }) => $.emit(NowEvents.RequestedDismiss({ address })),
    ClickedOption: ($, { address, choice, expect }) =>
      $.evolve({ error: null }).run(Answer.make({ terminal: address, choice, expect })),
    ClickedClose: ($, { address }) =>
      $.evolve({ error: null, notice: null }).run(CloseTerminal.make({ terminal: address })),
    ClickedTrust: ($, { address }) =>
      $.evolve({ error: null }).run(TrustFolder.make({ terminal: address })),
    FailedTrustFolder: ($, { reason }) => $.evolve({ error: reason }),
    SucceededCloseTerminal: ($, { kept }) =>
      $.evolve({ notice: kept === null ? null : keptNotice(kept) }),
    PressedEnter: ($) => {
      const blocked = waiting($.props.terminals, $.props.asks)[0]
      if (blocked?.kind === "ask") {
        return $.emit(
          NowEvents.RequestedOpenThread({ bot: blocked.ask.bot, thread: blocked.ask.thread_id }),
        )
      }
      const first = blocked?.terminal ?? finished($.props.terminals, $.props.seen)[0]
      return first ? $.emit(NowEvents.RequestedOpen({ address: first.address })) : $.model
    },
    PressedDismiss: ($) => {
      const first = finished($.props.terminals, $.props.seen)[0]
      return first ? $.emit(NowEvents.RequestedDismiss({ address: first.address })) : $.model
    },
    PressedDigit: ($, { digit }) => {
      // The digits are the first card's that has options; an ask's card hears them itself.
      const keyed = keyedOf($.props.terminals, $.props.asks)
      const first = keyed?.kind === "terminal" ? keyed.terminal : undefined
      const question = first && questionOf(first)
      return first && question && digit <= question.options.length
        ? $.evolve({ error: null }).run(
            Answer.make({
              terminal: first.address,
              choice: digit,
              expect: first.status?.msg ?? "",
            }),
          )
        : $.model
    },
    PressedSlash: ($) => $.run(focusPrompt),
    FailedAnswer: ($, { reason }) => $.evolve({ error: reason }),
    FailedCloseTerminal: ($, { reason }) => $.evolve({ error: reason }),
    SucceededListProjects: ($, { projects }) => $.evolve({ projects }),
    FailedListProjects: ($) => $.model,
    FocusedProject: ($) => $.evolve({ picking: true, filter: "", highlighted: 0 }),
    BlurredProject: ($) => {
      const typed = $.model.filter.trim().replace(/\/+$/, "")
      return typed.startsWith("/") && typed !== ""
        ? $.evolve({ picking: false, filter: "", folder: typed }).run(
            RememberProject.make({ path: typed }),
          )
        : $.evolve({ picking: false, filter: "" })
    },
    UpdatedProjectFilter: ($, { value }) =>
      $.evolve({ picking: true, filter: value, highlighted: 0 }),
    PressedProjectKey: ($, { key }) => {
      const choices = choicesOf($.model)
      switch (key) {
        case "ArrowDown":
          return $.evolve({
            highlighted: (index) => (choices.length === 0 ? 0 : (index + 1) % choices.length),
          })
        case "ArrowUp":
          return $.evolve({
            highlighted: (index) =>
              choices.length === 0 ? 0 : (index - 1 + choices.length) % choices.length,
          })
        case "Enter": {
          const choice = choices[$.model.highlighted]
          return choice
            ? $.evolve({ picking: false, filter: "", folder: choice.path })
                .run(RememberProject.make({ path: choice.path }))
                .run(focusPrompt)
            : $.model
        }
        default:
          return $.evolve({ picking: false, filter: "" })
      }
    },
    ClickedProject: ($, { path }) =>
      $.evolve({ picking: false, filter: "", folder: path })
        .run(RememberProject.make({ path }))
        .run(focusPrompt),
    ClickedInRepo: ($) => {
      const path = folderOf($.model, $.props.terminals)
      return $.evolve({ checkouts: (all) => ({ ...all, [path]: "none" as const }) }).run(
        RememberCheckout.make({ path, checkout: "none" }),
      )
    },
    ClickedOwnWorktree: ($) => {
      const path = folderOf($.model, $.props.terminals)
      return $.evolve({ checkouts: (all) => ({ ...all, [path]: "worktree" as const }) }).run(
        RememberCheckout.make({ path, checkout: "worktree" }),
      )
    },
    UpdatedPrompt: ($, { value }) => $.evolve({ prompt: value }),
    SubmittedAgent: ($) =>
      $.model.starting || $.model.prompt.trim() === ""
        ? $.model
        : $.evolve({ starting: true, error: null }).run(
            StartAgent.make({
              cwd: folderOf($.model, $.props.terminals),
              prompt: $.model.prompt.trim(),
              checkout: checkoutOf($.model, folderOf($.model, $.props.terminals)),
            }),
          ),
    SucceededStartAgent: ($, { address }) =>
      $.evolve({ starting: false, prompt: "" }).emit(NowEvents.StartedAgent({ address })),
    FailedStartAgent: ($, { reason }) => $.evolve({ starting: false, error: reason }),
    ClickedPark: ($, { address }) =>
      $.evolve({ error: null, notice: null }).run(ParkTerminal.make({ terminal: address })),
    SucceededParkTerminal: ($) => $.run(ListParked.make()),
    FailedParkTerminal: ($, { reason }) => $.evolve({ error: reason }),
    ClickedParkQuiet: ($) => {
      const terminals = quiet($.props.terminals, $.props.seen)
        .filter(parkable)
        .map((terminal) => terminal.address)
      return $.model.parking || terminals.length === 0
        ? $.model
        : $.evolve({ parking: true, error: null, notice: null }).run(ParkQuiet.make({ terminals }))
    },
    CompletedParkQuiet: ($, { parked, refused, reason }) =>
      $.evolve({ parking: false, notice: parkedNotice(parked, refused, reason) }).run(
        ListParked.make(),
      ),
    Ticked: ($) => $.run(ListParked.make()),
    SucceededListParked: ($, { parked, now }) =>
      $.evolve({
        parked,
        now,
        forgetting: (id) => (parked.some((one) => one.id === id) ? id : null),
      }),
    FailedListParked: ($) => $.model,
    ClickedParked: ($) => $.evolve({ parkedOpen: (open) => !open, forgetting: null }),
    ClickedResume: ($, { id }) =>
      $.model.resuming !== null
        ? $.model
        : $.evolve({ resuming: id, forgetting: null, error: null }).run(ResumeParked.make({ id })),
    SucceededResumeParked: ($, { id, address }) =>
      $.evolve({ resuming: null, parked: (all) => all.filter((one) => one.id !== id) }).emit(
        NowEvents.ResumedAgent({ address }),
      ),
    FailedResumeParked: ($, { reason }) =>
      $.evolve({ resuming: null, error: reason }).run(ListParked.make()),
    ClickedForget: ($, { id }) => $.evolve({ forgetting: id }),
    ClickedKeepParked: ($) => $.evolve({ forgetting: null }),
    ClickedConfirmForget: ($, { id }) =>
      $.evolve({ forgetting: null, error: null }).run(ForgetParked.make({ id })),
    CompletedForgetParked: ($, { reason }) => $.evolve({ error: reason }).run(ListParked.make()),
    SettledAskCard: ($, { ask }) => $.emit(NowEvents.SettledAsk({ ask })),
    OpenedMenu: ($, { address, x, y }) =>
      $.evolve({ menu: { address, x, y, n: $.model.menus + 1 }, menus: (n) => n + 1 }),
    // The same as the buttons: Park, or Close and its word on a kept worktree.
    ChoseMenu: ($, { address, item }) =>
      $.evolve({ menu: null, error: null, notice: null }).run(
        item === "park"
          ? ParkTerminal.make({ terminal: address })
          : CloseTerminal.make({ terminal: address }),
      ),
    DismissedMenu: ($, { n }) => ($.model.menu?.n === n ? $.evolve({ menu: null }) : $.model),
  },
  subscriptions: ({ props }) => [
    props.active &&
      HtmlSubscription.shortcuts([
        { key: "Enter", message: NowMessage.PressedEnter() },
        { key: "d", message: NowMessage.PressedDismiss() },
        { key: "/", message: NowMessage.PressedSlash() },
        ...digits.map((digit) => ({
          key: String(digit),
          message: NowMessage.PressedDigit({ digit }),
        })),
      ]),
    props.active &&
      Subscription.make("parked", parkedEvery, (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => NowMessage.Ticked()),
        ),
      ),
  ],
  view: (h, model) => {
    const { terminals, seen, asks, active } = h.props
    const blocked = waiting(terminals, asks)
    const done = finished(terminals, seen)
    const count = blocked.length + done.length
    // A dropped ask is one quiet line under the cards until its undo runs out.
    const dropped = asks.filter((ask) => ask.state === "dropped")
    const keyedFirst = keyedOf(terminals, asks)
    const busy = working(terminals)
    const idle = quiet(terminals, seen)
    const parkableIdle = idle.filter(parkable)
    const bots = botsRunning(terminals)
    const keyed = keyedFirst?.kind === "terminal" ? keyedFirst.terminal : undefined
    const askCard = (ask: Ask, first: boolean) =>
      AskCard(h, {
        key: ask.id,
        props: {
          ask,
          first,
          keyed: active && keyedFirst?.kind === "ask" && keyedFirst.ask.id === ask.id,
          linked: true,
        },
        onEmit: { Settled: ({ ask: settled }) => NowMessage.SettledAskCard({ ask: settled }) },
      })
    const choices = choicesOf(model)
    const folder = folderOf(model, terminals)
    const checkout = checkoutOf(model, folder)
    const who = (terminal: Terminal) =>
      `${projectOf(terminal)} · ${botOf(terminal) ?? titleOf(terminal)}`

    const card = (terminal: Terminal, first: boolean) => {
      const question = questionOf(terminal)
      const waits = attention(terminal) === "needs-you"
      const trust = asksTrust(terminal)
      return h.article
        .class(first ? "card card-first" : "card")
        .attr("data-attention", attention(terminal))
        .attr("aria-label", who(terminal))
        .children(
          h.header
            .class("card-head")
            .children(
              h.span.class("card-who").children(who(terminal)),
              h.span
                .class("card-kind")
                .children(waits ? (terminal.status?.kind ?? "question") : attention(terminal)),
            ),
          h.p
            .class("card-text")
            .children(trust ? "Trust this folder?" : (question?.text ?? summary(terminal))),
          trust && h.p.class("card-detail").children(terminal.cwd ?? "Its folder is not known."),
          h.div.class("card-actions").children(
            trust &&
              h.button
                .class("action action-primary")
                .on("click", NowMessage.ClickedTrust({ address: terminal.address }))
                .children("Trust"),
            (question?.options ?? []).map((option, index) =>
              h.button
                .class("action action-primary")
                .on(
                  "click",
                  NowMessage.ClickedOption({
                    address: terminal.address,
                    choice: index + 1,
                    expect: terminal.status?.msg ?? "",
                  }),
                )
                .children(terminal === keyed && h.kbd.children(String(index + 1)), option),
            ),
            h.button
              .class(question || trust ? "action" : "action action-primary")
              .on("click", NowMessage.ClickedOpen({ address: terminal.address }))
              .children("Open", first && h.kbd.children("⏎")),
            !waits &&
              h.button
                .class("action")
                .on("click", NowMessage.ClickedDismiss({ address: terminal.address }))
                .children("Dismiss", terminal === done[0] && h.kbd.children("d")),
            !waits &&
              parkable(terminal) &&
              h.button
                .class("action action-quiet")
                .attr("aria-label", `Park ${titleOf(terminal)}`)
                .on("click", NowMessage.ClickedPark({ address: terminal.address }))
                .children("Park"),
            !waits &&
              startedByLasso(terminal) &&
              h.button
                .class("action action-quiet")
                .attr("aria-label", `Close ${titleOf(terminal)}`)
                .on("click", NowMessage.ClickedClose({ address: terminal.address }))
                .children("Close"),
          ),
        )
    }

    // A right click on a row opens its menu; one with nothing to offer keeps the browser's.
    const row = (terminal: Terminal, closable: boolean) =>
      h.div
        .class("row")
        .attr("data-attention", attention(terminal))
        .on(
          "contextmenu",
          ({ x, y }) =>
            menuItems(terminal).length > 0
              ? NowMessage.OpenedMenu({ address: terminal.address, x, y })
              : undefined,
          { preventDefault: true },
        )
        .children(
          h.button
            .class("row-open")
            .on("click", NowMessage.ClickedOpen({ address: terminal.address }))
            .children(
              h.span.class("dot"),
              h.span.class("row-who").children(who(terminal)),
              h.span.class("row-text").children(terminal.status?.msg ?? terminal.program ?? ""),
            ),
          closable &&
            parkable(terminal) &&
            h.button
              .class("row-close row-park")
              .attr("aria-label", `Park ${titleOf(terminal)}`)
              .on("click", NowMessage.ClickedPark({ address: terminal.address }))
              .children("Park"),
          closable &&
            startedByLasso(terminal) &&
            h.button
              .class("row-close")
              .attr("aria-label", `Close ${titleOf(terminal)}`)
              .on("click", NowMessage.ClickedClose({ address: terminal.address }))
              .children("Close"),
        )

    const parkedRow = (parked: Parked) =>
      h.li
        .key(String(parked.id))
        .class("row parked-row")
        .children(
          h.div.class("parked-what").children(
            h.span.class("dot"),
            h.span.class("row-who").children(`${projectOfParked(parked)} · ${parked.title}`),
            // The question takes the summary's place, so neither is cut short.
            model.forgetting === parked.id
              ? h.span
                  .class("row-text parked-confirm")
                  .children(`Forget ${parked.title}? Its conversation stays in its folder.`)
              : [
                  h.span.class("row-text").children(parked.summary ?? ""),
                  h.span.class("parked-ago").children(ago(model.now, parked.parkedMs)),
                ],
          ),
          model.forgetting === parked.id
            ? [
                h.button
                  .class("row-close row-forget")
                  .on("click", NowMessage.ClickedConfirmForget({ id: parked.id }))
                  .children("Forget"),
                h.button
                  .class("row-close row-park")
                  .on("click", NowMessage.ClickedKeepParked())
                  .children("Keep"),
              ]
            : [
                h.button
                  .class("row-close row-park")
                  .attr("aria-label", `Resume ${parked.title}`)
                  .on("click", NowMessage.ClickedResume({ id: parked.id }))
                  .children(model.resuming === parked.id ? "Resuming…" : "Resume"),
                h.button
                  .class("row-close")
                  .attr("aria-label", `Forget ${parked.title}`)
                  .on("click", NowMessage.ClickedForget({ id: parked.id }))
                  .children("Forget…"),
              ],
        )

    const menu = model.menu
    const menuFor =
      menu === null ? undefined : terminals.find((one) => one.live && one.address === menu.address)
    const items = menuFor ? menuItems(menuFor) : []

    return h.div.class("now").children(
      menu !== null &&
        menuFor !== undefined &&
        items.length > 0 &&
        TerminalMenu(h, {
          key: menuKey(menu),
          props: { x: menu.x, y: menu.y, label: titleOf(menuFor), items },
          onEmit: {
            Chose: ({ item }) => NowMessage.ChoseMenu({ address: menu.address, item }),
            Dismissed: () => NowMessage.DismissedMenu({ n: menu.n }),
          },
        }),
      h.section.class("now-queue").children(
        h.h2
          .class("now-title")
          .children(count === 0 ? "Nothing needs you" : `Needs you · ${count}`),
        model.error !== null && h.p.class("now-error").attr("role", "alert").children(model.error),
        model.notice !== null &&
          h.p.class("now-notice").attr("role", "status").children(model.notice),
        blocked.map((one, index) =>
          one.kind === "ask" ? askCard(one.ask, index === 0) : card(one.terminal, index === 0),
        ),
        done.map((terminal, index) => card(terminal, blocked.length + index === 0)),
        dropped.map((ask) => askCard(ask, false)),
      ),
      h.section.class("now-lists").children(
        h.h3.class("now-sub").children(`Working · ${busy.length}`),
        busy.map((terminal) => row(terminal, false)),
        h.div.class("now-subhead").children(
          h.h3.class("now-sub").children(`Quiet · ${idle.length}`),
          parkableIdle.length > 0 &&
            h.button
              .class("now-subaction")
              .on("click", NowMessage.ClickedParkQuiet())
              .children(model.parking ? "Parking…" : "Park all quiet"),
        ),
        idle.map((terminal) => row(terminal, true)),
        // Silent until something is parked, and folded until asked for.
        model.parked.length > 0 &&
          h.h3.class("now-sub").children(
            h.button
              .class("now-fold")
              .attr("aria-expanded", model.parkedOpen ? "true" : "false")
              .attr("aria-controls", h.id("parked"))
              .on("click", NowMessage.ClickedParked())
              .children(`Parked · ${model.parked.length}`),
          ),
        model.parked.length > 0 &&
          model.parkedOpen &&
          h.ul
            .class("parked")
            .id(h.id("parked"))
            .attr("aria-label", "Parked agents")
            .children(model.parked.map(parkedRow)),
        // Silent until there is a bot to list.
        bots.length > 0 && h.h3.class("now-sub").children(`Bots · ${bots.length}`),
        bots.map((terminal) => row(terminal, false)),
      ),
      h.form
        .class("launch")
        .on("submit", NowMessage.SubmittedAgent(), { preventDefault: true })
        .children(
          h.div.class("launch-project").children(
            h.input
              .class("launch-folder")
              .attr("role", "combobox")
              .attr("aria-label", "Project")
              .attr("aria-expanded", model.picking ? "true" : "false")
              .attr("aria-controls", h.id("projects"))
              .attr("autocomplete", "off")
              .attr("spellcheck", "false")
              .attr("placeholder", "Project or /path")
              .value(model.picking ? model.filter : projectLabel(model.projects, folder))
              .on("focus", NowMessage.FocusedProject())
              .on("blur", NowMessage.BlurredProject())
              .on("input", ({ value }) => NowMessage.UpdatedProjectFilter({ value }))
              .on(
                "keydown",
                ({ key }) =>
                  model.picking &&
                  (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === "Escape")
                    ? NowMessage.PressedProjectKey({ key })
                    : undefined,
                { preventDefault: true },
              ),
            model.picking &&
              h.ul
                .class("launch-list")
                .id(h.id("projects"))
                .attr("role", "listbox")
                .attr("aria-label", "Projects")
                .children(
                  choices.length === 0
                    ? h.li.class("launch-none").children("No project matches. Type a /path.")
                    : choices.map((project, index) =>
                        h.li
                          .class(
                            index === model.highlighted
                              ? "launch-option launch-option-on"
                              : "launch-option",
                          )
                          .attr("role", "option")
                          .attr("aria-selected", index === model.highlighted ? "true" : "false")
                          // A press, not a click: the field must keep focus until the pick lands.
                          .on("mousedown", NowMessage.ClickedProject({ path: project.path }), {
                            preventDefault: true,
                          })
                          .children(
                            h.span.class("launch-option-name").children(project.name),
                            project.path !== project.name &&
                              // Cut from the left, where paths agree; the mark keeps the slashes in place.
                              h.span.class("launch-option-path").children(`\u200e${project.path}`),
                          ),
                      ),
                ),
          ),
          h.div
            .class("launch-checkout")
            .attr("role", "radiogroup")
            .attr("aria-label", "Where the agent works")
            .children(
              h.button
                .class("launch-choice")
                .attr("type", "button")
                .attr("role", "radio")
                .attr("aria-checked", checkout === "none" ? "true" : "false")
                .on("click", NowMessage.ClickedInRepo())
                .children("In the repo"),
              h.button
                .class("launch-choice")
                .attr("type", "button")
                .attr("role", "radio")
                .attr("aria-checked", checkout === "worktree" ? "true" : "false")
                .on("click", NowMessage.ClickedOwnWorktree())
                .children("Own worktree"),
            ),
          h.input
            .class("launch-prompt")
            .ref(Prompt)
            .attr("aria-label", "Prompt for a new agent")
            .attr("placeholder", "Start an agent: what should it do?")
            .value(model.prompt)
            .on("input", ({ value }) => NowMessage.UpdatedPrompt({ value })),
          h.button
            .class("action action-primary launch-start")
            .attr("type", "submit")
            .children(model.starting ? "Starting…" : "Start"),
        ),
    )
  },
})
