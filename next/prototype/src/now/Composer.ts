import { Component, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Schema } from "effect"
import { Project } from "../protocol.ts"
import { fuzzy } from "../shell/Palette.ts"

export const ComposerMessage = UiSchema.TaggedEnum({
  FocusedProject: {},
  BlurredProject: {},
  UpdatedFilter: { value: Schema.String },
  PressedProjectKey: { key: Schema.String },
  PickedProject: { path: Schema.String },
  UpdatedPrompt: { value: Schema.String },
  FocusedPrompt: {},
  ToggledWorktree: { on: Schema.Boolean },
  PickedProfile: { value: Schema.String },
  Submitted: {},
})

export const ComposerEvents = UiSchema.TaggedEnum({
  /** The person started an agent with these settings. */
  Started: {
    cwd: Schema.String,
    project: Schema.String,
    prompt: Schema.String,
    worktree: Schema.Boolean,
    profile: Schema.String,
  },
})

const ComposerProps = Schema.Struct({
  projects: Schema.Array(Project),
  profiles: Schema.Array(Schema.String),
  defaultProfile: Schema.String,
  /** The project to open on, and whether to put the cursor in the prompt: "+ New agent" asked for it. */
  preset: Schema.String,
  focus: Schema.Boolean,
})

const ComposerModel = Schema.Struct({
  folder: Schema.String,
  filter: Schema.String,
  picking: Schema.Boolean,
  highlighted: Schema.Number,
  prompt: Schema.String,
  worktree: Schema.Boolean,
  /** Empty: the default profile. */
  profile: Schema.String,
  /** On a phone the launcher is one field until it is used. */
  open: Schema.Boolean,
})
type ComposerModel = typeof ComposerModel.Type

const Prompt = Html.ref("Composer.prompt", "textarea")

const choicesOf = (projects: ReadonlyArray<Project>, filter: string) =>
  projects
    .map((project) => ({ project, score: fuzzy(filter, `${project.name} ${project.path}`) }))
    .filter((one) => one.score !== null)
    .toSorted((a, b) => (filter.trim() === "" ? 0 : (b.score ?? 0) - (a.score ?? 0)))
    .slice(0, 8)
    .map((one) => one.project)

const nameOf = (projects: ReadonlyArray<Project>, folder: string) =>
  projects.find((project) => project.path === folder)?.name ?? folder

const submit = (
  $: { readonly model: ComposerModel; readonly props: typeof ComposerProps.Type },
) => {
  const prompt = $.model.prompt.trim()
  if (prompt === "" || $.model.folder === "") return undefined
  return ComposerEvents.Started({
    cwd: $.model.folder,
    project: nameOf($.props.projects, $.model.folder),
    prompt,
    worktree: $.model.worktree,
    profile: $.model.profile === "" ? $.props.defaultProfile : $.model.profile,
  })
}

/**
 * Now's launcher: a project (searchable), what the agent should do, whether
 * it gets a worktree of its own, and its model profile. ⌘Enter starts it.
 */
export const Composer = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: ComposerModel,
  message: ComposerMessage,
  events: ComposerEvents,
  restore: false,
}).make({
  init: ($) => {
    const start = $.set({
      folder: $.props.preset !== "" ? $.props.preset : ($.props.projects[0]?.path ?? ""),
      filter: "",
      picking: false,
      highlighted: 0,
      prompt: "",
      worktree: true,
      profile: "",
      open: $.props.focus,
    })
    return $.props.focus ? start.run(HtmlCommand.focus(Prompt, () => Component.noop)) : start
  },
  update: {
    FocusedProject: ($) => $.evolve({ picking: true, filter: "", highlighted: 0 }),
    BlurredProject: ($) => $.evolve({ picking: false, filter: "" }),
    UpdatedFilter: ($, { value }) => $.evolve({ picking: true, filter: value, highlighted: 0 }),
    PressedProjectKey: ($, { key }) => {
      const choices = choicesOf($.props.projects, $.model.filter)
      const count = choices.length
      switch (key) {
        case "ArrowDown":
          return $.evolve({ highlighted: (i) => (count === 0 ? 0 : (i + 1) % count) })
        case "ArrowUp":
          return $.evolve({ highlighted: (i) => (count === 0 ? 0 : (i - 1 + count) % count) })
        case "Enter": {
          const choice = choices[$.model.highlighted]
          return choice
            ? $.evolve({ picking: false, filter: "", folder: choice.path }).run(
                HtmlCommand.focus(Prompt, () => Component.noop),
              )
            : $.model
        }
        default:
          return $.evolve({ picking: false, filter: "" })
      }
    },
    PickedProject: ($, { path }) =>
      $.evolve({ picking: false, filter: "", folder: path }).run(
        HtmlCommand.focus(Prompt, () => Component.noop),
      ),
    UpdatedPrompt: ($, { value }) => $.evolve({ prompt: value, open: true }),
    FocusedPrompt: ($) => ($.model.open ? $.model : $.evolve({ open: true })),
    ToggledWorktree: ($, { on }) => $.evolve({ worktree: on }),
    PickedProfile: ($, { value }) => $.evolve({ profile: value }),
    Submitted: ($) => {
      const started = submit($)
      return started ? $.evolve({ prompt: "" }).emit(started) : $.model
    },
  },
  view: (h, model) => {
    const { projects, profiles, defaultProfile } = h.props
    const choices = choicesOf(projects, model.filter)
    const ready = model.prompt.trim() !== "" && model.folder !== ""
    return h.form
      .class("composer", model.open && "composer-open")
      .attr("aria-label", "Start an agent")
      .on("submit", ComposerMessage.Submitted(), { preventDefault: true })
      .children(
        h.div.class("composer-head").children(
          h.span.class("label").children("Start an agent"),
          h.span.class("composer-hint").children(h.kbd.children("⌘ Enter")),
        ),
        h.div.class("composer-row").children(
          h.div.class("composer-project").children(
            h.label.class("field-label").attr("for", h.id("project")).children("Project"),
            h.input
              .id(h.id("project"))
              .class("field composer-project-field")
              .attr("role", "combobox")
              .attr("aria-expanded", model.picking ? "true" : "false")
              .attr("aria-controls", h.id("projects"))
              .attr("autocomplete", "off")
              .attr("spellcheck", "false")
              .attr("placeholder", "Search projects")
              .value(model.picking ? model.filter : nameOf(projects, model.folder))
              .on("focus", ComposerMessage.FocusedProject())
              .on("blur", ComposerMessage.BlurredProject())
              .on("input", ({ value }) => ComposerMessage.UpdatedFilter({ value }))
              .on(
                "keydown",
                ({ key }) =>
                  model.picking &&
                  (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === "Escape")
                    ? ComposerMessage.PressedProjectKey({ key })
                    : undefined,
                { preventDefault: true },
              ),
            model.picking &&
              h.ul
                .class("composer-list")
                .id(h.id("projects"))
                .attr("role", "listbox")
                .children(
                  choices.length === 0
                    ? h.li.class("composer-none").children("No project matches.")
                    : choices.map((project, index) =>
                        h.li
                          .class(
                            "composer-option",
                            index === model.highlighted && "composer-option-on",
                          )
                          .attr("role", "option")
                          .attr("aria-selected", index === model.highlighted ? "true" : "false")
                          .on("mousedown", ComposerMessage.PickedProject({ path: project.path }), {
                            preventDefault: true,
                          })
                          .children(
                            h.span.class("composer-option-name").children(project.name),
                            h.span.class("composer-option-path").children(project.path),
                          ),
                      ),
                ),
          ),
          h.div.class("composer-profile").children(
            h.label.class("field-label").attr("for", h.id("profile")).children("Model profile"),
            h.select
              .id(h.id("profile"))
              .class("field")
              .on("change", ({ value }) => ComposerMessage.PickedProfile({ value }))
              .children(
                profiles.map((name) =>
                  h.option
                    .attr("value", name)
                    .selected((model.profile === "" ? defaultProfile : model.profile) === name)
                    .children(name),
                ),
              ),
          ),
        ),
        h.label.class("field-label composer-prompt-label").attr("for", h.id("prompt")).children("What should it do?"),
        h.textarea
          .id(h.id("prompt"))
          .ref(Prompt)
          .class("field composer-prompt")
          .attr("rows", "3")
          .attr("placeholder", model.open ? "Fix the flaky macOS runner in TestDesktopContract…" : "What should a new agent do?")
          .value(model.prompt)
          .on("focus", ComposerMessage.FocusedPrompt())
          .on("input", ({ value }) => ComposerMessage.UpdatedPrompt({ value }))
          .on(
            "keydown",
            ({ key, meta, ctrl }) =>
              key === "Enter" && (meta || ctrl) ? ComposerMessage.Submitted() : undefined,
            { preventDefault: true },
          ),
        h.div.class("composer-foot").children(
          h.label.class("check").children(
            h.input
              .attr("type", "checkbox")
              .class("check-box")
              .checked(model.worktree)
              .on("change", ({ checked }) => ComposerMessage.ToggledWorktree({ on: checked })),
            h.span.children("In a new worktree"),
          ),
          h.span
            .class("composer-where")
            .children(
              model.worktree
                ? `On a new branch of ${nameOf(projects, model.folder)}`
                : `In ${model.folder}`,
            ),
          h.button
            .class("button button-primary")
            .attr("type", "submit")
            .disabled(!ready)
            .children("Start"),
        ),
      )
  },
})
