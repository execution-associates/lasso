import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  AddProject,
  ProjectsSection,
  ProjectsSectionMessage,
  RemoveProject,
} from "./ProjectsSection.ts"

const props = {
  projects: [
    { name: "lasso", path: "/home/stephan/projects/lasso" },
    { name: "gate", path: "/home/stephan/projects/gate" },
  ],
  agents: { "/home/stephan/projects/lasso": 3 },
}

const button = (name: string) => HtmlLocator.role("button", { name })
const folder = HtmlLocator.role("textbox", { name: "Add a folder" })

describe("ProjectsSection", () => {
  it.effect("lists the projects with their folders and how many agents work in each", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectsSection, props)
      s.expect(HtmlLocator.role("table", { name: "Projects" }))
        .toHaveText(
          /lasso.*\/home\/stephan\/projects\/lasso.*3.*gate.*\/home\/stephan\/projects\/gate.*0/s,
        )
        .expect(button("Remove gate"))
        .toExist()
    }),
  )

  it.effect("adds a folder, and the shell reads the list again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectsSection, props)
      s.type(folder, "projects/x").expect(button("Add project")).toBeDisabled()
      s.type(folder, " /home/stephan/projects/monicron ").submit(folder).expectExact(AddProject)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        path: "/home/stephan/projects/monicron",
      })
      s.resolve(
        AddProject,
        ProjectsSectionMessage.SucceededAddProject({ path: "/home/stephan/projects/monicron" }),
      )
        .emitted(
          SettingsSectionEvents.Changed({ what: "projects" }),
          SettingsSectionEvents.Noticed({ text: "Added monicron" }),
        )
        .expect(folder)
        .toHaveValue("")
    }),
  )

  it.effect("says not available yet when the server keeps no list of its own", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectsSection, props)
      s.click(button("Remove gate")).expectExact(RemoveProject)
      assert.deepStrictEqual(s.pending[0]?.command.args, { path: "/home/stephan/projects/gate" })
      s.resolve(
        RemoveProject,
        ProjectsSectionMessage.FailedRemoveProject({ reason: "not available yet", absent: true }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Not available yet/)
        .expect(button("Remove gate"))
        .toBeAbsent()
        .expect(folder)
        .toBeAbsent()
        // The list itself still shows.
        .expect(HtmlLocator.role("table", { name: "Projects" }))
        .toHaveText(/gate/)
    }),
  )

  it.effect("the server's refusal is shown in its own words", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectsSection, props)
      s.type(folder, "/nowhere").submit(folder).expectExact(AddProject)
      s.resolve(
        AddProject,
        ProjectsSectionMessage.FailedAddProject({ reason: "no such folder", absent: false }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("no such folder")
        .expect(folder)
        .toHaveValue("/nowhere")
    }),
  )
})
