import { Command, Component, Mount, Subscription, UiSchema, type View } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Icon } from "../icons.ts"
import { Project } from "@lasso/protocol"
import { request } from "../api.ts"
import * as client from "../client.ts"
import { ToggleGroup } from "@effect/ui-kit"
import { Switch } from "../ui.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { Loading } from "../ui/Loading.ts"
import { cx } from "../ui/cx.ts"
import { FocusAndSelect } from "../ui/HeaderBar.ts"
import { type DialogParts, Modal } from "../ui/Modal.ts"
import { Picker as PickerField } from "../ui/Picker.ts"
import { OmpModelPicker } from "./OmpModelPicker.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { fuzzy } from "../shell/Palette.ts"
import { pastedFile, uploadPaste } from "../terminal/clipboard.ts"
import { imagePaths, isImagePath } from "../domain/images.ts"
import { effortLevels, modelAliases } from "../domain/session.ts"

// The new-agent dialog, after today's components/NewDialog.tsx: Git or
// Scratch (⌘O, ⌘⇧O), the prompt first and optional, then where it works
// (a project and its base branch, in a new worktree on a branch named from
// the prompt; or a fresh scratch folder), the machine and the model profile,
// with the branch's prefix and name under Advanced. ⌘Enter creates (and,
// with "Go to" on, opens it), Esc closes. It starts on lasso's defaults (the kind, project and machine
// picked last, and each project's base and branch prefix; never a model
// profile, which always starts at None). Each pick is saved as lasso's
// defaults when it is made, and what was typed when the dialog closes, Create
// or not: one answer for every browser and agent.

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

const BranchesAnswer = Schema.Struct({
  current: Schema.String,
  branches: Schema.Array(Schema.String),
})

/** A project's branches, for Base branch: what it is on, then the rest, newest first. */
export const LoadBranches = Command.make(
  "creator/LoadBranches",
  { args: { project: Schema.String } },
  ({ project }) =>
    Effect.promise(async () => {
      const answer = await request(
        "GET",
        `/api/projects/branches?project=${encodeURIComponent(project)}`,
      )
      if (!answer.ok) return Component.noop
      try {
        const { current, branches } = Schema.decodeUnknownSync(BranchesAnswer)(answer.body)
        return CreatorMessage.LoadedBranches({ project, current, branches })
      } catch {
        return Component.noop
      }
    }),
)

const BranchStatus = Schema.Struct({
  branch: Schema.NullOr(Schema.String),
  upstream: Schema.NullOr(Schema.String),
  behind: Schema.Number,
  ahead: Schema.Number,
})

/**
 * Where the local branch a new agent starts from stands against its upstream
 * (the server fetches it first): `base` empty is the branch the repository is on.
 */
export const LoadBranchStatus = Command.make(
  "creator/LoadBranchStatus",
  { args: { project: Schema.String, base: Schema.String } },
  ({ project, base }) =>
    Effect.promise(async () => {
      const answer = await request(
        "GET",
        `/api/projects/branch-status?project=${encodeURIComponent(project)}${base === "" ? "" : `&base=${encodeURIComponent(base)}`}`,
      )
      if (!answer.ok) return Component.noop
      try {
        const status = Schema.decodeUnknownSync(BranchStatus)(answer.body)
        return CreatorMessage.LoadedBranchStatus({ project, base, ...status })
      } catch {
        return Component.noop
      }
    }),
)

const BrowsersAnswer = Schema.Struct({
  browsers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      grants: Schema.Array(Schema.String),
      defaultForAgents: Schema.Boolean,
    }),
  ),
})

/** The browsers an agent may be given: those granted to agents, and the default. */
export const LoadBrowsers = Command.make("creator/LoadBrowsers", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/browsers")
    if (!answer.ok) return Component.noop
    try {
      const { browsers } = Schema.decodeUnknownSync(BrowsersAnswer)(answer.body)
      return CreatorMessage.LoadedBrowsers({
        browsers: browsers
          .filter((one) => one.grants.includes("agents") || one.defaultForAgents)
          .map((one) => ({ id: one.id, name: one.name, isDefault: one.defaultForAgents })),
      })
    } catch {
      return Component.noop
    }
  }),
)

/** omp's models (that machine's config) and thinking levels, for its Model and Thinking effort. */
export const LoadHarnesses = Command.make(
  "creator/LoadHarnesses",
  { args: { machine: Schema.String } },
  ({ machine }) =>
    Effect.promise(async () => {
      const read = await client.loadHarnesses(machine)
      const omp = read.ok ? read.value.find((one) => one.id === "omp") : undefined
      return omp
        ? CreatorMessage.LoadedHarnesses({
            machine,
            models: [...omp.models],
            aliases: { ...omp.aliases },
            efforts: [...omp.effortLevels],
            presets: [...(omp.presets ?? [])],
          })
        : Component.noop
    }),
)

/** Reads lasso's defaults as the dialog opens, so one set over MCP shows here too. */
export const LoadAgentDefaults = Command.make("creator/LoadAgentDefaults", {}, () =>
  Effect.promise(async () => {
    const read = await client.loadAgentDefaults()
    return read.ok ? CreatorMessage.LoadedDefaults({ defaults: read.value }) : Component.noop
  }),
)

const DraftAnswer = Schema.Struct({ draft: Schema.optionalKey(Schema.String) })

/** The prompt typed last and not yet sent, which lasso keeps for every browser and device. */
export const LoadDraft = Command.make("creator/LoadDraft", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/ui-state")
    if (!answer.ok) return Component.noop
    try {
      const { draft } = Schema.decodeUnknownSync(DraftAnswer)(answer.body)
      return CreatorMessage.LoadedDraft({ draft: draft ?? "" })
    } catch {
      return Component.noop
    }
  }),
)

/** Keeps the prompt as the draft; an empty one clears it. */
export const SaveDraft = Command.make(
  "creator/SaveDraft",
  { args: { draft: Schema.String } },
  ({ draft }) =>
    Effect.promise(async () => {
      await request("PATCH", "/api/ui-state", { draft: draft === "" ? null : draft })
      return Component.noop
    }),
)

/** How long typing pauses before the prompt is kept as the draft. */
const draftPause = "700 millis"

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

/**
 * A branch or folder name from a title: its first four words, and a short suffix that keeps it unique.
 * Paths (a dropped image's) are skipped and the slug is capped, since the server takes a scratch
 * folder name of at most 64 characters.
 */
export const generateName = (title: string, suffix: string): string => {
  const words = title
    .trim()
    .split(/\s+/)
    .filter((word) => !word.includes("/"))
  const slug = slugify(words.slice(0, 4).join(" ")).slice(0, 40).replace(/-+$/, "")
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
  /** Whether lasso has answered for the projects yet (absent: it has). */
  projectsLoaded: Schema.optionalKey(Schema.Boolean),
  machines: Schema.Array(Machine),
  /** The named profiles; none picked is None, the person's own Claude Code. */
  profiles: Schema.Array(Schema.String),
  /** When it opened: picks the placeholder and the names' suffix. */
  opened: Schema.Number,
  /** What the server said when it refused the last Create. */
  refused: Schema.NullOr(Schema.String),
  /** A Create on its way to the server. */
  busy: Schema.Boolean,
  /** Counts what started from this opening with "Go to" off: each one clears the prompt. */
  made: Schema.Number,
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
  /** What it runs, and omp's model and thinking level (empty: omp's own). */
  harness: Schema.Literals(["claude", "omp", "claude-sdk"]),
  ompModel: Schema.String,
  /** Whether Model is on "Other…": a typed id rather than one of the list's. */
  otherModel: Schema.Boolean,
  ompEffort: Schema.String,
  /** omp's models on the picked machine (its role aliases first) and its thinking levels. */
  ompModels: Schema.Array(Schema.String),
  /** What each of that machine's omp roles (@slow) resolves to. */
  ompAliases: Schema.Record(Schema.String, Schema.String),
  ompEfforts: Schema.Array(Schema.String),
  /** omp's model preset ("" for none: omp's own roles), that machine's presets, and the one picked last. */
  ompPreset: Schema.String,
  ompPresets: Schema.Array(Schema.String),
  presetDefault: Schema.String,
  advanced: Schema.Boolean,
  prefix: Schema.String,
  branch: Schema.String,
  /** A terminal's command (empty: the login shell) and its name (empty: the command). */
  command: Schema.String,
  name: Schema.String,
  /** A terminal's folder (empty: the home folder). Its own: an agent's project is never carried over. */
  folder: Schema.String,
  /** Set after a Create that could not go: what is missing. */
  problem: Schema.NullOr(Schema.String),
  /** Each project's saved base and prefix, by repository path, from lasso's defaults. */
  projectDefaults: ProjectDefaults,
  /** The picked project's branches, newest first, and the one it is on. */
  branches: Schema.Array(Schema.String),
  current: Schema.String,
  /** The start's local branch against its upstream, for the project and base it was asked for. */
  status: Schema.NullOr(
    Schema.Struct({ project: Schema.String, base: Schema.String, ...BranchStatus.fields }),
  ),
  /** Create was pressed with that branch behind: it waits for Update first or Create anyway. */
  asking: Schema.Boolean,
  /**
   * The browsers granted to agents and lasso's default for them. Not a field:
   * every agent gets them all and is told one by name; the default rides along
   * as its fallback (empty: none is granted).
   */
  browsers: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, isDefault: Schema.Boolean }),
  ),
  browser: Schema.String,
  /** What the person set by hand before the defaults came: those stay. */
  touched: Schema.Array(Schema.String),
  /** What the person changed in this opening (not what a harness switch reset): saved as the defaults. */
  changed: Schema.Array(Schema.String),
  /** Why the last pasted, dropped or chosen file could not go. */
  pasteNote: Schema.NullOr(Schema.String),
  /** Files on their way to the agent's machine: shown with a spinner, and Create waits for them. */
  uploading: Schema.Number,
  /** Advanced, as today's lasso: start in plan mode (claude, omp), one agent only. */
  planMode: Schema.Boolean,
  /** Tell it to archive itself once its task is done (Claude Code on this machine). Every opening starts off. */
  archiveWhenFinished: Schema.Boolean,
  /** Name it from its prompt with lasso's titling model; starts at Settings' value. */
  autoTitle: Schema.Boolean,
  /** Settings' value, so only a change is sent. */
  autoTitleSetting: Schema.Boolean,
  /** Extra CLI flags, one line; remembered as the next dialog's. */
  extraArgs: Schema.String,
  /**
   * Go to what it creates once it starts. Off, the dialog stays open after each
   * Create for the next one. Every opening starts with it on.
   */
  openAfter: Schema.Boolean,
  /** Files uploaded to the agent's machine for it, by path; named to it after the prompt. */
  attachments: Schema.Array(Schema.String),
  /**
   * The draft lasso keeps of the prompt: whether it has been read yet (nothing
   * is saved before, so an empty opening cannot wipe it), what lasso holds now,
   * and a count of the prompt's edits, which restarts the pause before a save.
   */
  draftLoaded: Schema.Boolean,
  savedDraft: Schema.String,
  edits: Schema.Number,
})
type CreatorModel = typeof CreatorModel.Type

export const CreatorMessage = UiSchema.TaggedEnum({
  Cancelled: {},
  ClickedKind: { kind: AgentKind },
  PressedKindKey: { key: Schema.String },
  UpdatedPrompt: { value: Schema.String },
  LoadedDraft: { draft: Schema.String },
  /** Typing paused: the prompt is kept as the draft. */
  PausedTyping: {},
  /** A file pasted or dropped into the prompt: on its way, landed at `path`, or refused. */
  PastedFile: {
    state: Schema.Literals(["sending", "landed", "failed"]),
    text: Schema.String,
    start: Schema.Number,
    end: Schema.Number,
  },
  FocusedProject: {},
  BlurredProject: {},
  UpdatedFilter: { value: Schema.String },
  PressedProjectKey: { key: Schema.String },
  PickedProject: { path: Schema.String },
  PickedBase: { value: Schema.String },
  ToggledWorktree: { on: Schema.Boolean },
  PickedMachine: { value: Schema.String },
  PickedProfile: { value: Schema.String },
  PickedHarness: { value: Schema.String },
  UpdatedOmpModel: { value: Schema.String },
  /** The Model select: a listed model, "" for default, or Other… for a typed id. */
  PickedModel: { value: Schema.String, other: Schema.Boolean },
  PickedOmpEffort: { value: Schema.String },
  PickedOmpPreset: { value: Schema.String },
  LoadedHarnesses: {
    machine: Schema.String,
    models: Schema.Array(Schema.String),
    aliases: Schema.Record(Schema.String, Schema.String),
    efforts: Schema.Array(Schema.String),
    presets: Schema.Array(Schema.String),
  },
  ToggledAdvanced: {},
  UpdatedPrefix: { value: Schema.String },
  UpdatedBranch: { value: Schema.String },
  UpdatedCommand: { value: Schema.String },
  UpdatedName: { value: Schema.String },
  Submitted: {},
  /**
   * Create pressed, before its click: changes nothing, but a message is what
   * lets its handler cancel the press's default (moving focus off the prompt).
   */
  PressedCreate: {},
  LoadedDefaults: { defaults: client.AgentDefaults },
  LoadedBrowsers: {
    browsers: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String, isDefault: Schema.Boolean }),
    ),
  },
  ToggledPlanMode: {},
  ToggledArchiveWhenFinished: {},
  ToggledAutoTitle: {},
  ToggledOpenAfter: {},
  /** One started with "Go to" off: the dialog is ready for the next. */
  Made: {},
  UpdatedExtraArgs: { value: Schema.String },
  /** Files from the Attachments picker: on their way, landed (their paths), or refused. */
  Attached: { state: Schema.Literals(["sending", "landed", "failed"]), text: Schema.String },
  RemovedAttachment: { path: Schema.String },
  LoadedBranches: {
    project: Schema.String,
    current: Schema.String,
    branches: Schema.Array(Schema.String),
  },
  LoadedBranchStatus: { project: Schema.String, base: Schema.String, ...BranchStatus.fields },
  /** The answer to a behind branch: bring it up to its upstream first, or start from it as it is. */
  ChoseUpdate: { update: Schema.Boolean },
})

export const CreatorEvents = UiSchema.TaggedEnum({
  /** The person asked for the other kind: the opener holds the kind, as ⌘O and ⌘⇧O set it too. */
  ChoseKind: { kind: AgentKind },
  /** What the person changed in this opening, to keep as lasso's defaults. */
  Changed: { change: client.AgentDefaultsChange },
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
    /** The browser given to it; empty for none. */
    browser: Schema.String,
    /** What it runs, and omp's model and thinking level (empty for Claude Code, and for omp's own). */
    harness: Schema.Literals(["claude", "omp", "claude-sdk"]),
    model: Schema.String,
    effort: Schema.String,
    /** omp's model preset; empty for none, and for every other harness. */
    preset: Schema.String,
    planMode: Schema.Boolean,
    archiveWhenFinished: Schema.Boolean,
    /** Set only when it differs from Settings'. */
    autoTitle: Schema.NullOr(Schema.Boolean),
    /**
     * Whether `title` names it on the server: only when it is not auto-titled.
     * Otherwise the title is the dialog's own placeholder and the server names it.
     */
    named: Schema.Boolean,
    extraArgs: Schema.String,
    attachments: Schema.Array(Schema.String),
    /** Go to it once it starts; off keeps the dialog open for the next one, with a notice to open this. */
    openAfter: Schema.Boolean,
    /** Fast-forward the local branch it starts from to its upstream first. */
    updateBase: Schema.Boolean,
  },
})

/** Claude Code's model aliases (any id may be typed) and its thinking efforts, as today's lasso offers. */
const claudeModels = modelAliases
const claudeEfforts = effortLevels

/** An API-credits agent's model aliases and effort levels: Claude Code's own. */
const sdkModels: ReadonlyArray<string> = ["opus", "sonnet", "haiku"]
const sdkEfforts: ReadonlyArray<string> = ["low", "medium", "high", "max"]

const Prompt = Html.ref("Creator.prompt", "textarea")

/**
 * Advanced's Attachments: the files chosen go to the agent's machine as a
 * pasted one does (/api/paste-file), and their paths come back to be listed
 * under the prompt and named to the agent after it.
 */
export const AttachPicker = Mount.makeStream(
  "CreatorAttachPicker",
  { args: { machine: Schema.String } },
  (node: HTMLInputElement, { machine }) =>
    Stream.callback<{ readonly state: "sending" | "landed" | "failed"; readonly text: string }>(
      Effect.fnUntraced(function* (queue) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const chose = () => {
              const files = [...(node.files ?? [])]
              node.value = ""
              if (files.length === 0) return
              Queue.offerUnsafe(queue, { state: "sending", text: "" })
              void Promise.all(files.map((file) => uploadPaste(file, machine))).then(
                (paths) => Queue.offerUnsafe(queue, { state: "landed", text: paths.join("\n") }),
                (error: unknown) =>
                  Queue.offerUnsafe(queue, {
                    state: "failed",
                    text: error instanceof Error ? error.message : "it did not upload",
                  }),
              )
            }
            node.addEventListener("change", chose)
            return () => node.removeEventListener("change", chose)
          }),
          (stop) => Effect.sync(stop),
        )
      }),
    ),
)

/**
 * The prompt takes a pasted or dropped file as today's lasso does: it goes to
 * the agent's machine (/api/paste-file) and its path is put where the paste
 * landed. Pasted text stays the textarea's own.
 */
export const PromptPaste = Mount.makeStream(
  "CreatorPromptPaste",
  { args: { machine: Schema.String } },
  (node: HTMLTextAreaElement, { machine }) =>
    Stream.callback<{
      readonly state: "sending" | "landed" | "failed"
      readonly text: string
      readonly start: number
      readonly end: number
    }>(
      Effect.fnUntraced(function* (queue) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const send = (files: ReadonlyArray<File>) => {
              const start = node.selectionStart
              const end = node.selectionEnd
              Queue.offerUnsafe(queue, { state: "sending", text: "", start, end })
              void Promise.all(files.map((file) => uploadPaste(file, machine))).then(
                (paths) =>
                  Queue.offerUnsafe(queue, { state: "landed", text: paths.join("\n"), start, end }),
                (error: unknown) =>
                  Queue.offerUnsafe(queue, {
                    state: "failed",
                    text: error instanceof Error ? error.message : String(error),
                    start,
                    end,
                  }),
              )
            }
            const onPaste = (event: ClipboardEvent) => {
              const file = pastedFile(event.clipboardData)
              if (!file) return
              event.preventDefault()
              send([file])
            }
            const onDragOver = (event: DragEvent) => {
              if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
            }
            const onDrop = (event: DragEvent) => {
              const files = Array.from(event.dataTransfer?.files ?? [])
              if (files.length === 0) return
              event.preventDefault()
              send(files)
            }
            node.addEventListener("paste", onPaste)
            node.addEventListener("dragover", onDragOver)
            node.addEventListener("drop", onDrop)
            return () => {
              node.removeEventListener("paste", onPaste)
              node.removeEventListener("dragover", onDragOver)
              node.removeEventListener("drop", onDrop)
            }
          }),
          (stop) => Effect.sync(stop),
        )
      }),
    ),
)

const CommandField = Html.ref("Creator.command", "input")
const TerminalTab = Html.ref("Creator.terminal", "button")
const Picker = Html.ref("Creator.project", "input")
const GitTab = Html.ref("Creator.git", "button")
const ScratchTab = Html.ref("Creator.scratch", "button")
const UpdateButton = Html.ref("Creator.update", "button")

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
/** Whether it can archive itself: archive_self is the lasso mod's, run by Claude Code on this machine. */
const archivable = (model: CreatorModel, machines: ReadonlyArray<{ name: string }>): boolean =>
  model.harness === "claude" &&
  (model.machine === "" || model.machine === (machines[0]?.name ?? ""))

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

/** The base whose branch status matters: a worktree's, or empty for the branch the repository is on. */
const statusBase = (model: Pick<CreatorModel, "worktree" | "base">) =>
  model.worktree ? model.base.trim() : ""

/** Asks where the start's local branch stands, for the project and base given. */
const loadStatus = (model: Pick<CreatorModel, "worktree" | "base">, project: string) =>
  LoadBranchStatus.make({ project, base: statusBase(model) })

/** The branch status for what is picked now; null while it loads, or when it is for another pick. */
const statusNow = (model: CreatorModel) =>
  model.status !== null &&
  model.status.project === model.project &&
  model.status.base === statusBase(model) &&
  model.status.branch !== null &&
  model.status.upstream !== null
    ? model.status
    : null

/** Behind its upstream and nothing of its own: a fast-forward would bring it up to date. */
const behindOnly = (model: CreatorModel) => {
  const status = statusNow(model)
  return status !== null && status.behind > 0 && status.ahead === 0 ? status : null
}

/** The choice in the head: a Git agent, a scratch agent or a terminal. */
const KindToggle = ToggleGroup

const touch = (model: CreatorModel, ...fields: ReadonlyArray<string>) => [
  ...model.touched,
  ...fields.filter((field) => !model.touched.includes(field)),
]

const change = (model: CreatorModel, ...fields: ReadonlyArray<string>) => [
  ...model.changed,
  ...fields.filter((field) => !model.changed.includes(field)),
]

/**
 * What this opening changed, as a change to lasso's defaults: only those
 * fields, so a pick made before the defaults came never clears the rest.
 * Null when nothing was.
 */
const changesOf = (
  model: CreatorModel,
  kind: AgentKind,
  core: string,
): client.AgentDefaultsChange | null => {
  const has = (field: string) => model.changed.includes(field)
  const empty = (value: string) => (value === "" ? null : value)
  const claude = model.harness === "claude"
  const agent = kind !== "terminal"
  const git = kind === "git" && model.project !== ""
  const out: Record<string, unknown> = {
    ...(has("kind") ? { kind } : {}),
    ...(has("machine") ? { machine: model.machine === core ? null : model.machine } : {}),
    ...(agent && has("harness") ? { harness: model.harness } : {}),
    ...(agent && has("model")
      ? { [claude ? "claudeModel" : "ompModel"]: empty(model.ompModel.trim()) }
      : {}),
    ...(agent && has("effort")
      ? { [claude ? "claudeEffort" : "ompEffort"]: empty(model.ompEffort) }
      : {}),
    ...(agent && has("preset") && model.harness === "omp"
      ? { ompPreset: empty(model.ompPreset) }
      : {}),
    ...(agent && has("extraArgs") && model.harness !== "claude-sdk"
      ? { extraArgs: empty(model.extraArgs.trim()) }
      : {}),
    ...(git && has("project") ? { project: model.project } : {}),
    ...(git && (has("base") || has("prefix")) ? { for_project: model.project } : {}),
    ...(git && has("base") ? { base: empty(model.base.trim()) } : {}),
    ...(git && has("prefix") ? { prefix: empty(model.prefix.trim()) } : {}),
  }
  return Object.keys(out).length === 0 ? null : (out as client.AgentDefaultsChange)
}

/** A Git or scratch agent's Create, as the dialog stands: `updateBase` fast-forwards its base first. */
const agentCreated = (
  model: CreatorModel,
  props: typeof CreatorProps.Type,
  updateBase: boolean,
) => {
  const { kind, projects, opened } = props
  const title = promptTitle(model.prompt) || "Untitled agent"
  const name = generateName(title, suffixOf(opened)) || `agent-${suffixOf(opened)}`
  const git = kind === "git"
  const branch = git && model.worktree ? branchOf(model, opened) || name : null
  const project = git ? nameOf(projects, model.project) : "scratch"
  // The server makes the worktree (or the scratch folder) and says where it went.
  const cwd = git ? model.project : name
  return CreatorEvents.Created({
    kind,
    title,
    prompt: model.prompt.trim(),
    project,
    cwd,
    branch,
    base: git ? model.base.trim() : "",
    worktree: git && model.worktree,
    machine: model.machine,
    // A model profile is Claude Code's environment; omp brings its own providers,
    // and an API-credits agent bills the Claude API key.
    profile: model.harness === "claude" ? model.profile : "",
    command: "",
    prefix: git ? model.prefix.trim() : "",
    pickedProfile: model.profile,
    browser: model.browser,
    harness: model.harness,
    model: model.ompModel.trim(),
    effort: model.ompEffort,
    preset:
      model.harness === "omp" && model.ompPresets.includes(model.ompPreset) ? model.ompPreset : "",
    planMode: model.harness !== "claude-sdk" && model.planMode,
    archiveWhenFinished: archivable(model, props.machines) && model.archiveWhenFinished,
    autoTitle: model.autoTitle === model.autoTitleSetting ? null : model.autoTitle,
    named: !model.autoTitle,
    extraArgs: model.harness === "claude-sdk" ? "" : model.extraArgs.trim(),
    attachments: [...model.attachments],
    openAfter: model.openAfter,
    updateBase,
  })
}

/** Whether the prompt has changed since lasso last kept it as the draft. */
const draftOwed = (model: CreatorModel) => model.draftLoaded && model.prompt !== model.savedDraft

/** Hands what this opening changed to the App to save, when it changed anything. */
const keep = <S extends { emit: (event: typeof CreatorEvents.Type) => S }>(
  step: S,
  model: CreatorModel,
  props: { readonly kind: AgentKind; readonly machines: ReadonlyArray<{ readonly name: string }> },
  kind: AgentKind = props.kind,
): S => {
  const found = changesOf(model, kind, props.machines[0]?.name ?? "")
  return found === null ? step : step.emit(CreatorEvents.Changed({ change: found }))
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
      harness: "claude",
      ompModel: "",
      otherModel: false,
      ompEffort: "",
      planMode: false,
      archiveWhenFinished: false,
      autoTitle: true,
      autoTitleSetting: true,
      extraArgs: "",
      openAfter: true,
      attachments: [],
      ompModels: [],
      ompAliases: {},
      ompEfforts: [],
      ompPreset: "",
      ompPresets: [],
      presetDefault: "",
      advanced: false,
      prefix: "",
      branch: "",
      command: "",
      name: "",
      // "New terminal here" names its folder; otherwise it starts in the home folder.
      folder: $.props.kind === "terminal" ? $.props.preset : "",
      problem: null,
      projectDefaults: {},
      touched: [],
      changed: [],
      pasteNote: null,
      uploading: 0,
      branches: [],
      current: "",
      status: null,
      asking: false,
      browsers: [],
      browser: "",
      draftLoaded: false,
      savedDraft: "",
      edits: 0,
    })
    // As today: a Git agent with no project yet starts on the picker; a terminal on its command; else the prompt.
    const focused = start
      .run(
        $.props.kind === "terminal"
          ? HtmlCommand.focus(CommandField, () => Component.noop)
          : HtmlCommand.focus(Prompt, () => Component.noop),
      )
      .run(LoadAgentDefaults.make())
      .run(LoadDraft.make())
      .run(LoadBrowsers.make())
      .run(
        LoadHarnesses.make({
          machine: machine === ($.props.machines[0]?.name ?? "") ? "" : machine,
        }),
      )
    return project === ""
      ? focused
      : focused
          .run(LoadBranches.make({ project }))
          .run(loadStatus({ worktree: true, base: "" }, project))
  },
  update: {
    // Closing keeps what was changed, typed fields too, as a Create would.
    // The prompt too: what was typed since the last pause is kept as the draft.
    Cancelled: ($) => {
      const step = keep($.set({ ...$.model, savedDraft: $.model.prompt }), $.model, $.props)
      const saved = draftOwed($.model) ? step.run(SaveDraft.make({ draft: $.model.prompt })) : step
      return saved.emit(CreatorEvents.Closed())
    },
    ClickedKind: ($, { kind }) => {
      const model = {
        ...$.model,
        problem: null,
        touched: touch($.model, "kind"),
        changed: change($.model, "kind"),
      }
      return keep($.set(model).emit(CreatorEvents.ChoseKind({ kind })), model, $.props, kind)
    },
    LoadedBrowsers: ($, { browsers }) =>
      $.evolve({
        browsers: [...browsers],
        browser: $.model.touched.includes("browser")
          ? $.model.browser
          : (browsers.find((one) => one.isDefault)?.id ?? ""),
      }),
    LoadedBranches: ($, { project, current, branches }) =>
      project !== $.model.project ? $.model : $.evolve({ current, branches: [...branches] }),
    LoadedBranchStatus: ($, status) =>
      status.project !== $.model.project || status.base !== statusBase($.model)
        ? $.model
        : $.evolve({ status: { ...status } }),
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
      // A model profile is never a default: the dialog opens with None every time.
      const profile = model.profile
      const harness =
        !model.touched.includes("harness") && defaults.harness !== undefined
          ? defaults.harness
          : model.harness
      // The model and effort remembered for the harness it starts on: Claude Code's or omp's.
      const remembered =
        harness === "claude"
          ? { model: defaults.claudeModel, effort: defaults.claudeEffort }
          : { model: defaults.ompModel, effort: defaults.ompEffort }
      const ompModel =
        !model.touched.includes("ompModel") && remembered.model !== undefined
          ? remembered.model
          : model.ompModel
      const ompEffort =
        !model.touched.includes("ompEffort") && remembered.effort !== undefined
          ? remembered.effort
          : model.ompEffort
      // omp's preset picked last; LoadedHarnesses drops it when that machine has no such preset.
      const presetDefault = defaults.ompPreset ?? ""
      const ompPreset =
        !model.touched.includes("ompPreset") && harness === "omp" ? presetDefault : model.ompPreset
      const placed = project === "" ? {} : withProject(seeded, project)
      const typing = model.filter !== "" || model.prompt !== ""
      const next = $.set({
        ...seeded,
        ...placed,
        machine,
        profile,
        harness,
        ompModel,
        ompEffort,
        ompPreset,
        presetDefault,
        extraArgs:
          !model.touched.includes("extraArgs") && defaults.extraArgs !== undefined
            ? defaults.extraArgs
            : model.extraArgs,
        // Settings decides whether agents are named from their prompt; the switch starts there.
        autoTitleSetting: defaults.autoTitle ?? true,
        autoTitle: model.touched.includes("autoTitle")
          ? model.autoTitle
          : (defaults.autoTitle ?? true),
        ...(project !== model.project && !typing ? { picking: false } : {}),
      })
      const follow =
        props.lastKind &&
        !model.touched.includes("kind") &&
        defaults.kind !== undefined &&
        defaults.kind !== props.kind
      const told = follow ? next.emit(CreatorEvents.ChoseKind({ kind: defaults.kind! })) : next
      const branched =
        project !== "" && project !== model.project
          ? told
              .run(LoadBranches.make({ project }))
              .run(loadStatus({ ...model, ...withProject(seeded, project) }, project))
          : told
      // Another machine: omp's models are that machine's.
      const moved =
        machine !== model.machine
          ? branched.run(
              LoadHarnesses.make({
                machine: machine === (props.machines[0]?.name ?? "") ? "" : machine,
              }),
            )
          : branched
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
    UpdatedPrompt: ($, { value }) => $.evolve({ prompt: value, edits: (n) => n + 1 }),
    // A prompt typed before the draft came stays; else the draft fills the empty one.
    LoadedDraft: ($, { draft }) =>
      $.evolve({
        prompt: $.model.prompt === "" ? draft : $.model.prompt,
        savedDraft: draft,
        draftLoaded: true,
      }),
    PausedTyping: ($) =>
      draftOwed($.model)
        ? $.evolve({ savedDraft: $.model.prompt }).run(SaveDraft.make({ draft: $.model.prompt }))
        : $.model,
    // The path goes on its own line where the paste landed, as today's lasso puts it.
    PastedFile: ($, { state, text, start, end }) => {
      if (state === "sending") return $.evolve({ uploading: (n) => n + 1, pasteNote: null })
      const uploading = Math.max(0, $.model.uploading - 1)
      if (state === "failed")
        return $.evolve({ uploading, pasteNote: `Could not paste it: ${text}` })
      const prompt = $.model.prompt
      const before = prompt.slice(0, start)
      const after = prompt.slice(end)
      const prefix = before && !before.endsWith("\n") ? "\n" : ""
      const suffix = after && !after.startsWith("\n") ? "\n" : ""
      return $.evolve({
        prompt: `${before}${prefix}${text}${suffix}${after}`,
        uploading,
        edits: (n) => n + 1,
      })
    },
    FocusedProject: ($) => $.evolve({ picking: true, filter: "", highlighted: 0 }),
    // A typed absolute path is a folder of its own, as today's creator takes one.
    BlurredProject: ($) => {
      const typed = $.model.filter.trim().replace(/\/+$/, "")
      if ($.props.kind === "terminal") {
        // A terminal's folder: a typed /path, or ~ for the home folder again.
        return typed.startsWith("/") || $.model.filter.trim() === "~"
          ? $.evolve({ folder: typed.startsWith("/") ? typed : "", picking: false, filter: "" })
          : $.evolve({ picking: false, filter: "" })
      }
      return typed.startsWith("/") && typed !== ""
        ? $.set({
            ...$.model,
            ...withProject($.model, typed),
            picking: false,
            filter: "",
            problem: null,
            touched: touch($.model, "project"),
            changed: change($.model, "project"),
          })
            .run(LoadBranches.make({ project: typed }))
            .run(loadStatus({ ...$.model, ...withProject($.model, typed) }, typed))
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
          if ($.props.kind === "terminal") {
            const typed = $.model.filter.trim()
            const folder = typed === "~" ? "" : (choice?.path ?? null)
            return folder === null
              ? $.model
              : $.evolve({ folder, picking: false, filter: "" }).run(
                  HtmlCommand.focus(CommandField, () => Component.noop),
                )
          }
          return choice
            ? $.set({
                ...$.model,
                ...withProject($.model, choice.path),
                picking: false,
                filter: "",
                problem: null,
                touched: touch($.model, "project"),
                changed: change($.model, "project"),
              })
                .run(LoadBranches.make({ project: choice.path }))
                .run(loadStatus({ ...$.model, ...withProject($.model, choice.path) }, choice.path))
                .run(HtmlCommand.focus(Prompt, () => Component.noop))
            : $.model
        }
        default:
          return $.evolve({ picking: false, filter: "" })
      }
    },
    PickedProject: ($, { path }) =>
      $.props.kind === "terminal"
        ? $.evolve({ folder: path, picking: false, filter: "" }).run(
            HtmlCommand.focus(CommandField, () => Component.noop),
          )
        : $.set({
            ...$.model,
            ...withProject($.model, path),
            picking: false,
            filter: "",
            problem: null,
            touched: touch($.model, "project"),
            changed: change($.model, "project"),
          })
            .run(LoadBranches.make({ project: path }))
            .run(loadStatus({ ...$.model, ...withProject($.model, path) }, path))
            .run(HtmlCommand.focus(Prompt, () => Component.noop)),
    PickedBase: ($, { value }) =>
      $.evolve({ base: value, asking: false, changed: change($.model, "base") }).run(
        loadStatus({ ...$.model, base: value }, $.model.project),
      ),
    ToggledWorktree: ($, { on }) =>
      $.evolve({ worktree: on, asking: false }).run(
        loadStatus({ ...$.model, worktree: on }, $.model.project),
      ),
    PickedMachine: ($, { value }) => {
      const model = {
        ...$.model,
        machine: value,
        touched: touch($.model, "machine"),
        changed: change($.model, "machine"),
      }
      return keep(
        $.set(model).run(
          LoadHarnesses.make({ machine: value === ($.props.machines[0]?.name ?? "") ? "" : value }),
        ),
        model,
        $.props,
      )
    },
    PickedProfile: ($, { value }) =>
      $.evolve({ profile: value, touched: touch($.model, "profile") }),
    // Models and efforts are each harness's own (claude's "opus" means nothing to omp):
    // a switch goes back to the new one's default rather than carry a value over.
    PickedHarness: ($, { value }) => {
      const model: CreatorModel = {
        ...$.model,
        harness: value === "omp" || value === "claude-sdk" ? value : ("claude" as const),
        ompModel: "",
        otherModel: false,
        ompEffort: "",
        // Presets are omp's: switching to it lands on the one picked last.
        ompPreset:
          value === "omp" && $.model.ompPresets.includes($.model.presetDefault)
            ? $.model.presetDefault
            : "",
        extraArgs: "",
        touched: touch($.model, "harness", "ompModel", "ompEffort", "ompPreset", "extraArgs"),
        // The new harness's own model and effort stay remembered: a switch resets them, not their defaults.
        changed: [
          ...$.model.changed.filter(
            (field) => !["model", "effort", "preset", "extraArgs"].includes(field),
          ),
          ...($.model.changed.includes("harness") ? [] : ["harness"]),
        ],
      }
      return keep($.set(model), model, $.props)
    },
    // Typed: saved when the dialog closes, not at every key.
    UpdatedOmpModel: ($, { value }) =>
      $.evolve({
        ompModel: value,
        touched: touch($.model, "ompModel"),
        changed: change($.model, "model"),
      }),
    PickedModel: ($, { value, other }) => {
      const model = {
        ...$.model,
        ompModel: other ? "" : value,
        otherModel: other,
        touched: touch($.model, "ompModel"),
        changed: change($.model, "model"),
      }
      // "Other…" waits for the id typed into it, saved when the dialog closes.
      return other ? $.set(model) : keep($.set(model), model, $.props)
    },
    PickedOmpEffort: ($, { value }) => {
      const model = {
        ...$.model,
        ompEffort: value,
        touched: touch($.model, "ompEffort"),
        changed: change($.model, "effort"),
      }
      return keep($.set(model), model, $.props)
    },
    PickedOmpPreset: ($, { value }) => {
      const model = {
        ...$.model,
        ompPreset: value,
        touched: touch($.model, "ompPreset"),
        changed: change($.model, "preset"),
      }
      return keep($.set(model), model, $.props)
    },
    LoadedHarnesses: ($, { machine, models, aliases, efforts, presets }) => {
      const asked = $.model.machine === ($.props.machines[0]?.name ?? "") ? "" : $.model.machine
      return machine !== asked
        ? $.model
        : $.evolve({
            ompModels: [...models],
            ompAliases: { ...aliases },
            ompEfforts: [...efforts],
            ompPresets: [...presets],
            // Only a preset this machine defines; else omp's own roles.
            ompPreset: presets.includes($.model.ompPreset) ? $.model.ompPreset : "",
          })
    },
    ToggledAdvanced: ($) => $.evolve({ advanced: (open) => !open }),
    ToggledPlanMode: ($) => $.evolve({ planMode: (on) => !on }),
    ToggledAutoTitle: ($) =>
      $.evolve({ autoTitle: (on) => !on, touched: touch($.model, "autoTitle") }),
    ToggledOpenAfter: ($) => $.evolve({ openAfter: (on) => !on }),
    ToggledArchiveWhenFinished: ($) => $.evolve({ archiveWhenFinished: (on) => !on }),
    // The same picks again, a new prompt: its attachments and a typed branch name went with the last.
    // A Git one may have updated its base: where that stands is asked again.
    Made: ($) => {
      if ($.props.kind === "terminal")
        return $.evolve({ problem: null }).run(
          HtmlCommand.focus(CommandField, () => Component.noop),
        )
      const next = $.evolve({
        prompt: "",
        attachments: [],
        branch: "",
        pasteNote: null,
        problem: null,
        asking: false,
        edits: (n) => n + 1,
      }).run(HtmlCommand.focus(Prompt, () => Component.noop))
      return $.props.kind === "git" && $.model.project !== ""
        ? next.run(loadStatus($.model, $.model.project))
        : next
    },
    UpdatedExtraArgs: ($, { value }) =>
      $.evolve({
        extraArgs: value,
        touched: touch($.model, "extraArgs"),
        changed: change($.model, "extraArgs"),
      }),
    Attached: ($, { state, text }) =>
      state === "sending"
        ? $.evolve({ uploading: (n) => n + 1, pasteNote: null })
        : state === "failed"
          ? $.evolve({
              uploading: Math.max(0, $.model.uploading - 1),
              pasteNote: `The file did not go: ${text}`,
            })
          : $.evolve({
              uploading: Math.max(0, $.model.uploading - 1),
              attachments: [
                ...$.model.attachments,
                ...text
                  .split("\n")
                  .filter((one) => one !== "" && !$.model.attachments.includes(one)),
              ],
            }),
    RemovedAttachment: ($, { path }) =>
      $.evolve({ attachments: $.model.attachments.filter((one) => one !== path) }),
    UpdatedPrefix: ($, { value }) =>
      $.evolve({ prefix: value, changed: change($.model, "prefix") }),
    UpdatedBranch: ($, { value }) => $.evolve({ branch: value.replace(/\s+/g, "-") }),
    UpdatedCommand: ($, { value }) => $.evolve({ command: value }),
    UpdatedName: ($, { value }) => $.evolve({ name: value }),
    PressedCreate: ($) => $.model,
    Submitted: ($) => {
      // A file still uploading has no path in the prompt yet: the agent would start without it.
      if ($.props.busy || $.model.uploading > 0) return $.model
      const { kind, projects } = $.props
      const model = $.model
      if (kind === "terminal") {
        const command = model.command.trim()
        // No folder: the server starts it in the home folder.
        const folder = model.folder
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
            browser: "",
            harness: "claude",
            model: "",
            effort: "",
            preset: "",
            planMode: false,
            archiveWhenFinished: false,
            autoTitle: null,
            named: true,
            extraArgs: "",
            attachments: [],
            openAfter: model.openAfter,
            updateBase: false,
          }),
        )
      }
      if (kind === "git" && model.project === "") {
        return $.evolve({ problem: "Pick a project for a Git agent, or start a Scratch one." }).run(
          HtmlCommand.focus(Picker, () => Component.noop),
        )
      }
      // Behind its upstream and able to fast-forward: Create waits for the person's answer.
      if (kind === "git" && behindOnly(model) !== null) {
        return $.evolve({ asking: true }).run(HtmlCommand.focus(UpdateButton, () => Component.noop))
      }
      // The draft stays until the agent starts (the App clears it then): a refused Create loses nothing.
      return $.emit(agentCreated(model, $.props, false))
    },
    ChoseUpdate: ($, { update }) => {
      if ($.props.busy || $.model.uploading > 0) return $.model
      return $.evolve({ asking: false }).emit(agentCreated($.model, $.props, update))
    },
  },
  // Each start with "Go to" off counts up `made`: a new key, so one Made for each.
  subscriptions: ({ props, model }) => [
    props.made > 0 &&
      Subscription.make("made", props.made, () => Stream.make(CreatorMessage.Made())),
    // Each edit restarts the pause; the prompt is saved once typing stops.
    model.draftLoaded &&
      model.prompt !== model.savedDraft &&
      Subscription.make("draft", model.edits, () =>
        Stream.fromEffect(Effect.sleep(draftPause)).pipe(
          Stream.map(() => CreatorMessage.PausedTyping()),
        ),
      ),
  ],
  view: (h, model) => {
    const { kind, projects, machines, profiles, opened } = h.props
    const git = kind === "git"
    const terminal = kind === "terminal"
    const choices = choicesOf(projects, model.filter)
    const title = promptTitle(model.prompt)
    const pictures = [
      ...new Set([...imagePaths(model.prompt), ...model.attachments.filter(isImagePath)]),
    ]
    const pictureHost = model.machine === (machines[0]?.name ?? "") ? "" : model.machine
    const pictureSrc = (path: string) =>
      `/api/file/raw?path=${encodeURIComponent(path)}${pictureHost === "" ? "" : `&host=${encodeURIComponent(pictureHost)}`}`
    const preview = git
      ? model.worktree
        ? branchOf(model, opened)
        : ""
      : terminal
        ? ""
        : generateName(title || "agent", suffixOf(opened))
    // A field: its label above it, as today's dialog lays them out.
    const row = (id: string, label: string, ...control: View.Children<any, never>) =>
      h.div
        .key(id)
        .class("creator-field flex min-w-0 flex-col gap-1")
        .children(
          h.label.class("text-12 text-muted").attr("for", h.id(id)).children(label),
          ...control,
        )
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
    const placed = terminal ? model.folder : model.project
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
            .value(model.picking ? model.filter : nameOf(projects, placed) || placed)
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
                "composer-list absolute top-full left-0 z-20 mt-1 w-full rounded-surface border border-faint bg-surface-deep py-1 shadow-float",
              )
              .id(h.id("projects"))
              .attr("role", "listbox")
              .children(
                choices.length === 0 && h.props.projectsLoaded === false
                  ? h.li
                      .class("composer-none px-3 py-2")
                      .children(Loading(h, "Loading the projects…"))
                  : choices.length === 0
                    ? h.li
                        .class("composer-none px-3 py-2 text-13 text-muted")
                        .children(
                          terminal
                            ? "No project matches; a /path works too."
                            : "No project matches.",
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
    const profileRow = row(
      "profile",
      "Model profile",
      h.select
        .id(h.id("profile"))
        .class(fieldClass())
        .on("change", ({ value }) => CreatorMessage.PickedProfile({ value }))
        .children(
          h.option
            .key("")
            .attr("value", "")
            .selected(model.profile === "")
            .children("None"),
          profiles.map((name) =>
            h.option
              .key(name)
              .attr("value", name)
              .selected(model.profile === name)
              .children(name),
          ),
        ),
      h.span
        .class("creator-hint text-12 text-muted")
        .children(
          model.profile === ""
            ? "Runs on your Claude Code subscription."
            : "Runs with that profile's models.",
        ),
    )
    const harnessRow = row(
      "harness",
      "AI agent",
      h.select
        .id(h.id("harness"))
        .class(fieldClass())
        .value(model.harness)
        .on("change", ({ value }) => CreatorMessage.PickedHarness({ value }))
        .children(
          h.option
            .key("claude")
            .attr("value", "claude")
            .selected(model.harness === "claude")
            .children("Claude Code"),
          h.option
            .key("omp")
            .attr("value", "omp")
            .selected(model.harness === "omp")
            .children("Oh My Pi"),
          h.option
            .key("claude-sdk")
            .attr("value", "claude-sdk")
            .selected(model.harness === "claude-sdk")
            .children("Claude (API credits)"),
        ),
      model.harness === "claude-sdk" &&
        h.p
          .class("creator-hint text-12 text-muted")
          .children("Billed to your plan's monthly API credits, on this machine."),
    )
    // An API-credits agent's models and efforts are Claude's; omp's come from its machine.
    const sdk = model.harness === "claude-sdk"
    const claude = model.harness === "claude"
    const modelChoices = sdk ? sdkModels : claude ? claudeModels : model.ompModels
    const effortChoices = sdk ? sdkEfforts : claude ? claudeEfforts : model.ompEfforts
    // Model reads like Thinking effort beside it: a select whose first choice is
    // "default" (no --model), then the agent's models, then Other… for any id.
    const otherValue = "__other__"
    const typed =
      model.otherModel || (model.ompModel !== "" && !modelChoices.includes(model.ompModel))
    // omp lists every model it can run on the machine, so its Model opens a
    // dialog over that catalog; Claude's few aliases stay a select.
    const ompModelRow = row(
      "ompModel",
      "Model",
      !sdk &&
        !claude &&
        OmpModelPicker(h, {
          key: "omp-model",
          props: {
            id: h.id("ompModel"),
            machine: model.machine === (machines[0]?.name ?? "") ? "" : model.machine,
            value: model.ompModel,
            configured: model.ompModels,
            aliases: model.ompAliases,
          },
          onEmit: {
            Chose: ({ value }) => CreatorMessage.PickedModel({ value, other: false }),
          },
        }),
      (sdk || claude) &&
        h.select
          .id(h.id("ompModel"))
          .class(fieldClass())
          .value(typed ? otherValue : model.ompModel)
          .on("change", ({ value }) =>
            CreatorMessage.PickedModel({
              value: value === otherValue ? "" : value,
              other: value === otherValue,
            }),
          )
          .children(
            h.option
              .key("")
              .attr("value", "")
              .selected(!typed && model.ompModel === "")
              .children("default"),
            modelChoices.map((one) =>
              h.option
                .key(one)
                .attr("value", one)
                .selected(!typed && model.ompModel === one)
                .children(one),
            ),
            h.option.key(otherValue).attr("value", otherValue).selected(typed).children("Other…"),
          ),
      (sdk || claude) &&
        typed &&
        h.input
          .id(h.id("ompModelOther"))
          .class(fieldClass("creator-model-other mt-2 font-mono"))
          .attr("aria-label", "Model id")
          .attr("spellcheck", "false")
          .attr("autocomplete", "off")
          .attr("placeholder", sdk || claude ? "a model id, such as claude-opus-5-5" : "a model id")
          .value(model.ompModel)
          .on("input", ({ value }) => CreatorMessage.UpdatedOmpModel({ value })),
    )
    const ompEffortRow = row(
      "ompEffort",
      "Thinking effort",
      h.select
        .id(h.id("ompEffort"))
        .class(fieldClass())
        .value(model.ompEffort)
        .on("change", ({ value }) => CreatorMessage.PickedOmpEffort({ value }))
        .children(
          h.option
            .key("")
            .attr("value", "")
            .selected(model.ompEffort === "")
            .children("default"),
          effortChoices.map((one) =>
            h.option
              .key(one)
              .attr("value", one)
              .selected(model.ompEffort === one)
              .children(one),
          ),
        ),
    )
    // omp's model presets on the picked machine: a whole role setup (default,
    // slow, task, …) plus its thinking level, for this agent's run only. Shown
    // for omp alone, and only where that machine's omp defines some.
    const presetRow =
      model.harness === "omp" &&
      model.ompPresets.length > 0 &&
      row(
        "ompPreset",
        "Model preset",
        h.select
          .id(h.id("ompPreset"))
          .class(fieldClass())
          .value(model.ompPreset)
          .on("change", ({ value }) => CreatorMessage.PickedOmpPreset({ value }))
          .children(
            h.option
              .key("")
              .attr("value", "")
              .selected(model.ompPreset === "")
              .children("None (omp default)"),
            model.ompPresets.map((one) =>
              h.option
                .key(one)
                .attr("value", one)
                .selected(model.ompPreset === one)
                .children(one),
            ),
          ),
        model.ompPreset !== "" &&
          (model.ompModel.trim() !== "" || model.ompEffort !== "") &&
          h.p
            .class("creator-hint mt-1 text-12 text-muted")
            .children(
              "The model and effort above still win for the main session; every other role follows the preset.",
            ),
      )
    // On a phone the repository rides in the sheet's foot, always in sight above the
    // keyboard, and the machine takes its place in the body: `foot` is that copy.
    const repositoryPicker = (foot: boolean) =>
      PickerField(h, {
        key: foot ? "repository-foot" : "repository",
        props: {
          label: "Repository",
          id: h.id(foot ? "project-foot" : "project"),
          value: model.project,
          placeholder: "Select a repository…",
          items: projects
            .filter((project) => project.name !== "~")
            .map((project) => ({ value: project.path, label: project.name })),
          custom: false,
          disabled: false,
        },
        onEmit: { Chose: ({ value }) => CreatorMessage.PickedProject({ path: value }) },
      })
    const repositoryRow = h.div
      .key("project-row")
      .class("min-w-0 max-md:hidden")
      .children(
        row(
          "project",
          "Repository",
          repositoryPicker(false),
          model.problem !== null &&
            h.p
              .class("creator-problem text-12 text-bad")
              .attr("role", "alert")
              .children(model.problem),
        ),
      )
    // What the worktree starts from: the project's branches, the one it is on marked;
    // any ref may be typed (a remote branch is fetched first). Empty is the repository's HEAD.
    const baseRow = row(
      "base",
      "Base branch",
      PickerField(h, {
        key: "base",
        props: {
          label: "Base branch",
          id: h.id("base"),
          value: model.base,
          placeholder: model.current || "HEAD",
          items: model.branches.map((name) => ({
            value: name,
            label: name,
            ...(name === model.current ? { note: "current" } : {}),
          })),
          custom: true,
          disabled: model.project === "",
        },
        onEmit: { Chose: ({ value }) => CreatorMessage.PickedBase({ value }) },
      }),
    )
    // The start's local branch is behind its upstream: say so, and offer to bring it up to
    // date with the Create. Create pressed, it waits here for one of the two.
    const status = statusNow(model)
    const plural = (n: number) => `${n} commit${n === 1 ? "" : "s"}`
    const behindNote =
      status !== null &&
      status.behind > 0 &&
      h.div
        .key("behind")
        .class("creator-behind flex flex-wrap items-center gap-x-3 gap-y-2 text-12 text-warn")
        .attr("role", model.asking ? "alert" : undefined)
        .children(
          h.p
            .class("min-w-0 flex-1 max-md:basis-full")
            .children(
              status.ahead > 0
                ? `${status.branch} has diverged from ${status.upstream}: ${plural(status.behind)} behind, ${plural(status.ahead)} ahead. It starts from the local ${status.branch}.`
                : `${status.branch} is ${plural(status.behind)} behind ${status.upstream}.`,
            ),
          status.ahead === 0 &&
            h.div.class("flex flex-wrap gap-2").children(
              Button(h, {
                kind: model.asking ? "primary" : "secondary",
                label: `Update ${status.branch} and create`,
              })
                .ref(UpdateButton)
                .disabled(h.props.busy)
                .on("click", CreatorMessage.ChoseUpdate({ update: true })),
              Button(h, {
                kind: "quiet",
                label: "Create anyway",
              })
                .disabled(h.props.busy)
                .on("click", CreatorMessage.ChoseUpdate({ update: false })),
            ),
        )
    // Advanced, as today's lasso has it: the model profile (Claude Code's environment),
    // the worktree and its branch, and the browser, for a scratch agent too.
    const advanced =
      model.advanced &&
      h.div
        .class(
          "creator-advanced grid grid-cols-2 gap-3 border-l border-line pl-3 max-md:grid-cols-1",
        )
        .children(
          // Plan mode: claude's --permission-mode plan, omp's plan overlay.
          !sdk &&
            h.div.class("col-span-2 max-md:col-span-1").children(
              Switch(h, {
                on: model.planMode,
                label: "Start in plan mode",
                message: CreatorMessage.ToggledPlanMode(),
              }),
            ),
          // Off keeps the prompt with the agent's own models: no titling model reads it.
          h.div.class("col-span-2 max-md:col-span-1").children(
            Switch(h, {
              on: model.autoTitle,
              label: "Auto-title from the prompt",
              hint: "Sends the prompt to the titling model. Off names the agent from the prompt's first line.",
              message: CreatorMessage.ToggledAutoTitle(),
            }),
          ),
          !sdk &&
            h.div.class("col-span-2 max-md:col-span-1").children(
              row(
                "extraArgs",
                "Extra CLI args",
                h.input
                  .id(h.id("extraArgs"))
                  .class(fieldClass("mono font-mono"))
                  .attr("spellcheck", "false")
                  .attr("autocomplete", "off")
                  .attr("placeholder", "appended to the launch command")
                  .value(model.extraArgs)
                  .on("input", ({ value }) => CreatorMessage.UpdatedExtraArgs({ value })),
              ),
            ),
          git &&
            h.div.class("col-span-2 max-md:col-span-1").children(
              Switch(h, {
                on: model.worktree,
                label: "In a new worktree, on a new branch",
                message: CreatorMessage.ToggledWorktree({ on: !model.worktree }),
              }),
            ),
          git &&
            model.worktree &&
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
            row(
              "branch",
              "Branch name",
              h.input
                .id(h.id("branch"))
                .class(fieldClass("mono font-mono"))
                .attr("placeholder", generateName(title || "agent", suffixOf(opened)))
                .attr("spellcheck", "false")
                .value(model.branch)
                .on("input", ({ value }) => CreatorMessage.UpdatedBranch({ value })),
            ),
          git &&
            preview !== "" &&
            h.p
              .class("creator-preview col-span-2 text-12 text-muted max-md:col-span-1")
              .children(
                "Branch ",
                h.span.class("mono font-mono text-strong wrap-anywhere").children(preview),
              ),
          h.div.class("col-span-2 max-md:col-span-1").children(
            row(
              "attach",
              "Attachments",
              h.input
                .id(h.id("attach"))
                .class(fieldClass("cursor-pointer py-1 text-muted"))
                .attr("type", "file")
                .attr("multiple", "")
                .onMount(
                  AttachPicker({
                    machine:
                      model.machine === (h.props.machines[0]?.name ?? "") ? "" : model.machine,
                  }).pipe(Mount.map((done) => CreatorMessage.Attached(done))),
                ),
            ),
          ),
          claude && h.div.class("col-span-2 max-md:col-span-1").children(profileRow),
        )

    const grid = (...cells: View.Children<any, never>) =>
      h.div
        .class("creator-grid grid grid-cols-2 gap-x-4 gap-y-3 max-md:grid-cols-1")
        .children(...cells)
    // The dialog opens on its first field: a terminal's command, an agent's prompt.
    const body = (dialog: DialogParts): ReadonlyArray<View.Input<any, never>> =>
      terminal
        ? [
            row(
              "command",
              "Command",
              dialog
                .initialFocus(h.input)
                .id(h.id("command"))
                .ref(CommandField)
                // Switching to Terminal in an open dialog (⌘I, its tab) lands here too.
                .onMount(FocusAndSelect())
                .class(fieldClass("mono font-mono"))
                .attr("spellcheck", "false")
                .attr("autocomplete", "off")
                .attr(
                  "placeholder",
                  "bun test --watch, htop, ssh laptop; empty for the login shell",
                )
                .value(model.command)
                .on("input", ({ value }) => CreatorMessage.UpdatedCommand({ value })),
            ),
            grid(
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
            ),
          ]
        : [
            row(
              "prompt",
              "Prompt (optional)",
              dialog
                .initialFocus(h.textarea)
                .id(h.id("prompt"))
                .ref(Prompt)
                .class(areaClass("creator-prompt resize-y"))
                .attr("rows", "5")
                .attr("placeholder", PROMPT_PLACEHOLDERS[opened % PROMPT_PLACEHOLDERS.length] ?? "")
                .value(model.prompt)
                .on("input", ({ value }) => CreatorMessage.UpdatedPrompt({ value }))
                .onMount(
                  PromptPaste({
                    machine:
                      model.machine === (h.props.machines[0]?.name ?? "") ? "" : model.machine,
                  }).pipe(Mount.map((pasted) => CreatorMessage.PastedFile(pasted))),
                ),
            ),
            // A paste of a photo can take a while on a phone: the spinner says it started.
            model.uploading > 0 &&
              Loading(
                h,
                model.uploading === 1
                  ? "Uploading the file…"
                  : `Uploading ${model.uploading} files…`,
                { hook: "creator-paste" },
              ),
            model.pasteNote !== null &&
              h.p
                .class("creator-paste text-12 text-bad")
                .attr("role", "alert")
                .children(model.pasteNote),
            // The pictures it will see, as today's lasso shows them: each image the
            // prompt names or that is attached, read from the agent's machine,
            // opening full size in a tab of its own.
            pictures.length > 0 &&
              h.ul
                .class("creator-images flex flex-wrap gap-2")
                .attr("aria-label", "Images")
                .children(
                  pictures.map((path) =>
                    h.li.key(path).children(
                      h.a
                        .class(
                          "creator-image block rounded-input border border-line p-1 hover:border-input-hover focus-visible:outline-2 focus-visible:outline-accent",
                        )
                        .attr("href", pictureSrc(path))
                        .attr("target", "_blank")
                        .attr("rel", "noreferrer")
                        .attr("title", path)
                        .children(
                          h.img
                            .class("thumb block object-contain")
                            .attr("src", pictureSrc(path))
                            .attr("alt", path.split("/").at(-1) ?? path)
                            .attr("loading", "lazy")
                            .attr("decoding", "async"),
                        ),
                    ),
                  ),
                ),
            // The files it is handed, each removable; named to it after the prompt.
            model.attachments.length > 0 &&
              h.ul
                .class("creator-attachments flex flex-wrap gap-2")
                .attr("aria-label", "Attachments")
                .children(
                  model.attachments.map((path) =>
                    h.li
                      .key(path)
                      .class(
                        "inline-flex min-w-0 max-w-full items-center gap-1 rounded-chip border border-line px-2 font-mono text-12 text-ink",
                      )
                      .children(
                        h.span
                          .class("min-w-0 truncate-1")
                          .attr("title", path)
                          .children(path.split("/").at(-1) ?? path),
                        Button(h, {
                          kind: "icon",
                          icon: "close",
                          ariaLabel: `Remove ${path.split("/").at(-1) ?? path}`,
                        }).on("click", CreatorMessage.RemovedAttachment({ path })),
                      ),
                  ),
                ),
            git ? grid(repositoryRow, baseRow) : false,
            // The phone's machine, in the body: the foot holds the repository there.
            h.div.key("machine-body").class("min-w-0 md:hidden").children(machineRow),
            git && behindNote,
            !git &&
              model.problem !== null &&
              h.p
                .class("creator-problem text-12 text-bad")
                .attr("role", "alert")
                .children(model.problem),
            h.div
              .class("creator-agent-row grid grid-cols-3 gap-x-4 gap-y-3 max-md:grid-cols-1")
              .children(harnessRow, ompModelRow, ompEffortRow),
            presetRow &&
              h.div
                .class("creator-preset-row grid grid-cols-3 gap-x-4 max-md:grid-cols-1")
                .children(presetRow),
            advanced,
          ]
    const segment = (selected: boolean) =>
      cx(
        "creator-kind inline-flex min-w-0 cursor-pointer items-center gap-2 px-3 text-12 font-medium not-first:border-l not-first:border-faint",
        selected ? "creator-kind-on bg-here text-strong" : "text-muted hover:text-strong",
      )
    return Modal(h, {
      key: "creator",
      open: h.props.open,
      onClose: CreatorMessage.Cancelled(),
      place: "sheet",
      popupClass: cx(
        "creator @container/panel flex w-full max-w-narrow flex-col p-0 md:overflow-visible",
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
            { preventDefault: true },
          )
          .children(
            h.header
              .class("creator-head flex flex-none items-start gap-3 border-b border-line px-4 py-3")
              .children(
                dialog
                  .title(
                    // As wide as the close button's side, so the kinds between them sit centred.
                    h.h2.class(
                      "creator-title flex h-control min-w-0 flex-1 items-center text-16 font-medium text-strong",
                    ),
                  )
                  .children("New"),
                // One choice: a Git agent, a scratch agent, or a terminal.
                KindToggle(h, {
                  key: "kind",
                  props: {
                    value: [terminal ? "terminal" : kind],
                    items: [{ value: "git" }, { value: "scratch" }, { value: "terminal" }],
                  },
                  onEmit: ({ value }) =>
                    value[0] === "git" || value[0] === "scratch" || value[0] === "terminal"
                      ? CreatorMessage.ClickedKind({ kind: value[0] })
                      : undefined,
                  view: (toggle) =>
                    toggle
                      .root(
                        h.div.class(
                          "creator-kinds flex h-control flex-none overflow-hidden rounded-control border border-faint",
                        ),
                      )
                      .attr("aria-label", "Kind")
                      .children(
                        toggle
                          .item({
                            element: h.button.class(segment(!terminal && git)),
                            value: "git",
                          })
                          .children("Git agent", h.kbd.class("max-md:hidden").children("⌘O")),
                        toggle
                          .item({
                            element: h.button.class(segment(!terminal && !git)),
                            value: "scratch",
                          })
                          .children("Scratch agent", h.kbd.class("max-md:hidden").children("⌘⇧O")),
                        toggle
                          .item({
                            element: h.button.class(segment(terminal)),
                            value: "terminal",
                          })
                          .children("Terminal", h.kbd.class("max-md:hidden").children("⌘I")),
                      ),
                }),
                h.div.class("creator-close flex min-w-0 flex-1 justify-end").children(
                  dialog
                    .close(h.button.class(buttonClass("icon")))
                    .attr("aria-label", "Close")
                    .children(Icon(h, "close")),
                ),
              ),
            h.div
              .class(
                "creator-body flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 md:overflow-visible",
              )
              .children(
                ...(body(dialog) as ReadonlyArray<View.Input<typeof CreatorMessage.Type, never>>),
              ),
            h.footer
              .class(
                "creator-foot sheet-foot flex flex-none flex-wrap items-center gap-3 border-t border-line px-4 py-3",
              )
              .children(
                // Why the server refused the last Create, beside the button that was pressed.
                h.props.refused !== null &&
                  h.p
                    .class("creator-refused basis-full text-12 text-bad")
                    .attr("role", "alert")
                    .children(`Could not start it: ${h.props.refused}`),
                // As today's lasso: the machine beside Advanced, Create on the right.
                // On a phone, the repository in its place (a scratch agent has none).
                git &&
                  h.div
                    .key("repository-foot")
                    .class("creator-repository-foot w-full min-w-0 md:hidden")
                    .children(repositoryPicker(true)),
                !terminal &&
                  h.select
                    .id(h.id("machine-foot"))
                    // Its own width beside Advanced; on a phone it is in the body instead.
                    .class(
                      fieldClass("creator-machine max-w-field").replace(" w-full ", " w-auto "),
                      "max-md:hidden",
                    )
                    .attr("aria-label", "Machine")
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
                !terminal &&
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
                h.div.class("ml-auto flex flex-wrap items-center justify-end gap-3").children(
                  // archive_self is the lasso mod's: Claude Code agents on this machine.
                  !terminal &&
                    archivable(model, machines) &&
                    Switch(h, {
                      on: model.archiveWhenFinished,
                      label: "Archive when finished",
                      message: CreatorMessage.ToggledArchiveWhenFinished(),
                    }),
                  // ⌘Enter still creates; the switch says whether lasso goes to it.
                  Switch(h, {
                    on: model.openAfter,
                    label: terminal ? "Go to terminal" : "Go to agent",
                    message: CreatorMessage.ToggledOpenAfter(),
                  }),
                  // On a phone the keyboard is up while the prompt has focus. A press that took
                  // focus off it would close the keyboard and move the button out from under
                  // the finger, so the click would miss: the press keeps focus where it is.
                  Button(h, {
                    kind: "primary",
                    label: h.props.busy
                      ? terminal
                        ? "Opening…"
                        : "Creating…"
                      : model.uploading > 0
                        ? "Uploading…"
                        : terminal
                          ? "Open terminal"
                          : "Create agent",
                    type: "submit",
                    pending: h.props.busy || model.uploading > 0,
                  }).on("mousedown", () => CreatorMessage.PressedCreate(), {
                    preventDefault: true,
                  }),
                ),
              ),
          ) as unknown as View.Content<typeof CreatorMessage.Type, never>,
    })
  },
})
