import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Project } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { addProject, removeProject } from "../client.ts"
import { SettingsSectionEvents } from "./events.ts"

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
    return h.div.class("settings-body").children(
      h.section.class("setup-section").children(
        h.div
          .class("section-head")
          .children(
            h.h2.class("section-label").children("Projects"),
            h.span.class("muted small").children("The folders Now's launcher offers."),
          ),
        model.error !== null &&
          h.p.class("hint text-error").attr("role", "alert").children(model.error),
        model.absent &&
          h.p
            .class("section-intro")
            .attr("role", "status")
            .children(
              "Not available yet: this lasso keeps no list of its own. The launcher offers the repositories under LASSO_PROJECT_ROOTS.",
            ),
        projects.length === 0
          ? h.p.class("empty").children("No projects yet.")
          : h.div.class("table-wrap").children(
              h.table
                .class("table")
                .attr("aria-label", "Projects")
                .children(
                  h.thead.children(
                    h.tr.children(
                      h.th.attr("scope", "col").children("Name"),
                      h.th.attr("scope", "col").children("Folder"),
                      h.th.attr("scope", "col").class("num").children("Agents"),
                      h.th
                        .attr("scope", "col")
                        .children(h.span.class("visually-hidden").children("Actions")),
                    ),
                  ),
                  h.tbody.children(
                    projects.map((project) =>
                      h.tr.key(project.path).children(
                        h.th.attr("scope", "row").children(project.name),
                        h.td.class("mono small").children(project.path),
                        h.td.class("num").children(String(agents[project.path] ?? 0)),
                        h.td.class("cell-action").children(
                          !model.absent &&
                            h.button
                              .class("link-button")
                              .attr("type", "button")
                              .attr("aria-label", `Remove ${project.name}`)
                              .disabled(model.removing !== null)
                              .on(
                                "click",
                                ProjectsSectionMessage.ClickedRemoveProject({ path: project.path }),
                              )
                              .children(model.removing === project.path ? "Removing…" : "Remove"),
                        ),
                      ),
                    ),
                  ),
                ),
            ),
        !model.absent &&
          h.form
            .class("inline-form")
            .attr("novalidate", "")
            .on("submit", ProjectsSectionMessage.SubmittedProject(), { preventDefault: true })
            .children(
              h.label.class("field-label").attr("for", h.id("path")).children("Add a folder"),
              h.div.class("inline-form-row").children(
                h.input
                  .id(h.id("path"))
                  .class("field mono")
                  .attr("placeholder", "/home/stephan/projects/monicron")
                  .attr("autocomplete", "off")
                  .attr("autocapitalize", "none")
                  .attr("spellcheck", "false")
                  .value(model.path)
                  .on("input", ({ value }) => ProjectsSectionMessage.UpdatedPath({ value })),
                h.button
                  .class("button")
                  .attr("type", "submit")
                  .disabled(model.adding || !draft.startsWith("/"))
                  .children(model.adding ? "Adding…" : "Add project"),
              ),
            ),
      ),
    )
  },
})
