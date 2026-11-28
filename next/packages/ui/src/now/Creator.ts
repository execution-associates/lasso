import { Command, Component, UiSchema, type View } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Project } from "@lasso/protocol"
import { fuzzy } from "../shell/Palette.ts"

// The new-agent dialog, after today's components/NewDialog.tsx: Git or
// Scratch (⌘O, ⌘⇧O), the prompt first and optional, then where it works
// (a project and its base branch, in a new worktree on a branch named from
// the prompt; or a fresh scratch folder), the machine and the model profile,
// with the branch's prefix and name under Advanced. ⌘Enter creates, Esc
// closes. What was last picked is remembered per browser.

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

// A per-browser convenience (what this browser last picked), not something the server keeps.
const storageKey = "lasso.creator"

const Remembered = Schema.Struct({
  project: Schema.optionalKey(Schema.String),
  machine: Schema.optionalKey(Schema.String),
  profile: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(AgentKind),
})
type Remembered = typeof Remembered.Type

const decodeRemembered = Schema.decodeUnknownOption(Schema.fromJsonString(Remembered))

/** What this browser last picked; nothing when storage is blocked or empty. */
export const remembered = (): Remembered => {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === null) return {}
    const decoded = decodeRemembered(raw)
    return decoded._tag === "Some" ? decoded.value : {}
  } catch {
    return {}
  }
}

/** Keeps what was picked, whether or not the agent was created, as today's creator does. */
const Remember = Command.make("creator/Remember", { args: { picked: Remembered } }, ({ picked }) =>
  Effect.sync(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ ...remembered(), ...picked }))
    } catch {
      // Private mode or blocked site data: the creator just stops remembering.
    }
    return Component.noop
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
  /** A project the opener asked for ("New agent in lasso"); empty for the remembered one. */
  preset: Schema.String,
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
})
type CreatorModel = typeof CreatorModel.Type

const CreatorMessage = UiSchema.TaggedEnum({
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
    const last = remembered()
    const known = (path: string | undefined) =>
      path !== undefined && $.props.projects.some((one) => one.path === path) ? path : ""
    const project = known($.props.preset) || known(last.project)
    const machine =
      last.machine !== undefined &&
      $.props.machines.some((one) => one.name === last.machine && one.ready)
        ? last.machine
        : ($.props.machines[0]?.name ?? "")
    const profile =
      last.profile !== undefined && $.props.profiles.includes(last.profile) ? last.profile : ""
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
    })
    // As today: a Git agent with no project yet starts on the picker; a terminal on its command; else the prompt.
    return start.run(
      $.props.kind === "terminal"
        ? HtmlCommand.focus(CommandField, () => Component.noop)
        : $.props.kind === "git" && project === ""
          ? HtmlCommand.focus(Picker, () => Component.noop)
          : HtmlCommand.focus(Prompt, () => Component.noop),
    )
  },
  update: {
    Cancelled: ($) => $.emit(CreatorEvents.Closed()),
    ClickedKind: ($, { kind }) =>
      $.evolve({ problem: null })
        .emit(CreatorEvents.ChoseKind({ kind }))
        .run(Remember.make({ picked: { kind } })),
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
        ? $.evolve({ picking: false, filter: "", project: typed, problem: null })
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
            ? $.evolve({ picking: false, filter: "", project: choice.path, problem: null })
                .run(Remember.make({ picked: { project: choice.path } }))
                .run(HtmlCommand.focus(Prompt, () => Component.noop))
            : $.model
        }
        default:
          return $.evolve({ picking: false, filter: "" })
      }
    },
    PickedProject: ($, { path }) =>
      $.evolve({ picking: false, filter: "", project: path, problem: null })
        .run(Remember.make({ picked: { project: path } }))
        .run(HtmlCommand.focus(Prompt, () => Component.noop)),
    PickedBase: ($, { value }) => $.evolve({ base: value }),
    ToggledWorktree: ($, { on }) => $.evolve({ worktree: on }),
    PickedMachine: ($, { value }) =>
      $.evolve({ machine: value }).run(Remember.make({ picked: { machine: value } })),
    PickedProfile: ($, { value }) =>
      $.evolve({ profile: value }).run(Remember.make({ picked: { profile: value } })),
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
          }),
        ).run(
          Remember.make({
            picked: { kind, ...(model.project !== "" ? { project: model.project } : {}) },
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
        }),
      ).run(Remember.make({ picked: { kind, ...(git ? { project: model.project } : {}) } }))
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
        .class("creator-kind", kind === value && "creator-kind-on")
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
        .children(label, h.kbd.children(keys))
    const field = (id: string, label: string, control: View.Input<any>) =>
      h.div
        .class("creator-field")
        .children(h.label.class("field-label").attr("for", h.id(id)).children(label), control)
    const machineField = h.div.class("creator-field").children(
      h.label.class("field-label").attr("for", h.id("machine")).children("Machine"),
      h.select
        .id(h.id("machine"))
        .class("field")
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
      h.div.class("creator-field creator-project").children(
        h.label.class("field-label").attr("for", h.id("project")).children(label),
        h.input
          .id(h.id("project"))
          .ref(Picker)
          .class("field")
          .attr("role", "combobox")
          .attr("aria-expanded", model.picking ? "true" : "false")
          .attr("aria-controls", h.id("projects"))
          .attr("aria-invalid", model.problem !== null && model.project === "" ? "true" : undefined)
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
            .class("composer-list")
            .id(h.id("projects"))
            .attr("role", "listbox")
            .children(
              choices.length === 0
                ? h.li
                    .class("composer-none")
                    .children(
                      terminal ? "No project matches; a /path works too." : "No project matches.",
                    )
                : choices.map((project, index) =>
                    h.li
                      .key(project.path)
                      .class("composer-option", index === model.highlighted && "composer-option-on")
                      .attr("role", "option")
                      .attr("aria-selected", index === model.highlighted ? "true" : "false")
                      .on("mousedown", CreatorMessage.PickedProject({ path: project.path }), {
                        preventDefault: true,
                      })
                      .children(
                        h.span.class("composer-option-name").children(project.name),
                        // Cut from the left, where paths agree; the mark keeps the slashes in place.
                        h.span.class("composer-option-path").children(`\u200e${project.path}`),
                      ),
                  ),
            ),
      )
    return h.dialog
      .class("creator")
      .attr("aria-labelledby", h.id("title"))
      .modal(h.props.open)
      .on("cancel", CreatorMessage.Cancelled())
      .children(
        h.form
          .class("creator-form")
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
            h.header.class("creator-head").children(
              h.h2
                .id(h.id("title"))
                .class("creator-title")
                .children(terminal ? "New terminal" : "New agent"),
              h.button
                .class("button button-small button-quiet")
                .attr("type", "button")
                .on("click", CreatorMessage.Cancelled())
                .children("Close"),
            ),
            h.div
              .class("creator-kinds")
              .attr("role", "tablist")
              .attr("aria-label", "What to start")
              .children(
                kindTab("git", "Git", "⌘O", GitTab),
                kindTab("scratch", "Scratch", "⌘⇧O", ScratchTab),
                kindTab("terminal", "Terminal", "⌘I", TerminalTab),
              ),
            terminal
              ? h.div.class("creator-body").children(
                  field(
                    "command",
                    "Command",
                    h.input
                      .id(h.id("command"))
                      .ref(CommandField)
                      .class("field mono")
                      .attr("spellcheck", "false")
                      .attr("autocomplete", "off")
                      .attr(
                        "placeholder",
                        "bun test --watch, htop, ssh minime; empty for the login shell",
                      )
                      .value(model.command)
                      .on("input", ({ value }) => CreatorMessage.UpdatedCommand({ value })),
                  ),
                  picker("Folder"),
                  h.div.class("creator-row").children(
                    machineField,
                    field(
                      "name",
                      "Name (optional)",
                      h.input
                        .id(h.id("name"))
                        .class("field")
                        .attr("placeholder", model.command.trim() || "shell")
                        .value(model.name)
                        .on("input", ({ value }) => CreatorMessage.UpdatedName({ value })),
                    ),
                  ),
                )
              : h.div.class("creator-body").children(
                  field(
                    "prompt",
                    "Prompt (optional)",
                    h.textarea
                      .id(h.id("prompt"))
                      .ref(Prompt)
                      .class("field creator-prompt")
                      .attr("rows", "4")
                      .attr(
                        "placeholder",
                        PROMPT_PLACEHOLDERS[opened % PROMPT_PLACEHOLDERS.length] ?? "",
                      )
                      .value(model.prompt)
                      .on("input", ({ value }) => CreatorMessage.UpdatedPrompt({ value })),
                  ),
                  git &&
                    h.div.class("creator-row").children(
                      picker("Project"),
                      field(
                        "base",
                        "Base branch",
                        h.input
                          .id(h.id("base"))
                          .class("field mono")
                          .attr("placeholder", "its default branch")
                          .attr("spellcheck", "false")
                          .disabled(model.project === "" || !model.worktree)
                          .value(model.base)
                          .on("input", ({ value }) => CreatorMessage.PickedBase({ value })),
                      ),
                    ),
                  git &&
                    h.label.class("check").children(
                      h.input
                        .attr("type", "checkbox")
                        .class("check-box")
                        .checked(model.worktree)
                        .on("change", ({ checked }) =>
                          CreatorMessage.ToggledWorktree({ on: checked }),
                        ),
                      h.span.children("In a new worktree, on a new branch"),
                    ),
                  (model.problem ?? h.props.refused) !== null &&
                    h.p
                      .class("creator-problem")
                      .attr("role", "alert")
                      .children(model.problem ?? h.props.refused ?? ""),
                  h.div.class("creator-row").children(
                    machineField,
                    field(
                      "profile",
                      "Model profile",
                      h.select
                        .id(h.id("profile"))
                        .class("field")
                        .on("change", ({ value }) => CreatorMessage.PickedProfile({ value }))
                        .children(
                          profiles.map((name) =>
                            h.option
                              .key(name)
                              .attr("value", name)
                              .selected(
                                (model.profile === "" ? defaultProfile : model.profile) === name,
                              )
                              .children(
                                name === defaultProfile && name !== "default"
                                  ? `${name} (default)`
                                  : name,
                              ),
                          ),
                        ),
                    ),
                  ),
                  git &&
                    model.worktree &&
                    model.advanced &&
                    h.div.class("creator-row").children(
                      field(
                        "prefix",
                        "Branch prefix",
                        h.input
                          .id(h.id("prefix"))
                          .class("field mono")
                          .attr("placeholder", "feat/")
                          .attr("spellcheck", "false")
                          .value(model.prefix)
                          .on("input", ({ value }) => CreatorMessage.UpdatedPrefix({ value })),
                      ),
                      field(
                        "branch",
                        "Branch name",
                        h.input
                          .id(h.id("branch"))
                          .class("field mono")
                          .attr(
                            "placeholder",
                            generateName(title, suffixOf(opened)) || "auto-generated",
                          )
                          .attr("spellcheck", "false")
                          .value(model.branch)
                          .on("input", ({ value }) => CreatorMessage.UpdatedBranch({ value })),
                      ),
                    ),
                  preview !== "" &&
                    h.p
                      .class("creator-preview")
                      .children(
                        h.span.class("muted").children(git ? "Branch " : "Folder "),
                        h.span.class("mono").children(git ? preview : `~/scratch/${preview}`),
                      ),
                ),
            h.footer.class("creator-foot").children(
              git &&
                model.worktree &&
                h.button
                  .class("button button-small button-quiet")
                  .attr("type", "button")
                  .attr("aria-expanded", model.advanced ? "true" : "false")
                  .on("click", CreatorMessage.ToggledAdvanced())
                  .children(
                    h.span
                      .class("caret", model.advanced && "caret-open")
                      .attr("aria-hidden", "true"),
                    "Advanced",
                  ),
              h.span
                .class("creator-hint")
                .children(h.kbd.children("⌘ Enter"), terminal ? " opens it" : " creates"),
              h.button
                .class("button button-primary")
                .attr("type", "submit")
                .disabled(h.props.busy)
                .children(h.props.busy ? "Starting…" : terminal ? "Open terminal" : "Create agent"),
            ),
          ),
      )
  },
})
