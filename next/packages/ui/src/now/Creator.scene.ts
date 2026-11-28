import { HtmlCommand } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Creator, CreatorEvents, CreatorMessage, LoadAgentDefaults } from "./Creator.ts"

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
    { name: "titan", label: "titan (this machine)", ready: true },
    { name: "minime", label: "minime", ready: true },
  ],
  profiles: ["default", "cyber"],
  defaultProfile: "default",
  opened: 1,
  refused: null,
  busy: false,
}
const defaults = {
  kind: "git" as const,
  project: "/w/lasso",
  machine: "minime",
  profile: "cyber",
  projects: {
    "/w/lasso": { base: "origin/main", prefix: "stephan" },
    "/w/api": { prefix: "api" },
  },
}

const open = () => HtmlScene.make(Creator, props)

/** Settles each focus move the dialog makes, as the browser would. */
const settled = <
  S extends { pending: ReadonlyArray<{ command: { name: string } }>; resolve: Function },
>(
  s: S,
) => {
  while (s.pending.some((run) => run.command.name === HtmlCommand.Focus.name))
    s.resolve(HtmlCommand.Focus, { found: true })
  return s
}

const field = (name: string) => HtmlLocator.role("textbox", { name })
const choice = (name: string) => HtmlLocator.role("combobox", { name })

describe("the new-agent dialog", () => {
  it.effect("starts on lasso's default project, with that project's own base", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(choice("Project")).toHaveValue("lasso")
      s.expect(field("Base branch")).toHaveValue("origin/main")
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

  it.effect(
    "picking another project brings its own base and prefix; Create carries them with the default machine and profile",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
        s.click(HtmlLocator.role("button", { name: "Advanced" }))
        s.expect(field("Branch prefix")).toHaveValue("stephan")
        s.focus(choice("Project"))
        s.fire(HtmlLocator.role("option", { name: /api/ }), "mousedown")
        settled(s)
        s.expect(field("Base branch")).toHaveValue("")
        s.expect(field("Branch prefix")).toHaveValue("api")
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
            base: "",
            worktree: true,
            machine: "minime",
            profile: "cyber",
            command: "",
            prefix: "api",
            pickedProfile: "cyber",
          }),
        )
      }),
  )
})
