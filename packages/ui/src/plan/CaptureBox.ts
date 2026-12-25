// The New task box: one line, and under it what the server will make of it,
// worked out here as it is typed (where, the day, the star, the bot, what it
// comes after). It starts on the area or project being looked at. Enter adds
// the task and keeps the box open for the next; ⌘↵ adds it and starts an
// agent on it in its place's repo; Escape closes it.
import { keyLabel, mac } from "../domain/shortcuts.ts"
import { Command, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { leadYou, PlanSnapshot, Project } from "@throne/protocol"
import { Effect, Schema } from "effect"
import { Modal } from "../ui/Modal.ts"
import { startAgent } from "../client.ts"
import { addTask, updateTask } from "./client.ts"
import { afterOf, botOf, parseCapture, placeOf } from "./capture.ts"
import { dayLabel } from "./days.ts"

export const CaptureMessage = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  Submitted: {},
  SubmittedWithAgent: {},
  Added: { said: Schema.String },
  StartedAgent: { said: Schema.String, address: Schema.String, title: Schema.String },
  Failed: { reason: Schema.String },
  Closed: {},
})
export type CaptureMessage = typeof CaptureMessage.Type

export const CaptureEvents = UiSchema.TaggedEnum({
  Closed: {},
  /** A task was added: the Plan has a new revision to load. */
  Added: { said: Schema.String },
  /** ⌘↵: an agent was started on the new task. */
  StartedAgent: { address: Schema.String, title: Schema.String },
})

const Context = Schema.Struct({
  areaId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
})

const Add = Command.make(
  "plan/AddTask",
  { args: { text: Schema.String, context: Context } },
  ({ text, context }) =>
    Effect.promise(async () => {
      const where = /(?:^|\s)#\S/.test(text)
      const got = await addTask({
        text,
        ...(where ? {} : { areaId: context.areaId, projectId: context.projectId }),
      })
      return got.ok
        ? CaptureMessage.Added({ said: got.value.said })
        : CaptureMessage.Failed({ reason: got.reason })
    }),
)

/** Where ⌘↵ starts its agent: the place's first repo throne knows, as a project folder. */
export const repoFor = (
  plan: PlanSnapshot,
  text: string,
  context: { readonly areaId: string | null; readonly projectId: string | null },
  projects: ReadonlyArray<Project>,
): Project | null => {
  const captured = parseCapture(text, plan.today)
  const place = placeOf(plan, captured.where, context)
  const names = [...(place.project?.repos ?? []), ...(place.area?.repos ?? [])]
  for (const name of names) {
    const found = projects.find((one) => one.name === name)
    if (found) return found
  }
  return null
}

const AddAndStart = Command.make(
  "plan/AddAndStart",
  {
    args: {
      text: Schema.String,
      title: Schema.String,
      context: Context,
      cwd: Schema.String,
      scheme: Schema.Literals(["light", "dark"]),
    },
  },
  ({ text, title, context, cwd, scheme }) =>
    Effect.promise(async () => {
      const where = /(?:^|\s)#\S/.test(text)
      const added = await addTask({
        text,
        ...(where ? {} : { areaId: context.areaId, projectId: context.projectId }),
      })
      if (!added.ok) return CaptureMessage.Failed({ reason: added.reason })
      const taskId = added.value.taskId
      // Without the new task's id the agent could not be tied to it: start none.
      if (taskId === undefined)
        return CaptureMessage.Failed({
          reason: "Added the task, but the answer did not name it, so no agent was started.",
        })
      const started = await startAgent({ cwd, prompt: title, checkout: "worktree", title, scheme })
      if (!started.ok)
        return CaptureMessage.Failed({
          reason: `Added the task, but the agent did not start: ${started.reason}`,
        })
      const address = started.value.address
      if (address === null)
        return CaptureMessage.Failed({
          reason:
            "Added the task; the agent is starting without an address yet, so tie it from the task.",
        })
      const linked = await updateTask(taskId, { agent: address })
      if (!linked.ok)
        return CaptureMessage.Failed({
          reason: `Started ${address}, but could not tie it to the task: ${linked.reason}`,
        })
      return CaptureMessage.StartedAgent({
        said: `Added it and started ${address} on it.`,
        address,
        title,
      })
    }),
)

const CaptureModel = Schema.Struct({
  text: Schema.String,
  pending: Schema.Boolean,
  /** The server's last word: what it added, or why it could not. */
  said: Schema.NullOr(Schema.String),
  error: Schema.Boolean,
})

export const Capture = Html.component({
  name: "Capture",
  props: Schema.Struct({
    plan: Schema.NullOr(PlanSnapshot),
    context: Context,
    text: Schema.String,
    /** The project folders throne knows: where ⌘↵ starts an agent. */
    projects: Schema.Array(Project),
    scheme: Schema.Literals(["light", "dark"]),
  }),
  model: CaptureModel,
  message: CaptureMessage,
  events: CaptureEvents,
  restore: false,
}).make({
  init: ($) => $.set({ text: $.props.text, pending: false, said: null, error: false }),
  update: {
    // An edit answers a refusal ("Which one? …"), so the refusal goes with it.
    Typed: ($, { text }) => $.evolve($.model.error ? { text, said: null, error: false } : { text }),
    Submitted: ($) => {
      const text = $.model.text.trim()
      if (text === "" || $.model.pending) return $.model
      return $.evolve({ pending: true }).run(Add.make({ text, context: $.props.context }))
    },
    SubmittedWithAgent: ($) => {
      const text = $.model.text.trim()
      const plan = $.props.plan
      if (text === "" || $.model.pending || plan === null) return $.model
      const repo = repoFor(plan, text, $.props.context, $.props.projects)
      if (repo === null)
        return $.evolve({
          said: "No repo for an agent here: give the area or project a repo throne knows, or press ↵.",
          error: true,
        })
      const title = parseCapture(text, plan.today).title
      return $.evolve({ pending: true }).run(
        AddAndStart.make({
          text,
          title,
          context: $.props.context,
          cwd: repo.path,
          scheme: $.props.scheme,
        }),
      )
    },
    StartedAgent: ($, { said, address, title }) =>
      $.evolve({ text: "", pending: false, said, error: false })
        .emit(CaptureEvents.Added({ said }))
        .emit(CaptureEvents.StartedAgent({ address, title })),
    Added: ($, { said }) =>
      $.evolve({ text: "", pending: false, said: said || "Added.", error: false }).emit(
        CaptureEvents.Added({ said }),
      ),
    Failed: ($, { reason }) => $.evolve({ pending: false, said: reason, error: true }),
    Closed: ($) => $.emit(CaptureEvents.Closed()),
  },
  subscriptions: () => [
    HtmlSubscription.shortcuts([
      {
        key: "Enter",
        ...(mac() ? { meta: true } : { ctrl: true }),
        whileTyping: true,
        message: CaptureMessage.SubmittedWithAgent(),
      },
    ]),
  ],
  view: (h, model) => {
    const props = h.props
    return Modal(h, {
      key: "capture",
      open: true,
      onClose: CaptureMessage.Closed(),
      place: "top",
      popupClass: "plan-capture",
      content: (dialog) =>
        h.form
          .class("flex flex-col")
          .on("submit", CaptureMessage.Submitted(), { preventDefault: true })
          .children(
            dialog.title(h.h2.class("sr-only")).children("New task"),
            h.div.class("flex items-center gap-3 border-b border-line px-4").children(
              dialog
                .initialFocus(
                  h.input.class(
                    "plan-capture-input h-bar min-w-0 flex-1 bg-transparent text-14 text-strong placeholder:text-muted focus:outline-none",
                  ),
                )
                .attr("type", "text")
                .attr("aria-label", "New task")
                .attr("placeholder", "A task… #where fri ! @bot after …")
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .attr("aria-busy", model.pending ? "true" : undefined)
                .value(model.text)
                .on("input", ({ value }) => CaptureMessage.Typed({ text: value })),
              h.span.class("flex-none font-mono text-11 text-muted").children(keyLabel("new-task")),
            ),
            props.plan !== null && Chips(h, props.plan, props.context, model.text),
            h.div
              .class("flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-12 text-muted")
              .children(
                model.said !== null &&
                  h.span
                    .class(
                      "plan-capture-said min-w-0 flex-1",
                      // A refusal names its candidates in full, so it wraps.
                      model.error ? "basis-full text-bad" : "truncate-1 text-ink",
                    )
                    .attr("role", model.error ? "alert" : "status")
                    .children(model.said),
                h.span.class("ml-auto flex-none").children("↵ add, and stay for the next"),
                h.span
                  .class("plan-capture-agent flex-none")
                  .attr(
                    "title",
                    props.plan !== null &&
                      repoFor(props.plan, model.text, props.context, props.projects) !== null
                      ? `In ${repoFor(props.plan, model.text, props.context, props.projects)!.name}`
                      : "Needs a repo on the area or project",
                  )
                  .children("⌘↵ add and start an agent"),
                h.span.class("flex-none").children("Esc close"),
              ),
          ),
    })
  },
})

type H = Html.H<CaptureMessage>

/** What the line will make: where, the day, the star, who carries it, what it comes after. */
const Chips = (
  h: H,
  plan: PlanSnapshot,
  context: { readonly areaId: string | null; readonly projectId: string | null },
  text: string,
) => {
  const captured = parseCapture(text, plan.today)
  const place = placeOf(plan, captured.where, context)
  const bot = botOf(captured, place)
  const after = afterOf(plan, captured.after)
  const where = place.ambiguous
    ? `#${captured.where ?? ""}: which one?`
    : place.unknown
      ? `#${captured.where ?? ""}: no such place`
      : place.project
        ? `${place.area?.name ?? ""} › ${place.project.client ? `${place.project.client} · ` : ""}${place.project.name}`
        : (place.area?.name ?? "No area")
  // Until the place resolves, who covers it is not known yet.
  const unsettled = place.ambiguous || place.unknown
  const who =
    unsettled && bot.how !== "named"
      ? "pick a place first"
      : place.area === null && place.project === null && bot.how !== "named"
        ? captured.me
          ? "you · no area yet: to file"
          : "no area yet: to file"
        : bot.bot === leadYou
          ? "yours: no bot carries it"
          : captured.me
            ? bot.bot
              ? `you · ${bot.bot} gets it ready`
              : "you"
            : bot.bot === null
              ? "to route: no bot covers it"
              : bot.how === "named"
                ? bot.bot
                : `${bot.bot}, its lead`
  const chip = (hook: string, value: string, hint: string, tone = "text-ink") =>
    h.span
      .key(hook)
      .class(`plan-chip-${hook}`, "flex min-w-0 flex-col gap-1")
      .children(
        h.span.class("truncate-1 text-13", tone).children(value),
        h.span.class("truncate-1 text-11 text-muted").children(hint),
      )
  return h.div
    .class("plan-chips flex flex-wrap items-start gap-x-8 gap-y-2 border-b border-line px-4 py-3")
    .attr("aria-live", "polite")
    .children(
      chip("where", where, "#where", place.ambiguous || place.unknown ? "text-warn" : "text-ink"),
      chip("day", captured.due ? dayLabel(captured.due, plan.today) : "no day", "a day"),
      chip(
        "star",
        captured.starred ? "★" : "☆",
        "!",
        captured.starred ? "text-accent" : "text-muted",
      ),
      chip(
        "bot",
        who,
        "@bot for another · @me if it takes you in person",
        unsettled && bot.how !== "named"
          ? "text-muted"
          : bot.bot === null && place.area !== null
            ? "text-warn"
            : "text-ink",
      ),
      captured.after !== undefined &&
        chip(
          "after",
          after ? `after ${after.title}` : `after "${captured.after}": no one task`,
          "after …",
          after ? "text-ink" : "text-warn",
        ),
    )
}
