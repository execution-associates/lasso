import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Project } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { addProjectRoot, loadProjectRoots, removeProjectRoot } from "../client.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { AddForm, Empty, ErrorLine } from "./parts.ts"

export const ProjectsSectionMessage = UiSchema.TaggedEnum({
  SucceededLoadRoots: { roots: Schema.Array(Schema.String) },
  FailedRoots: { reason: Schema.String },
  UpdatedPath: { value: Schema.String },
  SubmittedRoot: {},
  SucceededChangeRoots: { roots: Schema.Array(Schema.String), text: Schema.String },
  ClickedRemoveRoot: { path: Schema.String },
})
export type ProjectsSectionMessage = typeof ProjectsSectionMessage.Type
const M = ProjectsSectionMessage

export const LoadRoots = Command.make("settings/LoadRoots", {}, () =>
  Effect.promise(async () => {
    const answer = await loadProjectRoots()
    return answer.ok
      ? M.SucceededLoadRoots({ roots: answer.value })
      : M.FailedRoots({ reason: answer.reason })
  }),
)

export const AddRoot = Command.make(
  "settings/AddRoot",
  { args: { path: Schema.String } },
  ({ path }) =>
    Effect.promise(async () => {
      const answer = await addProjectRoot(path)
      return answer.ok
        ? M.SucceededChangeRoots({ roots: answer.value, text: `Looking in ${path}` })
        : M.FailedRoots({ reason: answer.reason })
    }),
)

export const RemoveRoot = Command.make(
  "settings/RemoveRoot",
  { args: { path: Schema.String } },
  ({ path }) =>
    Effect.promise(async () => {
      const answer = await removeProjectRoot(path)
      return answer.ok
        ? M.SucceededChangeRoots({ roots: answer.value, text: `No longer looking in ${path}` })
        : M.FailedRoots({ reason: answer.reason })
    }),
)

const ProjectsSectionProps = Schema.Struct({
  /** The repositories found under the folders, as the shell last read them. */
  projects: Schema.Array(Project),
})

const ProjectsSectionModel = Schema.Struct({
  /** Null until the server has answered. */
  roots: Schema.NullOr(Schema.Array(Schema.String)),
  path: Schema.String,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})

const under = (root: string, path: string) => path === root || path.startsWith(`${root}/`)

/**
 * Settings › Projects: the folders lasso looks in for git repositories, one
 * or two levels down, which the new-agent dialog then offers. That list is
 * the whole of the setting, as in today's lasso.
 */
export const ProjectsSection = Html.component({
  name: "ProjectsSection",
  props: ProjectsSectionProps,
  model: ProjectsSectionModel,
  message: ProjectsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ roots: null, path: "", busy: false, error: null }).run(LoadRoots.make()),
  update: {
    SucceededLoadRoots: ($, { roots }) => $.evolve({ roots, error: null }),
    FailedRoots: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    UpdatedPath: ($, { value }) => $.evolve({ path: value, error: null }),
    SubmittedRoot: ($) => {
      const path = $.model.path.trim()
      return $.model.busy || !path.startsWith("/")
        ? $.model
        : $.evolve({ busy: true, error: null }).run(AddRoot.make({ path }))
    },
    ClickedRemoveRoot: ($, { path }) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(RemoveRoot.make({ path })),
    SucceededChangeRoots: ($, { roots, text }) =>
      $.evolve({ roots, busy: false, path: "" }).emit(
        SettingsSectionEvents.Changed({ what: "projects" }),
        SettingsSectionEvents.Noticed({ text }),
      ),
  },
  view: (h, model) => {
    const roots = model.roots
    const draft = model.path.trim()
    return PanelStack(
      h,
      Panel(
        h,
        {
          title: "Projects",
          description: "Where lasso looks for git repositories to start agents in.",
        },
        model.error !== null && ErrorLine(h, model.error),
        roots === null
          ? Empty(h, "Reading the folders…", true)
          : roots.length === 0
            ? Empty(h, "No folders yet: the new-agent dialog offers only folders typed into it.")
            : Table(h, {
                label: "Folders",
                rowHeader: true,
                columns: [
                  { label: "Folder" },
                  { label: "Repositories", num: true },
                  { label: "Actions", hidden: true },
                ],
                rows: roots.map((root) => ({
                  key: root,
                  cells: [
                    Trunc(h, root, "font-mono text-12"),
                    String(h.props.projects.filter((one) => under(root, one.path)).length),
                    Button(h, { kind: "link", label: "Remove", ariaLabel: `Remove ${root}` })
                      .disabled(model.busy)
                      .on("click", M.ClickedRemoveRoot({ path: root })),
                  ],
                })),
              }),
        AddForm(
          h,
          { label: "Add a folder", for: h.id("path"), submit: M.SubmittedRoot() },
          h.input
            .id(h.id("path"))
            .class(fieldClass("flex-1 font-mono"))
            .attr("placeholder", "/home/stephan/projects")
            .attr("autocomplete", "off")
            .attr("autocapitalize", "none")
            .attr("spellcheck", "false")
            .value(model.path)
            .on("input", ({ value }) => M.UpdatedPath({ value })),
          Button(h, { label: model.busy ? "Adding…" : "Add folder", type: "submit" }).disabled(
            model.busy || !draft.startsWith("/"),
          ),
        ),
      ),
    )
  },
})
