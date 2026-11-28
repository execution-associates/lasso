import { Command, Component, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Option, Schema } from "effect"
import {
  asking,
  asksTrust,
  attention,
  botOf,
  botsRunning,
  finished,
  projectOf,
  questionOf,
  quiet,
  startedByLasso,
  summary,
  Terminal,
  titleOf,
  working,
} from "../domain/fleet.ts"
import { Project, projectChoices, projectLabel } from "../domain/projects.ts"
import { remember, remembered } from "../storage.ts"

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
})

export const NowEvents = UiSchema.TaggedEnum({
  /** The person wants a terminal on stage. */
  RequestedOpen: { address: Schema.String },
  /** The person has seen a finished terminal's result and wants its card gone. */
  RequestedDismiss: { address: Schema.String },
  /** An agent was started; its terminal's address, when lasso knows it. */
  StartedAgent: { address: Schema.NullOr(Schema.String) },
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
  (body) =>
    Effect.promise(async () => {
      try {
        const { ok, answer, status } = await post("/api/terminals/close", body)
        if (!ok) return NowMessage.FailedCloseTerminal({ reason: reasonOf(answer, status) })
        // A worktree that still holds work is left where it is, and says why.
        const checkout = answer.checkout as
          | { readonly removed?: unknown; readonly reason?: unknown }
          | undefined
        return NowMessage.SucceededCloseTerminal({
          kept:
            checkout && checkout.removed === false
              ? typeof checkout.reason === "string" && checkout.reason !== ""
                ? checkout.reason
                : "it could not be removed"
              : null,
        })
      } catch {
        return NowMessage.FailedCloseTerminal({ reason: "lasso did not answer" })
      }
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
    }).run(ListProjects.make()),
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
      $.evolve({ notice: kept === null ? null : `Worktree kept: ${kept}` }),
    PressedEnter: ($) => {
      const first = asking($.props.terminals)[0] ?? finished($.props.terminals, $.props.seen)[0]
      return first ? $.emit(NowEvents.RequestedOpen({ address: first.address })) : $.model
    },
    PressedDismiss: ($) => {
      const first = finished($.props.terminals, $.props.seen)[0]
      return first ? $.emit(NowEvents.RequestedDismiss({ address: first.address })) : $.model
    },
    PressedDigit: ($, { digit }) => {
      const first = asking($.props.terminals).find((terminal) => questionOf(terminal))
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
  ],
  view: (h, model) => {
    const { terminals, seen } = h.props
    const questions = asking(terminals)
    const done = finished(terminals, seen)
    const cards = [...questions, ...done]
    const busy = working(terminals)
    const idle = quiet(terminals, seen)
    const bots = botsRunning(terminals)
    const keyed = questions.find((terminal) => questionOf(terminal))
    const choices = choicesOf(model)
    const folder = folderOf(model, terminals)
    const checkout = checkoutOf(model, folder)
    const who = (terminal: Terminal) =>
      `${projectOf(terminal)} · ${botOf(terminal) ?? titleOf(terminal)}`

    const card = (terminal: Terminal, first: boolean) => {
      const question = questionOf(terminal)
      const asks = attention(terminal) === "needs-you"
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
                .children(asks ? (terminal.status?.kind ?? "question") : attention(terminal)),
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
            !asks &&
              h.button
                .class("action")
                .on("click", NowMessage.ClickedDismiss({ address: terminal.address }))
                .children("Dismiss", terminal === done[0] && h.kbd.children("d")),
            !asks &&
              startedByLasso(terminal) &&
              h.button
                .class("action action-quiet")
                .attr("aria-label", `Close ${titleOf(terminal)}`)
                .on("click", NowMessage.ClickedClose({ address: terminal.address }))
                .children("Close"),
          ),
        )
    }

    const row = (terminal: Terminal, closable: boolean) =>
      h.div
        .class("row")
        .attr("data-attention", attention(terminal))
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
            startedByLasso(terminal) &&
            h.button
              .class("row-close")
              .attr("aria-label", `Close ${titleOf(terminal)}`)
              .on("click", NowMessage.ClickedClose({ address: terminal.address }))
              .children("Close"),
        )

    return h.div.class("now").children(
      h.section.class("now-queue").children(
        h.h2
          .class("now-title")
          .children(cards.length === 0 ? "Nothing needs you" : `Needs you · ${cards.length}`),
        model.error !== null && h.p.class("now-error").attr("role", "alert").children(model.error),
        model.notice !== null &&
          h.p.class("now-notice").attr("role", "status").children(model.notice),
        cards.map((terminal, index) => card(terminal, index === 0)),
      ),
      h.section.class("now-lists").children(
        h.h3.class("now-sub").children(`Working · ${busy.length}`),
        busy.map((terminal) => row(terminal, false)),
        h.h3.class("now-sub").children(`Quiet · ${idle.length}`),
        idle.map((terminal) => row(terminal, true)),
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
