import { Command, Component, UiSchema, type View } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Icon } from "../icons.ts"
import { Project } from "@lasso/protocol"
import * as client from "../client.ts"
import { Switch } from "../ui.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { Modal } from "../ui/Modal.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { fuzzy } from "../shell/Palette.ts"

// The new-agent dialog, after today's components/NewDialog.tsx: Git or
// Scratch (⌘O, ⌘⇧O), the prompt first and optional, then where it works
// (a project and its base branch, in a new worktree on a branch named from
// the prompt; or a fresh scratch folder), the machine and the model profile,
// with the branch's prefix and name under Advanced. ⌘Enter creates, Esc
// closes. It starts on lasso's defaults (the kind, project, machine and
// profile picked last, and each project's base and branch prefix), which
// the App saves after each Create: one answer for every browser and agent.

export const AgentKind = Schema.Literals(["git", "scratch", "terminal"])
export type AgentKind = typeof AgentKind.Type

/** Today's placeholders, one per opening. */
export const PROMPT_PLACEHOLDERS = [
  "Let's go!",
  "What do you want?",
  "What are we doing here?",
  "What are we working on today?",
  "What's the mission?",
  "Point me at something.",
  "What's broken?",
  "Describe the dream.",
  "Make it so.",
  "The first line becomes the title…",
]

const ProjectDefaults = Schema.Record(
  Schema.String,
  Schema.Struct({
    base: Schema.optionalKey(Schema.String),
    prefix: Schema.optionalKey(Schema.String),
  }),
)

/** Reads lasso's defaults as the dialog opens, so one set over MCP shows here too. */
export const LoadAgentDefaults = Command.make("creator/LoadAgentDefaults", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadAgentDefaults()
    return read.ok ? CreatorMessage.LoadedDefaults({ defaults: read.value }) : Component.noop
  }),
)

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

/** The prompt's first line, which titles the agent: as `promptTitle` does today. */
export const promptTitle = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? ""

/** A branch or folder name from a title: its first four words, and a short suffix that keeps it unique. */
export const generateName = (title: string, suffix: string): string => {
  const slug = slugify(title.trim().split(/\s+/).slice(0, 4).join(" "))
  return slug ? `${slug}-${suffix}` : ""
}

export const Machine = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  ready: Schema.Boolean,
})

const CreatorProps = Schema.Struct({
  /** Open while the App says so; closing hands focus back to the opener. */
  open: Schema.Boolean,
  kind: AgentKind,
  /** A project the opener asked for ("New agent in lasso"); empty for the default one. */
  preset: Schema.String,
  /** The opener asked for the kind picked last: lasso's default kind wins once it is read. */
  lastKind: Schema.Boolean,
  projects: Schema.Array(Project),
  machines: Schema.Array(Machine),
  profiles: Schema.Array(Schema.String),
  defaultProfile: Schema.String,
  /** When it opened: picks the placeholder and the names' suffix. */
  opened: Schema.Number,
  /** What the server said when it refused the last Create. */
  refused: Schema.NullOr(Schema.String),
  /** A Create on its way to the server. */
  busy: Schema.Boolean,
})

const CreatorModel = Schema.Struct({
  prompt: Schema.String,
  project: Schema.String,
  filter: Schema.String,
  picking: Schema.Boolean,
  highlighted: Schema.Number,
  base: Schema.String,
  worktree: Schema.Boolean,
  machine: Schema.String,
  profile: Schema.String,
  advanced: Schema.Boolean,
  prefix: Schema.String,
  branch: Schema.String,
  /** A terminal's command (empty: the login shell) and its name (empty: the command). */
  command: Schema.String,
  name: Schema.String,
  /** Set after a Create that could not go: what is missing. */
  problem: Schema.NullOr(Schema.String),
  /** Each project's saved base and prefix, by repository path, from lasso's defaults. */
  projectDefaults: ProjectDefaults,
  /** What the person set by hand before the defaults came: those stay. */
  touched: Schema.Array(Schema.String),
})
type CreatorModel = typeof CreatorModel.Type

export const CreatorMessage = UiSchema.TaggedEnum({
  Cancelled: {},
  ClickedKind: { kind: AgentKind },
  PressedKindKey: { key: Schema.String },
  UpdatedPrompt: { value: Schema.String },
  FocusedProject: {},
  BlurredProject: {},
  UpdatedFilter: { value: Schema.String },
  PressedProjectKey: { key: Schema.String },
  PickedProject: { path: Schema.String },
  PickedBase: { value: Schema.String },
  ToggledWorktree: { on: Schema.Boolean },
  PickedMachine: { value: Schema.String },
  PickedProfile: { value: Schema.String },
  ToggledAdvanced: {},
  UpdatedPrefix: { value: Schema.String },
  UpdatedBranch: { value: Schema.String },
  UpdatedCommand: { value: Schema.String },
  UpdatedName: { value: Schema.String },
  Submitted: {},
  LoadedDefaults: { defaults: client.AgentDefaults },
})

export const CreatorEvents = UiSchema.TaggedEnum({
  /** The person asked for the other kind: the opener holds the kind, as ⌘O and ⌘⇧O set it too. */
  ChoseKind: { kind: AgentKind },
  Closed: {},
  Created: {
    kind: AgentKind,
    title: Schema.String,
    prompt: Schema.String,
    project: Schema.String,
    cwd: Schema.String,
    branch: Schema.NullOr(Schema.String),
    /** The branch a worktree starts from; empty for the repository's own. */
    base: Schema.String,
    worktree: Schema.Boolean,
    machine: Schema.String,
    profile: Schema.String,
    /** A terminal's command; empty for an agent, and for a login shell. */
    command: Schema.String,
    /** The branch prefix as submitted (Advanced), for the project's defaults. */
    prefix: Schema.String,
    /** The profile picked; empty for the default one. */
    pickedProfile: Schema.String,
  },
})

const Prompt = Html.ref("Creator.prompt", "textarea")
const CommandField = Html.ref("Creator.command", "input")
const TerminalTab = Html.ref("Creator.terminal", "button")
const Picker = Html.ref("Creator.project", "input")
const GitTab = Html.ref("Creator.git", "button")
const ScratchTab = Html.ref("Creator.scratch", "button")

const choicesOf = (projects: ReadonlyArray<Project>, filter: string) =>
  projects
    .filter((project) => project.name !== "~")
    .map((project) => ({ project, score: fuzzy(filter, `${project.name} ${project.path}`) }))
    .filter((one) => one.score !== null)
    .toSorted((a, b) => (filter.trim() === "" ? 0 : (b.score ?? 0) - (a.score ?? 0)))
    .slice(0, 8)
    .map((one) => one.project)

const nameOf = (projects: ReadonlyArray<Project>, path: string) =>
  projects.find((project) => project.path === path)?.name ?? ""

const suffixOf = (opened: number) => (opened % 1679616).toString(36).padStart(4, "0").slice(-4)

/** The branch a Git agent gets, as the preview shows it: prefix, then the name or one made from the prompt. */
const branchOf = (model: CreatorModel, opened: number): string => {
  const raw = model.branch.trim() || generateName(promptTitle(model.prompt), suffixOf(opened))
  const prefix = model.prefix.trim().replace(/\/+$/, "")
  return prefix && raw ? `${prefix}/${raw}` : raw
}

/** A project picked: its own saved base and branch prefix come with it. */
const withProject = (model: CreatorModel, path: string) => ({
  project: path,
  base: model.projectDefaults[path]?.base ?? "",
  prefix: model.projectDefaults[path]?.prefix ?? "",
})

const touch = (model: CreatorModel, ...fields: ReadonlyArray<string>) => [
  ...model.touched,
  ...fields.filter((field) => !model.touched.includes(field)),
]

/**
 * The new-agent dialog. A modal: focus stays inside, Esc closes, and the
 * browser hands focus back to whatever opened it.
 */
export const Creator = Html.component({
  name: "Creator",
  props: CreatorProps,
  model: CreatorModel,
  message: CreatorMessage,
  events: CreatorEvents,
  restore: false,
}).make({
  init: ($) => {
    const project = $.props.projects.some((one) => one.path === $.props.preset)
      ? $.props.preset
      : ""
    const machine = $.props.machines[0]?.name ?? ""
    const profile = ""
    const start = $.set({
      prompt: "",
      project,
      filter: "",
      picking: false,
      highlighted: 0,
      base: "",
      worktree: true,
      machine,
      profile,
      advanced: false,
      prefix: "",
      branch: "",
      command: "",
      name: "",
      problem: null,
      projectDefaults: {},
      touched: [],
    })
    // As today: a Git agent with no project yet starts on the picker; a terminal on its command; else the prompt.
    return start
      .run(
        $.props.kind === "terminal"
          ? HtmlCommand.focus(CommandField, () => Component.noop)
          : $.props.kind === "git" && project === ""
            ? HtmlCommand.focus(Picker, () => Component.noop)
            : HtmlCommand.focus(Prompt, () => Component.noop),
      )
      .run(LoadAgentDefaults.make())
  },
  update: {
    Cancelled: ($) => $.emit(CreatorEvents.Closed()),
    ClickedKind: ($, { kind }) =>
      $.evolve({ problem: null, touched: touch($.model, "kind") }).emit(
        CreatorEvents.ChoseKind({ kind }),
      ),
    LoadedDefaults: ($, { defaults }) => {
      const model = $.model
      const { props } = $
      const projectDefaults = defaults.projects
      const seeded = { ...model, projectDefaults }
      const known = (path: string | undefined) =>
        path !== undefined && props.projects.some((one) => one.path === path)
      // A project the opener asked for, or one already picked, wins; else the default one.
      const project =
        model.project === "" && !model.touched.includes("project") && known(defaults.project)
          ? defaults.project!
          : model.project
      const machine =
        !model.touched.includes("machine") &&
        defaults.machine !== undefined &&
        props.machines.some((one) => one.name === defaults.machine && one.ready)
          ? defaults.machine
          : model.machine
      const profile =
        !model.touched.includes("profile") &&
        defaults.profile !== undefined &&
        props.profiles.includes(defaults.profile)
          ? defaults.profile
          : model.profile
      const placed = project === "" ? {} : withProject(seeded, project)
      const typing = model.filter !== "" || model.prompt !== ""
      const next = $.set({
        ...seeded,
        ...placed,
        machine,
        profile,
        ...(project !== model.project && !typing ? { picking: false } : {}),
      })
      const follow =
        props.lastKind &&
        !model.touched.includes("kind") &&
        defaults.kind !== undefined &&
        defaults.kind !== props.kind
      const moved = follow ? next.emit(CreatorEvents.ChoseKind({ kind: defaults.kind! })) : next
      return project !== model.project && !typing && props.kind !== "terminal"
        ? moved.run(HtmlCommand.focus(Prompt, () => Component.noop))
        : moved
    },
    // Manual activation, as today's tabs: arrows move focus, Enter or Space picks.
    PressedKindKey: ($, { key }) => {
      const tabs = [GitTab, ScratchTab, TerminalTab] as const
      const at = ["git", "scratch", "terminal"].indexOf($.props.kind)
      const to = key === "ArrowRight" ? (at + 1) % 3 : key === "ArrowLeft" ? (at + 2) % 3 : at
      return to === at ? $.model : $.run(HtmlCommand.focus(tabs[to]!, () => Component.noop))
    },
    UpdatedPrompt: ($, { value }) => $.evolve({ prompt: value }),
    FocusedProject: ($) => $.evolve({ picking: true, filter: "", highlighted: 0 }),
    // A typed absolute path is a folder of its own, as today's creator takes one.
    BlurredProject: ($) => {
      const typed = $.model.filter.trim().replace(/\/+$/, "")
      return typed.startsWith("/") && typed !== ""
        ? $.set({
            ...$.model,
            ...withProject($.model, typed),
            picking: false,
            filter: "",
            problem: null,
            touched: touch($.model, "project"),
          })
        : $.evolve({ picking: false, filter: "" })
    },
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
            ? $.set({
                ...$.model,
                ...withProject($.model, choice.path),
                picking: false,
                filter: "",
                problem: null,
                touched: touch($.model, "project"),
              }).run(HtmlCommand.focus(Prompt, () => Component.noop))
            : $.model
        }
        default:
          return $.evolve({ picking: false, filter: "" })
      }
    },
    PickedProject: ($, { path }) =>
      $.set({
        ...$.model,
        ...withProject($.model, path),
        picking: false,
        filter: "",
        problem: null,
        touched: touch($.model, "project"),
      }).run(HtmlCommand.focus(Prompt, () => Component.noop)),
    PickedBase: ($, { value }) => $.evolve({ base: value }),
    ToggledWorktree: ($, { on }) => $.evolve({ worktree: on }),
    PickedMachine: ($, { value }) =>
      $.evolve({ machine: value, touched: touch($.model, "machine") }),
    PickedProfile: ($, { value }) =>
      $.evolve({ profile: value, touched: touch($.model, "profile") }),
    ToggledAdvanced: ($) => $.evolve({ advanced: (open) => !open }),
    UpdatedPrefix: ($, { value }) => $.evolve({ prefix: value }),
    UpdatedBranch: ($, { value }) => $.evolve({ branch: value.replace(/\s+/g, "-") }),
    UpdatedCommand: ($, { value }) => $.evolve({ command: value }),
    UpdatedName: ($, { value }) => $.evolve({ name: value }),
    Submitted: ($) => {
      if ($.props.busy) return $.model
      const { kind, projects, opened, defaultProfile } = $.props
      const model = $.model
      if (kind === "terminal") {
        const command = model.command.trim()
        // No folder: the server starts it in the home folder.
        const folder = model.project
        return $.emit(
          CreatorEvents.Created({
            kind,
            title: model.name.trim() || command || "shell",
            prompt: "",
            project: nameOf(projects, folder) || folder.split("/").at(-1) || "~",
            cwd: folder,
            branch: null,
            base: "",
            worktree: false,
            machine: model.machine,
            profile: "",
            command,
            prefix: "",
            pickedProfile: "",
          }),
        )
      }
      if (kind === "git" && model.project === "") {
        return $.evolve({ problem: "Pick a project for a Git agent, or start a Scratch one." }).run(
          HtmlCommand.focus(Picker, () => Component.noop),
        )
      }
      const title = promptTitle(model.prompt) || "Untitled agent"
      const name = generateName(title, suffixOf(opened)) || `agent-${suffixOf(opened)}`
      const git = kind === "git"
      const branch = git && model.worktree ? branchOf(model, opened) || name : null
      const project = git ? nameOf(projects, model.project) : "scratch"
      // The server makes the worktree (or the scratch folder) and says where it went.
      const cwd = git ? model.project : name
      return $.emit(
        CreatorEvents.Created({
          kind,
          title,
          prompt: model.prompt.trim(),
          project,
          cwd,
          branch,
          base: git ? model.base.trim() : "",
          worktree: git && model.worktree,
          machine: model.machine,
          profile: model.profile === "" ? defaultProfile : model.profile,
          command: "",
          prefix: git ? model.prefix.trim() : "",
          pickedProfile: model.profile,
        }),
      )
    },
  },
  view: (h, model) => {
    const { kind, projects, machines, profiles, defaultProfile, opened } = h.props
    const git = kind === "git"
    const terminal = kind === "terminal"
    const choices = choicesOf(projects, model.filter)
    const title = promptTitle(model.prompt)
    const preview = git
      ? model.worktree
        ? branchOf(model, opened)
        : ""
      : terminal
        ? ""
        : generateName(title || "agent", suffixOf(opened))
    const kindTab = (value: typeof kind, label: string, keys: string, ref: typeof GitTab) =>
      h.button
        .ref(ref)
        .class(
          "creator-kind inline-flex min-w-0 cursor-pointer items-center justify-center gap-2 text-12 font-medium not-first:border-l not-first:border-faint",
          kind === value ? "creator-kind-on bg-here text-strong" : "text-muted hover:text-strong",
        )
        .attr("type", "button")
        .attr("role", "tab")
        .attr("aria-selected", kind === value ? "true" : "false")
        .attr("tabindex", kind === value ? "0" : "-1")
        .on("click", CreatorMessage.ClickedKind({ kind: value }))
        .on(
          "keydown",
          ({ key }) =>
            key === "ArrowLeft" || key === "ArrowRight"
              ? CreatorMessage.PressedKindKey({ key })
              : undefined,
          {
            preventDefault: true,
          },
        )
        .children(label, h.kbd.class("max-md:hidden").children(keys))
    const row = (id: string, label: string, ...control: View.Children<any, never>) =>
      FormRow(h, { label, for: h.id(id), key: id, hook: "creator-field" }, ...control)
    const machineRow = row(
      "machine",
      "Machine",
      h.select
        .id(h.id("machine"))
        .class(fieldClass())
        .on("change", ({ value }) => CreatorMessage.PickedMachine({ value }))
        .children(
          machines.map((machine) =>
            h.option
              .key(machine.name)
              .attr("value", machine.name)
              .disabled(!machine.ready)
              .selected(model.machine === machine.name)
              .children(machine.label),
          ),
        ),
    )
    // The project picker; for a terminal it is the folder, and a typed /path is taken as one.
    const picker = (label: string) =>
      row(
        "project",
        label,
        h.div.class("creator-project relative w-full").children(
          h.input
            .id(h.id("project"))
            .ref(Picker)
            .class(
              fieldClass(
                model.problem !== null && model.project === ""
                  ? "border-bad hover:border-bad"
                  : undefined,
              ),
            )
            .attr("role", "combobox")
            .attr("aria-expanded", model.picking ? "true" : "false")
            .attr("aria-controls", h.id("projects"))
            .attr(
              "aria-invalid",
              model.problem !== null && model.project === "" ? "true" : undefined,
            )
            .attr("autocomplete", "off")
            .attr("spellcheck", "false")
            .attr("placeholder", terminal ? "~ (home), a project, or a /path" : "Select a project…")
            .value(model.picking ? model.filter : nameOf(projects, model.project) || model.project)
            .on("focus", CreatorMessage.FocusedProject())
            .on("blur", CreatorMessage.BlurredProject())
            .on("input", ({ value }) => CreatorMessage.UpdatedFilter({ value }))
            .on(
              "keydown",
              ({ key }) =>
                model.picking &&
                (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === "Escape")
                  ? CreatorMessage.PressedProjectKey({ key })
                  : undefined,
              { preventDefault: true },
            ),
          model.picking &&
            h.ul
              .class(
                "composer-list absolute top-full left-0 z-20 mt-1 w-full border border-faint bg-surface-deep py-1 shadow-float",
              )
              .id(h.id("projects"))
              .attr("role", "listbox")
              .children(
                choices.length === 0
                  ? h.li
                      .class("composer-none px-3 py-2 text-13 text-muted")
                      .children(
                        terminal ? "No project matches; a /path works too." : "No project matches.",
                      )
                  : choices.map((project, index) =>
                      h.li
                        .key(project.path)
                        .class(
                          "composer-option flex cursor-pointer items-baseline justify-between gap-3 px-3 py-2 text-13",
                          index === model.highlighted
                            ? "composer-option-on bg-accent-tint"
                            : "hover:bg-accent-tint",
                        )
                        .attr("role", "option")
                        .attr("aria-selected", index === model.highlighted ? "true" : "false")
                        .on("mousedown", CreatorMessage.PickedProject({ path: project.path }), {
                          preventDefault: true,
                        })
                        .children(
                          h.span
                            .class(
                              "composer-option-name flex-none",
                              index === model.highlighted ? "text-accent" : "text-strong",
                            )
                            .children(project.name),
                          // Cut from the left, where paths agree; the mark keeps the slashes in place.
                          h.span
                            .class("composer-option-path truncate-1 font-mono text-11 text-muted")
                            .attr("dir", "rtl")
                            .children(`\u200e${project.path}`),
                        ),
                    ),
              ),
        ),
        model.problem !== null &&
          h.p
            .class("creator-problem basis-full text-12 text-bad")
            .attr("role", "alert")
            .children(model.problem),
      )
    const rows = terminal
      ? [
          row(
            "command",
            "Command",
            h.input
              .id(h.id("command"))
              .ref(CommandField)
              .class(fieldClass("mono font-mono"))
              .attr("spellcheck", "false")
              .attr("autocomplete", "off")
              .attr("placeholder", "bun test --watch, htop, ssh laptop; empty for the login shell")
              .value(model.command)
              .on("input", ({ value }) => CreatorMessage.UpdatedCommand({ value })),
          ),
          picker("Folder"),
          machineRow,
          row(
            "name",
            "Name (optional)",
            h.input
              .id(h.id("name"))
              .class(fieldClass())
              .attr("placeholder", model.command.trim() || "shell")
              .value(model.name)
              .on("input", ({ value }) => CreatorMessage.UpdatedName({ value })),
          ),
        ]
      : [
          row(
            "prompt",
            "Prompt (optional)",
            h.textarea
              .id(h.id("prompt"))
              .ref(Prompt)
              .class(areaClass("creator-prompt resize-y"))
              .attr("rows", "4")
              .attr("placeholder", PROMPT_PLACEHOLDERS[opened % PROMPT_PLACEHOLDERS.length] ?? "")
              .value(model.prompt)
              .on("input", ({ value }) => CreatorMessage.UpdatedPrompt({ value })),
          ),
          git && picker("Project"),
          git &&
            row(
              "base",
              "Base branch",
              // What the worktree starts from: empty is the repository's HEAD; a remote branch is fetched first.
              h.input
                .id(h.id("base"))
                .class(fieldClass("mono font-mono"))
                .attr("placeholder", "HEAD (the repository's own)")
                .attr("spellcheck", "false")
                .attr("autocomplete", "off")
                .disabled(model.project === "")
                .value(model.base)
                .on("input", ({ value }) => CreatorMessage.PickedBase({ value })),
            ),
          git &&
            FormRow(
              h,
              { label: "Worktree", key: "worktree" },
              Switch(h, {
                on: model.worktree,
                label: "In a new worktree, on a new branch",
                message: CreatorMessage.ToggledWorktree({ on: !model.worktree }),
              }),
            ),
          // Outside a Git agent the problem has no picker to sit under.
          !git &&
            model.problem !== null &&
            h.p
              .class("creator-problem text-12 text-bad")
              .attr("role", "alert")
              .children(model.problem),
          machineRow,
          row(
            "profile",
            "Model profile",
            h.select
              .id(h.id("profile"))
              .class(fieldClass())
              .on("change", ({ value }) => CreatorMessage.PickedProfile({ value }))
              .children(
                profiles.map((name) =>
                  h.option
                    .key(name)
                    .attr("value", name)
                    .selected((model.profile === "" ? defaultProfile : model.profile) === name)
                    .children(
                      name === defaultProfile && name !== "default" ? `${name} (default)` : name,
                    ),
                ),
              ),
          ),
          git &&
            model.worktree &&
            model.advanced &&
            row(
              "prefix",
              "Branch prefix",
              h.input
                .id(h.id("prefix"))
                .class(fieldClass("mono font-mono"))
                .attr("placeholder", "feat/")
                .attr("spellcheck", "false")
                .value(model.prefix)
                .on("input", ({ value }) => CreatorMessage.UpdatedPrefix({ value })),
            ),
          git &&
            model.worktree &&
            model.advanced &&
            row(
              "branch",
              "Branch name",
              h.input
                .id(h.id("branch"))
                .class(fieldClass("mono font-mono"))
                .attr("placeholder", generateName(title, suffixOf(opened)) || "auto-generated")
                .attr("spellcheck", "false")
                .value(model.branch)
                .on("input", ({ value }) => CreatorMessage.UpdatedBranch({ value })),
            ),
          preview !== "" &&
            FormRow(
              h,
              { label: git ? "Branch" : "Folder", key: "preview", hook: "creator-preview" },
              h.span
                .class("mono min-w-0 font-mono text-12 text-strong wrap-anywhere")
                .children(git ? preview : `~/scratch/${preview}`),
            ),
        ]
    return Modal(h, {
      key: "creator",
      open: h.props.open,
      onClose: CreatorMessage.Cancelled(),
      place: "sheet",
      popupClass: cx(
        "creator @container/panel flex w-full max-w-dialog flex-col p-0 md:overflow-visible",
        // A full-screen sheet on a phone.
        "max-md:h-dvh max-md:max-h-dvh max-md:w-screen max-md:max-w-none max-md:border-0",
      ),
      content: (dialog) =>
        h.form
          .class("creator-form flex min-h-0 flex-1 flex-col")
          .on("submit", CreatorMessage.Submitted(), { preventDefault: true })
          .on(
            "keydown",
            ({ key, meta, ctrl }) =>
              key === "Enter" && (meta || ctrl) ? CreatorMessage.Submitted() : undefined,
            {
              preventDefault: true,
            },
          )
          .children(
            h.header
              .class(
                "creator-head flex h-bar flex-none items-center justify-between gap-3 border-b border-line pr-3 pl-4",
              )
              .children(
                dialog
                  .title(h.h2.class("creator-title text-16 font-medium text-strong"))
                  .children(terminal ? "New terminal" : "New agent"),
                dialog.close(h.button.class(buttonClass("quiet"))).children("Close"),
              ),
            h.div
              .class(
                "creator-body flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 md:overflow-visible",
              )
              .children(
                h.div
                  .class("creator-kinds grid h-control flex-none grid-cols-3 border border-faint")
                  .attr("role", "tablist")
                  .attr("aria-label", "What to start")
                  .children(
                    kindTab("git", "Git", "⌘O", GitTab),
                    kindTab("scratch", "Scratch", "⌘⇧O", ScratchTab),
                    kindTab("terminal", "Terminal", "⌘I", TerminalTab),
                  ),
                Form(h, ...rows),
              ),
            h.footer
              .class(
                "creator-foot flex flex-none items-center gap-3 border-t border-line px-4 py-3",
              )
              .children(
                git &&
                  model.worktree &&
                  Button(h, {
                    kind: "quiet",
                    label: [
                      h.span
                        .class("inline-flex transition-transform", model.advanced && "rotate-90")
                        .attr("aria-hidden", "true")
                        .children(Icon(h, "chevron")),
                      "Advanced",
                    ],
                  })
                    .attr("aria-expanded", model.advanced ? "true" : "false")
                    .on("click", CreatorMessage.ToggledAdvanced()),
                h.div.class("ml-auto flex items-center gap-3").children(
                  h.span
                    .class("creator-hint text-12 text-muted max-md:hidden")
                    .children(h.kbd.children("⌘ Enter"), terminal ? " opens it" : " creates"),
                  Button(h, {
                    kind: "primary",
                    label: terminal ? "Open terminal" : "Create agent",
                    type: "submit",
                  }),
                ),
              ),
          ),
    })
  },
})
