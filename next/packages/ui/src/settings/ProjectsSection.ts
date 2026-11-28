import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Project } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { addProject, removeProject } from "../client.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { AddForm, Empty, ErrorLine } from "./parts.ts"

export const ProjectsSectionMessage = UiSchema.TaggedEnum({
  UpdatedPath: { value: Schema.String },
  SubmittedProject: {},
  SucceededAddProject: { path: Schema.String },
  FailedAddProject: { reason: Schema.String, absent: Schema.Boolean },
  ClickedRemoveProject: { path: Schema.String },
  SucceededRemoveProject: { path: Schema.String },
  FailedRemoveProject: { reason: Schema.String, absent: Schema.Boolean },
})
export type ProjectsSectionMessage = typeof ProjectsSectionMessage.Type

export const AddProject = Command.make(
  "settings/AddProject",
  { args: { path: Schema.String } },
  ({ path }) =>
    Effect.promise(async () => {
      const answer = await addProject(path)
      return answer.ok
        ? ProjectsSectionMessage.SucceededAddProject({ path })
        : ProjectsSectionMessage.FailedAddProject({ reason: answer.reason, absent: answer.absent })
    }),
)

export const RemoveProject = Command.make(
  "settings/RemoveProject",
  { args: { path: Schema.String } },
  ({ path }) =>
    Effect.promise(async () => {
      const answer = await removeProject(path)
      return answer.ok
        ? ProjectsSectionMessage.SucceededRemoveProject({ path })
        : ProjectsSectionMessage.FailedRemoveProject({
            reason: answer.reason,
            absent: answer.absent,
          })
    }),
)

const ProjectsSectionProps = Schema.Struct({
  projects: Schema.Array(Project),
  /** How many agents run in each project, by its path. */
  agents: Schema.Record(Schema.String, Schema.Number),
})

const ProjectsSectionModel = Schema.Struct({
  path: Schema.String,
  adding: Schema.Boolean,
  /** The folder whose removal is on its way. */
  removing: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  /** The server keeps no list of its own yet. */
  absent: Schema.Boolean,
})

const lastSegment = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path

/**
 * Settings › Projects: the folders Now's launcher offers, from the shell's
 * world, with how many agents work in each. Adding and removing ask the
 * server, then the shell reads the list again.
 */
export const ProjectsSection = Html.component({
  name: "ProjectsSection",
  props: ProjectsSectionProps,
  model: ProjectsSectionModel,
  message: ProjectsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ path: "", adding: false, removing: null, error: null, absent: false }),
  update: {
    UpdatedPath: ($, { value }) => $.evolve({ path: value, error: null }),
    SubmittedProject: ($) => {
      const path = $.model.path.trim()
      return $.model.adding || $.model.absent || !path.startsWith("/")
        ? $.model
        : $.evolve({ adding: true, error: null }).run(AddProject.make({ path }))
    },
    SucceededAddProject: ($, { path }) =>
      $.evolve({ adding: false, path: "" }).emit(
        SettingsSectionEvents.Changed({ what: "projects" }),
        SettingsSectionEvents.Noticed({ text: `Added ${lastSegment(path)}` }),
      ),
    FailedAddProject: ($, { reason, absent }) =>
      $.evolve({ adding: false, absent, error: absent ? null : reason }),
    ClickedRemoveProject: ($, { path }) =>
      $.model.removing !== null || $.model.absent
        ? $.model
        : $.evolve({ removing: path, error: null }).run(RemoveProject.make({ path })),
    SucceededRemoveProject: ($, { path }) =>
      $.evolve({ removing: null }).emit(
        SettingsSectionEvents.Changed({ what: "projects" }),
        SettingsSectionEvents.Noticed({ text: `Removed ${lastSegment(path)}` }),
      ),
    FailedRemoveProject: ($, { reason, absent }) =>
      $.evolve({ removing: null, absent, error: absent ? null : reason }),
  },
  view: (h, model) => {
    const { projects, agents } = h.props
    const draft = model.path.trim()
    return PanelStack(
      h,
      Panel(
        h,
        { title: "Projects", description: "The folders Now's launcher offers." },
        model.error !== null && ErrorLine(h, model.error),
        model.absent &&
          h.p
            .class("section-intro max-w-prose text-13 text-muted")
            .attr("role", "status")
            .children(
              "Not available yet: this lasso keeps no list of its own. The launcher offers the repositories under LASSO_PROJECT_ROOTS.",
            ),
        projects.length === 0
          ? Empty(h, "No projects yet.")
          : Table(h, {
              label: "Projects",
              rowHeader: true,
              columns: [
                { label: "Name" },
                { label: "Folder" },
                { label: "Agents", num: true },
                { label: "Actions", hidden: true },
              ],
              rows: projects.map((project) => ({
                key: project.path,
                cells: [
                  project.name,
                  Trunc(h, project.path, "font-mono text-12"),
                  String(agents[project.path] ?? 0),
                  !model.absent &&
                    Button(h, {
                      kind: "link",
                      label: model.removing === project.path ? "Removing…" : "Remove",
                      ariaLabel: `Remove ${project.name}`,
                    })
                      .disabled(model.removing !== null)
                      .on(
                        "click",
                        ProjectsSectionMessage.ClickedRemoveProject({ path: project.path }),
                      ),
                ],
              })),
            }),
        !model.absent &&
          AddForm(
            h,
            {
              label: "Add a folder",
              for: h.id("path"),
              submit: ProjectsSectionMessage.SubmittedProject(),
            },
            h.input
              .id(h.id("path"))
              .class(fieldClass("flex-1 font-mono"))
              .attr("placeholder", "/home/stephan/projects/monicron")
              .attr("autocomplete", "off")
              .attr("autocapitalize", "none")
              .attr("spellcheck", "false")
              .value(model.path)
              .on("input", ({ value }) => ProjectsSectionMessage.UpdatedPath({ value })),
            Button(h, { label: model.adding ? "Adding…" : "Add project", type: "submit" }).disabled(
              model.adding || !draft.startsWith("/"),
            ),
          ),
      ),
    )
  },
})
