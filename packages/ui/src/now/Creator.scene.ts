import { Component } from "@effect/ui"
import { HtmlCommand } from "@effect/ui/html"
import { Dialog } from "@effect/ui-kit"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Picker as PickerField, PickerEvents } from "../ui/Picker.ts"
import {
  Creator,
  CreatorEvents,
  CreatorMessage,
  LoadAgentDefaults,
  LoadBranches,
  LoadBranchStatus,
  LoadBrowsers,
  LoadDraft,
  LoadHarnesses,
  SaveDraft,
  AttachPicker,
  PromptPaste,
} from "./Creator.ts"
import { ModelPicker, ModelPickerEvents } from "../ui/ModelPicker.ts"
import { FocusAndSelect } from "../ui/HeaderBar.ts"

const projects = [
  { name: "lasso", path: "/w/lasso" },
  { name: "api", path: "/w/api" },
]
const props = {
  open: true,
  kind: "git" as const,
  preset: "",
  lastKind: true,
  projects,
  machines: [
    { name: "devbox", label: "devbox (this machine)", ready: true },
    { name: "laptop", label: "laptop", ready: true },
  ],
  profiles: { cyber: { gateway: true, session: [], subagent: [], fast: [] } },
  providers: [
    {
      name: "codex",
      api: "codex" as const,
      baseUrl: "",
      key: "",
      models: [{ id: "gpt-6.3-astra" }],
    },
  ],
  opened: 1,
  refused: null,
  busy: false,
  made: 0,
}
const defaults = {
  kind: "git" as const,
  project: "/w/lasso",
  machine: "devbox",
  // A profile a stored default once held: the dialog ignores it and opens on None.
  profile: "cyber",
  projects: {
    "/w/lasso": { base: "origin/main", prefix: "you" },
    "/w/api": { prefix: "api" },
  },
}

const open = () => HtmlScene.make(Creator, props)

/**
 * Settles each focus move the dialog makes, as the browser would, and answers
 * its branch reads: the start's branch is main, `behind` its upstream.
 */
const settled = <
  S extends {
    pending: ReadonlyArray<{ command: { name: string; args?: unknown } }>
    resolve: Function
  },
>(
  s: S,
  behind = 0,
) => {
  for (;;) {
    const run = s.pending.find(
      (one) =>
        one.command.name === HtmlCommand.Focus.name ||
        one.command.name === LoadBranches.name ||
        one.command.name === LoadBranchStatus.name ||
        one.command.name === LoadBrowsers.name ||
        one.command.name === LoadDraft.name ||
        one.command.name === SaveDraft.name ||
        one.command.name === LoadHarnesses.name,
    )
    if (run === undefined) {
      // The prompt's paste handler runs while the prompt is shown: acknowledge it.
      for (const machine of ["", "laptop"]) {
        try {
          ;(s as unknown as { expectMount: (mount: unknown) => void }).expectMount(
            PromptPaste({ machine }),
          )
        } catch {
          // Not on screen, or on the other machine.
        }
      }
      return s
    }
    if (run.command.name === HtmlCommand.Focus.name) s.resolve(HtmlCommand.Focus, { found: true })
    else if (run.command.name === LoadBrowsers.name)
      s.resolve(LoadBrowsers, CreatorMessage.LoadedBrowsers({ browsers: [] }))
    else if (run.command.name === LoadDraft.name)
      s.resolve(LoadDraft, CreatorMessage.LoadedDraft({ draft: "" }))
    else if (run.command.name === SaveDraft.name) s.resolve(SaveDraft, Component.noop)
    else if (run.command.name === LoadBranchStatus.name) {
      const { project, base } = run.command.args as { project: string; base: string }
      s.resolve(
        LoadBranchStatus,
        CreatorMessage.LoadedBranchStatus({
          project,
          base,
          branch: "main",
          upstream: "origin/main",
          behind,
          ahead: 0,
        }),
      )
    } else if (run.command.name === LoadHarnesses.name) {
      const { machine } = run.command.args as { machine: string }
      s.resolve(
        LoadHarnesses,
        CreatorMessage.LoadedHarnesses({
          machine,
          models: ["@slow", "openai-codex/gpt-5.6-sol"],
          aliases: { "@slow": "anthropic/claude-opus-5-5" },
          efforts: ["off", "low", "high", "auto"],
          presets: ["cyber", "plain"],
        }),
      )
    } else {
      const { project } = run.command.args as { project: string }
      s.resolve(
        LoadBranches,
        CreatorMessage.LoadedBranches({
          project,
          current: "main",
          branches: ["main", "origin/main"],
        }),
      )
    }
  }
}

const field = (name: string) => HtmlLocator.role("textbox", { name })

describe("separate creation forms", () => {
  it.effect("switching between Terminal and Scratch keeps their machine selections separate", () =>
    Effect.gen(function* () {
      const terminal = { ...props, kind: "terminal" as const, lastKind: false }
      const scratch = { ...props, kind: "scratch" as const, lastKind: false }
      const s = yield* HtmlScene.make(Creator, terminal)
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, machine: "laptop" } }),
        ),
      )
      s.expectMount(FocusAndSelect())
      const machine = HtmlLocator.role("combobox", { name: "Machine" })
      s.expect(machine).toHaveValue("devbox")
      settled(s.props(scratch))
      s.click(HtmlLocator.role("button", { name: "Advanced" })).expectMount(
        AttachPicker({ machine: "laptop" }),
      )
      s.expect(machine).toHaveValue("laptop")
      settled(s.props(terminal))
      s.expectMount(FocusAndSelect())
      s.expect(machine).toHaveValue("devbox")
    }),
  )

  it.effect("an old terminal default cannot redirect New agent", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, kind: "terminal" } }),
        ),
      )
      s.expect(field("Prompt (optional)")).toExist()
      s.expect(field("Command")).toBeAbsent()
      s.expect(Locator.text("Terminal")).toBeAbsent()
    }),
  )

  it.effect("New terminal has no agent choices and keeps the requested folder", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Creator, {
        ...props,
        kind: "terminal",
        lastKind: false,
        preset: "/w/api",
      })
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(field("Command")).toExist()
      s.expect(field("Prompt (optional)")).toBeAbsent()
      s.expect(Locator.text("Scratch")).toBeAbsent()
      s.expect(HtmlLocator.role("button", { name: "Open terminal" })).toExist()
      s.expect(HtmlLocator.role("combobox", { name: "Folder" })).toHaveValue("api")
      s.expectMount(FocusAndSelect())
    }),
  )
})

describe("the new-agent dialog", () => {
  it.effect("a remote Git launch needs an explicit choice to use the existing checkout", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, machine: "laptop" } }),
        ),
      )
      const create = HtmlLocator.role("button", { name: "Create agent" })
      s.expect(create).toBeDisabled()
      s.expect(Locator.text("Worktrees are local only")).toExist()
      s.click(HtmlLocator.role("button", { name: "Advanced" })).expectMount(
        AttachPicker({ machine: "laptop" }),
      )
      settled(s.click(HtmlLocator.role("switch", { name: /new worktree/ })))
      s.expect(create).toBeDisabled(false)
      s.expect(HtmlLocator.role("switch", { name: "Archive when finished" })).toBeAbsent()
    }),
  )

  it.effect("an offline default needs an explicit override, which closing does not save", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Creator, {
        ...props,
        machines: props.machines.map((one) => ({ ...one, ready: one.name !== "laptop" })),
      })
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, machine: "laptop" } }),
        ),
      )
      const machine = HtmlLocator.role("combobox", { name: "Machine" })
      const create = HtmlLocator.role("button", { name: "Create agent" })
      s.expect(machine).toBeAbsent()
      s.expect(Locator.text("laptop is unavailable")).toExist()
      s.expect(create).toBeDisabled()
      s.click(HtmlLocator.role("button", { name: "Advanced" })).expectMount(
        AttachPicker({ machine: "laptop" }),
      )
      settled(s.change(machine, "devbox"))
      s.expectMount(AttachPicker({ machine: "" }))
      s.expect(create).toBeDisabled(false)
      s.expect(HtmlLocator.role("switch", { name: "Archive when finished" })).toExist()
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      s.emitted(CreatorEvents.Closed())
    }),
  )

  it.effect(
    "a base behind its upstream holds Create until it is updated with it or kept as it is",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        const local = { ...defaults, projects: { "/w/lasso": { prefix: "you" } } }
        settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults: local })), 2)
        // Said as soon as it is known, with the offer to bring it up to date.
        s.expect(HtmlLocator.role("button", { name: "Update main and create" })).toExist()
        s.expect(HtmlLocator.role("alert")).toHaveCount(0)
        s.type(field("Prompt (optional)"), "Say hi")
        // Create asks first: nothing goes until one of the two is picked.
        settled(s.click(HtmlLocator.role("button", { name: "Create agent" })), 2)
        s.expect(HtmlLocator.role("alert")).toHaveText(/main is 2 commits behind/)
        const made = (updateBase: boolean) =>
          CreatorEvents.Created({
            kind: "git",
            title: "Say hi",
            prompt: "Say hi",
            project: "lasso",
            cwd: "/w/lasso",
            branch: "you/say-hi-0001",
            base: "",
            worktree: true,
            machine: "devbox",
            profile: "",
            command: "",
            prefix: "you",
            pickedProfile: "",
            browser: "",
            harness: "claude",
            model: "",
            effort: "",
            preset: "",
            planMode: false,
            archiveWhenFinished: false,
            autoTitle: null,
            named: false,
            extraArgs: "",
            attachments: [],
            openAfter: true,
            updateBase,
          })
        s.click(HtmlLocator.role("button", { name: "Update main and create" }))
        s.emitted(made(true))
        s.click(HtmlLocator.role("button", { name: "Create anyway" }))
        s.emitted(made(false))
      }),
  )

  it.effect("with Go to off it stays for the next one: the same picks, a fresh prompt", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(HtmlLocator.role("switch", { name: "Go to agent" })).toBeChecked()
      s.click(HtmlLocator.role("switch", { name: "Go to agent" }))
      s.type(field("Prompt (optional)"), "Say hi")
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "Say hi",
          project: "lasso",
          cwd: "/w/lasso",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          browser: "",
          harness: "claude",
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: false,
          updateBase: false,
        }),
      )
      // It started: the App counts it up and moves the names' suffix on.
      s.props({ ...props, made: 1, opened: 2 })
      const made = s.subscriptions.find((key) => key.startsWith("made"))!
      settled(s.subscription(made, CreatorMessage.Made()))
      s.expect(field("Prompt (optional)")).toHaveValue("")
      s.expect(HtmlLocator.role("switch", { name: "Go to agent" })).toBeChecked(false)
      // The next one goes to the same project and machine, its name on the new suffix.
      s.type(field("Prompt (optional)"), "Say bye")
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say bye",
          prompt: "Say bye",
          project: "lasso",
          cwd: "/w/lasso",
          branch: "you/say-bye-0002",
          base: "origin/main",
          worktree: true,
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          browser: "",
          harness: "claude",
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: false,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("an omp agent takes its model and thinking level in place of a profile", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({
            defaults: { ...defaults, harness: "omp", ompModel: "@slow", ompEffort: "high" },
          }),
        ),
      )
      s.expect(HtmlLocator.role("combobox", { name: "AI agent" })).toHaveValue("omp")
      s.childEmit(ModelPicker, "omp", ModelPickerEvents.Chose({ value: "@slow" }))
      // The model and effort hold for this opening only: never kept as lasso's defaults.
      s.expect(HtmlLocator.role("combobox", { name: "Thinking effort" })).toHaveValue("high")
      // No model profile for omp: it brings its own providers.
      s.expect(HtmlLocator.role("combobox", { name: "Model profile" })).toBeAbsent()
      s.change(HtmlLocator.role("combobox", { name: "Thinking effort" }), "auto")
      // omp's presets on that machine, none picked until one is chosen.
      s.expect(HtmlLocator.role("combobox", { name: "Model preset" })).toHaveValue("")
      s.change(HtmlLocator.role("combobox", { name: "Model preset" }), "cyber")
      s.expect(HtmlLocator.role("combobox", { name: "Model preset" })).toHaveValue("cyber")
      s.type(field("Prompt (optional)"), "Say hi")
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "Say hi",
          project: "lasso",
          cwd: "/w/lasso",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          browser: "",
          harness: "omp",
          model: "@slow",
          effort: "auto",
          preset: "cyber",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("Claude Code takes its model and thinking effort too, starting on the defaults", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({
            defaults: { ...defaults, claudeModel: "opus", claudeEffort: "high" },
          }),
        ),
      )
      s.expect(HtmlLocator.role("combobox", { name: "AI agent" })).toHaveValue("claude")
      // Presets are omp's: Claude Code has none to offer.
      s.expect(HtmlLocator.role("combobox", { name: "Model preset" })).toBeAbsent()
      s.change(HtmlLocator.role("combobox", { name: "Thinking effort" }), "xhigh")
      s.type(field("Prompt (optional)"), "Say hi")
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "Say hi",
          project: "lasso",
          cwd: "/w/lasso",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          browser: "",
          harness: "claude",
          model: "opus",
          effort: "xhigh",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("a gateway pick starts Claude Code on that model without a named profile", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, machine: "devbox" } }),
        ),
      )
      s.childEmit(ModelPicker, "claude", ModelPickerEvents.Chose({ value: "codex/gpt-6.3-astra" }))
      s.expect(Locator.text("Claude.ai connectors won’t load")).toExist()
      s.type(field("Prompt (optional)"), "Say hi")
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "Say hi",
          project: "lasso",
          cwd: "/w/lasso",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          browser: "",
          harness: "claude",
          model: "codex/gpt-6.3-astra",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("starts on lasso's default project, with that project's own base", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.type(field("Prompt (optional)"), "Fix login")
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Fix login",
          prompt: "Fix login",
          project: "lasso",
          cwd: "/w/lasso",
          branch: "you/fix-login-0001",
          base: "origin/main",
          worktree: true,
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          browser: "",
          harness: "claude",
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect(
    "a default kind other than the one it opened on is asked for, when it opened on the last",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, kind: "scratch" } }),
        ).emitted(CreatorEvents.ChoseKind({ kind: "scratch" }))
        settled(s)
      }),
  )

  it.effect("picking another repository brings its own base and prefix; Create carries them", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.childEmit(PickerField, "repository", PickerEvents.Chose({ value: "/w/api" }))
      settled(s)
      s.click(HtmlLocator.role("button", { name: "Advanced" })).expectMount(
        AttachPicker({ machine: "" }),
      )
      s.expect(field("Branch prefix")).toHaveValue("api")
      settled(s.childEmit(PickerField, "base", PickerEvents.Chose({ value: "origin/release-2" })))
      s.type(field("Prompt (optional)"), "Fix login")
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Fix login",
          prompt: "Fix login",
          project: "api",
          cwd: "/w/api",
          branch: "api/fix-login-0001",
          base: "origin/release-2",
          worktree: true,
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "api",
          pickedProfile: "",
          browser: "",
          harness: "claude",
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect(
    "Advanced as today's lasso: plan mode, auto-title, extra flags and attachments ride the Create",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        settled(
          s.resolve(
            LoadAgentDefaults,
            CreatorMessage.LoadedDefaults({ defaults: { ...defaults, extraArgs: "--verbose" } }),
          ),
        )
        s.click(HtmlLocator.role("button", { name: /Advanced/ })).expectMount(
          AttachPicker({ machine: "" }),
        )
        s.expect(field("Extra CLI args")).toHaveValue("--verbose")
        s.click(HtmlLocator.role("switch", { name: "Start in plan mode" }))
        s.click(HtmlLocator.role("switch", { name: /Auto-title from the prompt/ }))
        s.mounted(AttachPicker, { state: "landed", text: "/u/a.png\n/u/b.txt" })
        s.expect(HtmlLocator.role("list", { name: "Attachments" })).toHaveText(/a\.png.*b\.txt/s)
        s.click(HtmlLocator.role("button", { name: "Remove b.txt" }))
        s.type(field("Prompt (optional)"), "Look")
        s.click(HtmlLocator.role("button", { name: "Create agent" }))
        s.emitted(
          CreatorEvents.Created({
            kind: "git",
            title: "Look",
            prompt: "Look",
            project: "lasso",
            cwd: "/w/lasso",
            branch: "you/look-0001",
            base: "origin/main",
            worktree: true,
            machine: "devbox",
            profile: "",
            command: "",
            prefix: "you",
            pickedProfile: "",
            browser: "",
            harness: "claude",
            model: "",
            effort: "",
            preset: "",
            planMode: true,
            archiveWhenFinished: false,
            autoTitle: false,
            named: true,
            extraArgs: "--verbose",
            attachments: ["/u/a.png"],
            openAfter: true,
            updateBase: false,
          }),
        )
      }),
  )

  it.effect("the model profile is None unless one was picked: the person's own Claude Code", () =>
    Effect.gen(function* () {
      const s = yield* open()
      const { profile: _, ...noProfile } = defaults
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults: noProfile })))
      // The profile is under Advanced, as today's lasso has it; the row holds the model and effort.
      s.expect(HtmlLocator.role("combobox", { name: "Model profile" })).toBeAbsent()
      s.expect(HtmlLocator.role("combobox", { name: "Thinking effort" })).toExist()
      s.click(HtmlLocator.role("button", { name: /Advanced/ })).expectMount(
        AttachPicker({ machine: "" }),
      )
      s.expect(HtmlLocator.role("option", { name: "None" })).toExist()
      s.expect(Locator.text("Runs on your Claude Code subscription.")).toExist()
    }),
  )
})

describe("the prompt's paste", () => {
  it.effect("a pasted file's path goes on its own line where the paste landed", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.type(HtmlLocator.role("textbox", { name: "Prompt (optional)" }), "look at this please")
      s.mounted(PromptPaste, { state: "sending", text: "", start: 8, end: 8 })
        .expect(HtmlLocator.role("status"))
        .toHaveText("Uploading the file…")
      // Create waits for it: the path is not in the prompt yet.
      s.expect(HtmlLocator.role("button", { name: "Uploading…" })).toExist()
      s.mounted(PromptPaste, {
        state: "landed",
        text: "/home/you/.lasso/uploads/dropped-files/clipboard-x.png",
        start: 8,
        end: 8,
      })
        .expect(HtmlLocator.role("textbox", { name: "Prompt (optional)" }))
        .toHaveValue(
          "look at \n/home/you/.lasso/uploads/dropped-files/clipboard-x.png\nthis please",
        )
      s.mounted(PromptPaste, { state: "failed", text: "file too large", start: 0, end: 0 })
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Could not paste it: file too large")
    }),
  )
})

describe("the prompt's draft", () => {
  it.effect("opens on the prompt lasso kept, and closing keeps what was typed since", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(LoadDraft, CreatorMessage.LoadedDraft({ draft: "Pick up here" }))
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(field("Prompt (optional)")).toHaveValue("Pick up here")
      s.type(field("Prompt (optional)"), "Pick up here, then go on")
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      const save = s.pending.find((run) => run.command.name === SaveDraft.name)
      if (
        (save?.command.args as { draft?: string } | undefined)?.draft !== "Pick up here, then go on"
      )
        throw new Error(`the draft was not saved: ${JSON.stringify(save?.command.args)}`)
      s.emitted(CreatorEvents.Closed())
      s.resolve(SaveDraft, Component.noop)
    }),
  )

  it.effect("a prompt typed before the draft came is kept over it", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      // settled answered the draft as empty; a typed prompt then stays as typed.
      s.type(field("Prompt (optional)"), "Typed first")
      s.expect(field("Prompt (optional)")).toHaveValue("Typed first")
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      const save = s.pending.find((run) => run.command.name === SaveDraft.name)
      if ((save?.command.args as { draft?: string } | undefined)?.draft !== "Typed first")
        throw new Error(`the draft was not saved: ${JSON.stringify(save?.command.args)}`)
      s.emitted(CreatorEvents.Closed())
      s.resolve(SaveDraft, Component.noop)
    }),
  )
})

describe("a refused Create", () => {
  it.effect("says why beside the button", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Creator, { ...props, refused: "lasso did not answer" })
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(Locator.text("Could not start it: lasso did not answer")).toExist()
    }),
  )

  it.effect("a model picked and the dialog closed is forgotten; typed fields are kept", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, claudeModel: "opus" } }),
        ),
      )
      s.childEmit(ModelPicker, "claude", ModelPickerEvents.Chose({ value: "sonnet" }))
      s.click(HtmlLocator.role("button", { name: /Advanced/ })).expectMount(
        AttachPicker({ machine: "" }),
      )
      s.type(field("Extra CLI args"), "--verbose")
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      // Typed fields are kept on close; the model is not, so the next opening starts on the defaults.
      s.emitted(
        CreatorEvents.Changed({ change: { extraArgs: "--verbose" } }),
        CreatorEvents.Closed(),
      )
    }),
  )

  it.effect("closing before anything was changed keeps lasso's defaults as they are", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      s.emitted(CreatorEvents.Closed())
    }),
  )
})
