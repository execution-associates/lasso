import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { kindLabel, parseQuestion } from "@lasso/protocol"
import { Effect, Schema, Stream } from "effect"
import {
  attention,
  byProject,
  Fleet,
  fleetChanges,
  projectOf,
  type Terminal,
  titleOf,
} from "./domain/fleet.ts"
import { TerminalPane } from "./terminal/TerminalPane.ts"

const AppMessage = UiSchema.TaggedEnum({
  ChangedFleet: { fleet: Fleet },
  ClickedNow: {},
  ClickedTerminal: { address: Schema.String },
  ClickedDismiss: { address: Schema.String },
  ClickedOption: { address: Schema.String, choice: Schema.Number, expect: Schema.String },
  FailedAnswer: { reason: Schema.String },
  PressedEnter: {},
  PressedDismiss: {},
  UpdatedPrompt: { value: Schema.String },
  UpdatedFolder: { value: Schema.String },
  SubmittedAgent: {},
  SucceededStartAgent: { address: Schema.NullOr(Schema.String) },
  FailedStartAgent: { reason: Schema.String },
})

const StartAgent = Command.make(
  "agents/StartAgent",
  { args: { cwd: Schema.String, prompt: Schema.String } },
  (body) =>
    Effect.promise(async () => {
      try {
        const response = await fetch("/api/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
        const answer = (await response.json()) as { address?: string | null; error?: string }
        return response.ok
          ? AppMessage.SucceededStartAgent({ address: answer.address ?? null })
          : AppMessage.FailedStartAgent({ reason: answer.error ?? `HTTP ${response.status}` })
      } catch {
        return AppMessage.FailedStartAgent({ reason: "lasso did not answer" })
      }
    }),
)

const Answer = Command.make(
  "now/Answer",
  { args: { terminal: Schema.String, choice: Schema.Number, expect: Schema.String } },
  (body) =>
    Effect.promise(async () => {
      try {
        const response = await fetch("/api/answer", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
        if (response.ok) return Component.noop
        const answer = (await response.json()) as { error?: string }
        return AppMessage.FailedAnswer({ reason: answer.error ?? `HTTP ${response.status}` })
      } catch {
        return AppMessage.FailedAnswer({ reason: "lasso did not answer" })
      }
    }),
)

const empty: Fleet = { core: "", connected: false, terminals: [] }

const AppModel = Schema.Struct({
  fleet: Fleet,
  /** The terminal on stage, or null for the Now screen. */
  focused: Schema.NullOr(Schema.String),
  /** The turn each finished terminal was at when the person last looked. */
  seen: Schema.Record(Schema.String, Schema.Number),
  prompt: Schema.String,
  folder: Schema.String,
  starting: Schema.Boolean,
  startError: Schema.NullOr(Schema.String),
  /** A terminal lasso just started, to put on stage once the fleet lists it. */
  awaiting: Schema.NullOr(Schema.String),
})
type AppModel = typeof AppModel.Type

const live = (model: AppModel) => model.fleet.terminals.filter((terminal) => terminal.live)

const needsYou = (model: AppModel) =>
  live(model)
    .filter((terminal) => attention(terminal) === "needs-you")
    .sort((a, b) => (a.statusMs ?? 0) - (b.statusMs ?? 0))

const finished = (model: AppModel) =>
  live(model)
    .filter(
      (terminal) =>
        (attention(terminal) === "done" || attention(terminal) === "error") &&
        model.seen[terminal.address] !== terminal.turn,
    )
    .sort((a, b) => (a.statusMs ?? 0) - (b.statusMs ?? 0))

const look = (model: AppModel, address: string) => {
  const terminal = model.fleet.terminals.find((one) => one.address === address)
  return terminal ? { ...model.seen, [address]: terminal.turn } : model.seen
}

const summary = (terminal: Terminal): string => {
  if (terminal.status?.msg) return terminal.status.msg
  switch (attention(terminal)) {
    case "needs-you":
      return terminal.status?.kind === "permission"
        ? "Waiting for permission."
        : "Waiting for your answer."
    case "done":
      return "Finished."
    case "error":
      return "Stopped on an error."
    default:
      return ""
  }
}

export const App = Html.component({
  name: "App",
  model: AppModel,
  message: AppMessage,
}).make({
  init: () => ({
    fleet: empty,
    focused: null,
    seen: {},
    prompt: "",
    folder: "",
    starting: false,
    startError: null,
    awaiting: null,
  }),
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
        folder:
          $.model.folder !== ""
            ? $.model.folder
            : (fleet.terminals.find((terminal) => terminal.cwd !== null)?.cwd ?? ""),
      })
    },
    ClickedNow: ($) => $.evolve({ focused: null }),
    ClickedTerminal: ($, { address }) =>
      $.evolve({ focused: address, seen: look($.model, address) }),
    ClickedDismiss: ($, { address }) => $.evolve({ seen: look($.model, address) }),
    ClickedOption: ($, { address, choice, expect }) =>
      $.evolve({ startError: null }).run(Answer.make({ terminal: address, choice, expect })),
    FailedAnswer: ($, { reason }) => $.evolve({ startError: reason }),
    PressedEnter: ($) => {
      const first = needsYou($.model)[0] ?? finished($.model)[0]
      return first
        ? $.evolve({ focused: first.address, seen: look($.model, first.address) })
        : $.model
    },
    PressedDismiss: ($) => {
      const first = finished($.model)[0]
      return first ? $.evolve({ seen: look($.model, first.address) }) : $.model
    },
    UpdatedPrompt: ($, { value }) => $.evolve({ prompt: value }),
    UpdatedFolder: ($, { value }) => $.evolve({ folder: value }),
    SubmittedAgent: ($) =>
      $.model.starting || $.model.prompt.trim() === ""
        ? $.model
        : $.evolve({ starting: true, startError: null }).run(
            StartAgent.make({ cwd: $.model.folder.trim(), prompt: $.model.prompt.trim() }),
          ),
    SucceededStartAgent: ($, { address }) =>
      $.evolve({ starting: false, prompt: "", awaiting: address }),
    FailedStartAgent: ($, { reason }) => $.evolve({ starting: false, startError: reason }),
  },
  subscriptions: ({ model }) => [
    Subscription.make("fleet", "live", () =>
      fleetChanges.pipe(Stream.map((fleet) => AppMessage.ChangedFleet({ fleet }))),
    ),
    model.focused === null &&
      HtmlSubscription.shortcuts([
        { key: "Enter", message: AppMessage.PressedEnter() },
        { key: "d", message: AppMessage.PressedDismiss() },
      ]),
  ],
  view: (h, model) => {
    const focused = model.fleet.terminals.find(
      (terminal) => terminal.live && terminal.address === model.focused,
    )
    const asking = needsYou(model)
    const done = finished(model)
    const waiting = asking.length + done.length
    const working = live(model).filter((terminal) => attention(terminal) === "working")
    const quiet = live(model).filter(
      (terminal) =>
        !asking.includes(terminal) && !done.includes(terminal) && !working.includes(terminal),
    )

    const card = (terminal: Terminal, first: boolean) => {
      const question =
        terminal.status?.kind === "question" ? parseQuestion(terminal.status.msg) : undefined
      return h.article
        .class(first ? "card card-first" : "card")
        .attr("data-attention", attention(terminal))
        .children(
          h.header
            .class("card-head")
            .children(
              h.span.class("card-who").children(`${projectOf(terminal)} · ${titleOf(terminal)}`),
              h.span
                .class("card-kind")
                .children(
                  attention(terminal) === "needs-you"
                    ? (terminal.status?.kind ?? "question")
                    : attention(terminal),
                ),
            ),
          h.p.class("card-text").children(question?.text ?? summary(terminal)),
          h.div.class("card-actions").children(
            (question?.options ?? []).map((option, index) =>
              h.button
                .class("action action-primary")
                .on(
                  "click",
                  AppMessage.ClickedOption({
                    address: terminal.address,
                    choice: index + 1,
                    expect: terminal.status?.msg ?? "",
                  }),
                )
                .children(option),
            ),
            h.button
              .class(question ? "action" : "action action-primary")
              .on("click", AppMessage.ClickedTerminal({ address: terminal.address }))
              .children(first ? "Open  ⏎" : "Open"),
            attention(terminal) !== "needs-you" &&
              h.button
                .class("action")
                .on("click", AppMessage.ClickedDismiss({ address: terminal.address }))
                .children(first && asking.length === 0 ? "Dismiss  d" : "Dismiss"),
          ),
        )
    }

    const row = (terminal: Terminal) =>
      h.button
        .class("row")
        .attr("data-attention", attention(terminal))
        .on("click", AppMessage.ClickedTerminal({ address: terminal.address }))
        .children(
          h.span.class("dot"),
          h.span.class("row-who").children(`${projectOf(terminal)} · ${titleOf(terminal)}`),
          h.span.class("row-text").children(terminal.status?.msg ?? terminal.program ?? ""),
        )

    const now = h.div.class("now").children(
      h.section.class("now-queue").children(
        h.h2
          .class("now-title")
          .children(waiting === 0 ? "Nothing needs you" : `Needs you · ${waiting}`),
        model.startError !== null && h.p.class("launch-error").children(model.startError),
        [...asking, ...done].map((terminal, index) => card(terminal, index === 0)),
      ),
      h.section
        .class("now-lists")
        .children(
          h.h3.class("now-sub").children(`Working · ${working.length}`),
          working.map(row),
          h.h3.class("now-sub").children(`Quiet · ${quiet.length}`),
          quiet.map(row),
        ),
      h.form
        .class("launch")
        .on("submit", AppMessage.SubmittedAgent(), { preventDefault: true })
        .children(
          h.input
            .class("launch-folder")
            .attr("aria-label", "Folder")
            .attr("placeholder", "/path/to/project")
            .value(model.folder)
            .on("input", ({ value }) => AppMessage.UpdatedFolder({ value })),
          h.input
            .class("launch-prompt")
            .attr("aria-label", "Prompt for a new agent")
            .attr("placeholder", "Start an agent: what should it do?")
            .value(model.prompt)
            .on("input", ({ value }) => AppMessage.UpdatedPrompt({ value })),
          h.button
            .class("action action-primary")
            .attr("type", "submit")
            .children(model.starting ? "Starting…" : "Start"),
        ),
    )

    return h.div.class("deck").children(
      h.nav.class("strip").children(
        h.button
          .class(model.focused === null ? "chip chip-focused" : "chip")
          .attr("data-attention", waiting > 0 ? "needs-you" : "quiet")
          .on("click", AppMessage.ClickedNow())
          .children(h.span.class("dot"), waiting > 0 ? `Now · ${waiting}` : "Now"),
        byProject(model.fleet.terminals).map((project) =>
          h.div.class("strip-project").children(
            h.span.class("strip-name").children(project.name),
            project.terminals.map((terminal) =>
              h.button
                .class(terminal.address === model.focused ? "chip chip-focused" : "chip")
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
          ? TerminalPane(h, {
              key: focused.address,
              props: {
                address: focused.address,
                own: focused.labels[kindLabel] !== undefined,
                cols: focused.cols,
                rows: focused.rows,
              },
            })
          : now,
      ),
      h.footer
        .class("bar")
        .children(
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
