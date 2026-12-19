import { Command, Router, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { AppRoute, href, jobRoute, jobsRoute } from "../routes.ts"
import { Bar } from "../ui.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Intro, Panel } from "../ui/Panel.ts"
import { Switch } from "../ui/Switch.ts"
import { createJob, getJob, JobView, updateJob } from "./client.ts"
import { bodyClass, pageClass, Problem } from "./parts.ts"
import {
  addStep,
  DraftStep,
  draftsOf,
  fieldsOf,
  joinAbove,
  kindLabels,
  leaveGroup,
  moveStep,
  removeStep,
  renameGroup,
  specFrom,
  specOf,
  StepKind,
  stepKinds,
} from "./spec.ts"

const Field = Schema.Literals(["name", "description", "timeout"])

export const JobEditorMessage = UiSchema.TaggedEnum({
  Loaded: { job: JobView },
  Failed: { reason: Schema.String },
  Typed: { field: Field, value: Schema.String },
  ToggledOne: {},
  AddedStep: { kind: StepKind },
  RemovedStep: { key: Schema.String },
  MovedStep: { key: Schema.String, by: Schema.Literals([-1, 1]) },
  JoinedAbove: { key: Schema.String },
  LeftGroup: { key: Schema.String },
  TypedStepName: { key: Schema.String, value: Schema.String },
  PickedKind: { key: Schema.String, kind: StepKind },
  TypedStepField: { key: Schema.String, field: Schema.String, value: Schema.String },
  TypedGroup: { from: Schema.String, to: Schema.String },
  Submitted: {},
  Saved: { name: Schema.String },
})
type JobEditorMessage = typeof JobEditorMessage.Type

const Load = Command.make("jobEditor/Load", { args: { name: Schema.String } }, ({ name }) =>
  Effect.promise(async () => {
    const got = await getJob(name)
    return got.ok
      ? JobEditorMessage.Loaded({ job: got.value.job })
      : JobEditorMessage.Failed({ reason: got.reason })
  }),
)

const Save = Command.make(
  "jobEditor/Save",
  { args: { name: Schema.String, body: Schema.Record(Schema.String, Schema.Unknown) } },
  ({ name, body }) =>
    Effect.promise(async () => {
      const got = name === "" ? await createJob(body) : await updateJob(name, body)
      return got.ok
        ? JobEditorMessage.Saved({ name: got.value.job.name })
        : JobEditorMessage.Failed({ reason: got.reason })
    }),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

const Model = Schema.Struct({
  loaded: Schema.Boolean,
  name: Schema.String,
  description: Schema.String,
  oneAtATime: Schema.Boolean,
  timeout: Schema.String,
  drafts: Schema.Array(DraftStep),
  /** Counts the steps made here, so each has its own key. */
  made: Schema.Number,
  error: Schema.NullOr(Schema.String),
  saving: Schema.Boolean,
})

/**
 * A job's editor, a form and not a code box: its name and limits, then its
 * steps as cards in run order, each its kind's fields. A step can sit beside
 * the one above it, so they run side by side.
 */
export const JobEditor = Html.component({
  name: "JobEditor",
  /** The job's name; "" for a new one. */
  props: Schema.Struct({ name: Schema.String }),
  model: Model,
  message: JobEditorMessage,
  restore: false,
}).make({
  init: ($) => {
    const fresh = $.props.name === ""
    const start = $.set({
      loaded: fresh,
      name: "",
      description: "",
      oneAtATime: false,
      timeout: "",
      drafts: fresh ? addStep([], "shell", "n0") : [],
      made: 1,
      error: null,
      saving: false,
    })
    return fresh ? start : start.run(Load.make({ name: $.props.name }))
  },
  update: {
    Loaded: ($, { job }) => {
      const spec = specFrom(job.spec)
      const drafts = draftsOf(spec)
      return $.evolve({
        loaded: true,
        name: job.name,
        description: job.description,
        oneAtATime: spec.one_at_a_time === true,
        timeout: spec.timeout_seconds === undefined ? "" : String(spec.timeout_seconds),
        drafts,
        made: drafts.length,
      })
    },
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    Typed: ($, { field, value }) => $.evolve({ [field]: value }),
    ToggledOne: ($) => $.evolve({ oneAtATime: (on) => !on }),
    AddedStep: ($, { kind }) =>
      $.evolve({
        drafts: (drafts) => addStep(drafts, kind, `n${$.model.made}`),
        made: (made) => made + 1,
      }),
    RemovedStep: ($, { key }) => $.evolve({ drafts: (drafts) => removeStep(drafts, key) }),
    MovedStep: ($, { key, by }) => $.evolve({ drafts: (drafts) => moveStep(drafts, key, by) }),
    JoinedAbove: ($, { key }) => $.evolve({ drafts: (drafts) => joinAbove(drafts, key) }),
    LeftGroup: ($, { key }) => $.evolve({ drafts: (drafts) => leaveGroup(drafts, key) }),
    TypedStepName: ($, { key, value }) =>
      $.evolve({
        drafts: (drafts) => drafts.map((one) => (one.key === key ? { ...one, name: value } : one)),
      }),
    PickedKind: ($, { key, kind }) =>
      $.evolve({
        drafts: (drafts) =>
          drafts.map((one) => (one.key === key ? { ...one, kind, fields: {} } : one)),
      }),
    TypedStepField: ($, { key, field, value }) =>
      $.evolve({
        drafts: (drafts) =>
          drafts.map((one) =>
            one.key === key ? { ...one, fields: { ...one.fields, [field]: value } } : one,
          ),
      }),
    TypedGroup: ($, { from, to }) =>
      $.evolve({ drafts: (drafts) => renameGroup(drafts, from, to) }),
    Submitted: ($) => {
      const made = specOf($.model.drafts, {
        oneAtATime: $.model.oneAtATime,
        timeout: $.model.timeout,
      })
      if ("error" in made) return $.evolve({ error: made.error })
      if ($.model.name.trim() === "") return $.evolve({ error: "A job needs a name." })
      return $.evolve({ saving: true, error: null }).run(
        Save.make({
          name: $.props.name,
          body: { name: $.model.name.trim(), description: $.model.description, spec: made.spec },
        }),
      )
    },
    Saved: ($, { name }) => $.evolve({ saving: false }).run(go(jobRoute(name))),
  },
  view: (h, model) => {
    const editing = h.props.name
    const title = editing === "" ? "New job" : `Edit ${editing}`
    const back =
      editing === ""
        ? { href: href(jobsRoute()), label: "Jobs" }
        : { href: href(jobRoute(editing)), label: editing }
    const controls = [
      ButtonLink(h, back.href, { kind: "quiet", label: "Cancel", hook: "editor-cancel" }),
      Button(h, {
        kind: "primary",
        label: model.saving ? "Saving…" : editing === "" ? "Create job" : "Save",
        pending: model.saving,
        hook: "editor-save",
      })
        .disabled(!model.loaded)
        .on("click", JobEditorMessage.Submitted()),
    ]
    if (!model.loaded)
      return h.div
        .class(pageClass)
        .children(
          Bar(h, { title, back, controls }),
          h.div
            .class(bodyClass)
            .children(Problem(h, model.error), Skeleton(h, { label: "Loading the job…", rows: 4 })),
        )

    const drafts = model.drafts
    const card = (draft: DraftStep, index: number) => {
      const id = (field: string) => h.id(`${draft.key}-${field}`)
      const grouped = draft.group !== ""
      const above = drafts[index - 1]
      const firstOfGroup = grouped && above?.group !== draft.group
      const control = (spec: (typeof fieldsOf)[StepKind][number]) => {
        const value = draft.fields[spec.field] ?? ""
        const typed = ({ value }: { value: string }) =>
          JobEditorMessage.TypedStepField({ key: draft.key, field: spec.field, value })
        switch (spec.type) {
          case "area":
          case "code":
            return h.textarea
              .id(id(spec.field))
              .class(
                areaClass(
                  spec.type === "code" || spec.field === "body" || spec.field === "items"
                    ? "font-mono"
                    : "",
                ),
              )
              .attr("rows", spec.type === "code" ? "3" : "2")
              .attr("placeholder", spec.placeholder)
              .attr("spellcheck", spec.type === "code" ? "false" : undefined)
              .value(value)
              .on("input", typed)
          case "flag":
            return Switch(h, {
              on: value === "true",
              label: spec.label,
              message: JobEditorMessage.TypedStepField({
                key: draft.key,
                field: spec.field,
                value: value === "true" ? "" : "true",
              }),
            })
          case "select":
            return h.select
              .id(id(spec.field))
              .class(fieldClass("max-w-trunc"))
              .value(value)
              .on("change", typed)
              .children(
                (spec.options ?? []).map((option) =>
                  h.option
                    .key(option)
                    .attr("value", option)
                    .children(option === "" ? "Default" : option),
                ),
              )
          default:
            return h.input
              .id(id(spec.field))
              .class(fieldClass(spec.type === "number" ? "max-w-trunc font-mono" : "max-w-field"))
              .attr("inputmode", spec.type === "number" ? "numeric" : undefined)
              .attr("autocomplete", "off")
              .attr("spellcheck", "false")
              .attr("placeholder", spec.placeholder)
              .value(value)
              .on("input", typed)
        }
      }
      return h.div
        .key(draft.key)
        .class("flex flex-col gap-2")
        .children(
          firstOfGroup &&
            h.div.class("editor-group flex items-center gap-2 pt-2").children(
              h.span
                .class("font-label text-11 font-bold uppercase tracking-label text-accent")
                .children("Side by side"),
              h.input
                .class(fieldClass("max-w-trunc font-mono"))
                .attr("aria-label", "The group's name")
                .value(draft.group)
                .on("input", ({ value }) =>
                  JobEditorMessage.TypedGroup({ from: draft.group, to: value }),
                ),
            ),
          h.div
            .class(
              "editor-step flex flex-col gap-3 rounded-surface border border-line bg-fill p-3",
              grouped && "ml-4 border-l-2 border-l-accent",
            )
            .attr("data-step", draft.name)
            .children(
              h.div.class("flex min-w-0 flex-wrap items-center gap-2").children(
                h.span.class("font-mono text-11 tabular text-muted").children(String(index + 1)),
                h.input
                  .class(fieldClass("max-w-trunc font-mono"))
                  .attr("aria-label", "Step name")
                  .value(draft.name)
                  .on("input", ({ value }) =>
                    JobEditorMessage.TypedStepName({ key: draft.key, value }),
                  ),
                h.select
                  .class(fieldClass("max-w-trunc"))
                  .attr("aria-label", "Kind")
                  .value(draft.kind)
                  .on("change", ({ value }) =>
                    JobEditorMessage.PickedKind({ key: draft.key, kind: value as StepKind }),
                  )
                  .children(
                    stepKinds.map((kind) =>
                      h.option.key(kind).attr("value", kind).children(kindLabels[kind]),
                    ),
                  ),
                h.span.class("flex-1"),
                Button(h, { kind: "icon", icon: "up", ariaLabel: "Move up" })
                  .disabled(index === 0)
                  .on("click", JobEditorMessage.MovedStep({ key: draft.key, by: -1 })),
                Button(h, { kind: "icon", icon: "down", ariaLabel: "Move down" })
                  .disabled(index === drafts.length - 1)
                  .on("click", JobEditorMessage.MovedStep({ key: draft.key, by: 1 })),
                grouped
                  ? Button(h, { kind: "link", label: "Run after the group" }).on(
                      "click",
                      JobEditorMessage.LeftGroup({ key: draft.key }),
                    )
                  : index > 0 &&
                      Button(h, {
                        kind: "link",
                        label: "Beside the one above",
                        hook: "editor-join",
                      }).on("click", JobEditorMessage.JoinedAbove({ key: draft.key })),
                Button(h, { kind: "icon", icon: "close", ariaLabel: `Remove ${draft.name}` })
                  .disabled(drafts.length === 1)
                  .on("click", JobEditorMessage.RemovedStep({ key: draft.key })),
              ),
              Form(
                h,
                ...fieldsOf[draft.kind].map((spec) =>
                  FormRow(
                    h,
                    { label: spec.label, for: id(spec.field), key: spec.field },
                    control(spec),
                    spec.hint !== undefined && Hint(h, spec.hint),
                  ),
                ),
              ),
            ),
        )
    }

    return h.div.class(pageClass, "job-editor").children(
      Bar(h, { title, back, controls }),
      h.div.class(bodyClass).children(
        Problem(h, model.error),
        Panel(
          h,
          { title: "Job", hook: "editor-job" },
          Form(
            h,
            FormRow(
              h,
              { label: "Name", for: h.id("name"), key: "name" },
              h.input
                .id(h.id("name"))
                .class(fieldClass("max-w-field"))
                .attr("autocomplete", "off")
                .attr("placeholder", "nightly-backup")
                .value(model.name)
                .on("input", ({ value }) => JobEditorMessage.Typed({ field: "name", value })),
            ),
            FormRow(
              h,
              { label: "Description", for: h.id("description"), key: "description" },
              h.input
                .id(h.id("description"))
                .class(fieldClass("max-w-field"))
                .attr("placeholder", "Backs up the database to R2.")
                .value(model.description)
                .on("input", ({ value }) =>
                  JobEditorMessage.Typed({ field: "description", value }),
                ),
            ),
            FormRow(
              h,
              { label: "One at a time", key: "one" },
              Switch(h, {
                on: model.oneAtATime,
                label: "A new run is refused while one is going",
                message: JobEditorMessage.ToggledOne(),
              }),
            ),
            FormRow(
              h,
              { label: "Timeout (s)", for: h.id("timeout"), key: "timeout" },
              h.input
                .id(h.id("timeout"))
                .class(fieldClass("max-w-trunc font-mono"))
                .attr("inputmode", "numeric")
                .attr("placeholder", "none")
                .value(model.timeout)
                .on("input", ({ value }) => JobEditorMessage.Typed({ field: "timeout", value })),
            ),
          ),
        ),
        Panel(
          h,
          { title: "Steps", hook: "editor-steps", description: "Run in order, top to bottom." },
          Intro(
            h,
            "A step can read what came before: {{input.field}}, {{steps.NAME.stdout}}, {{steps.NAME.json.field}}, {{run.id}}. A secret is never written here: name it under Secrets and the step gets it as an environment variable.",
          ),
          h.div.class("flex flex-col gap-2").children(drafts.map(card)),
          h.div.class("flex items-center gap-2 pt-2").children(
            // A fresh select each step added, so it reads "Add step" again.
            h.select
              .key(`add-${model.made}`)
              .class(fieldClass("editor-add max-w-trunc"))
              .attr("aria-label", "Add a step")
              .value("")
              .on("change", ({ value }) =>
                value === "" ? undefined : JobEditorMessage.AddedStep({ kind: value as StepKind }),
              )
              .children(
                h.option.key("").attr("value", "").children("+ Add step…"),
                ...stepKinds.map((kind) =>
                  h.option.key(kind).attr("value", kind).children(kindLabels[kind]),
                ),
              ),
          ),
        ),
      ),
    )
  },
})
