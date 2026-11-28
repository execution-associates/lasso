import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  AddRoot,
  LoadRoots,
  ProjectsSection,
  ProjectsSectionMessage as M,
  RemoveRoot,
} from "./ProjectsSection.ts"

const props = {
  projects: [
    { name: "lasso", path: "/home/s/projects/lasso" },
    { name: "52labs/pickup", path: "/home/s/projects/52labs/pickup" },
    { name: "notes", path: "/srv/notes" },
  ],
}

describe("ProjectsSection", () => {
  it.effect("lists the folders looked in, with how many repositories each holds", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectsSection, props)
      s.resolve(LoadRoots, M.SucceededLoadRoots({ roots: ["/home/s/projects"] }))
        .expect(HtmlLocator.role("table", { name: "Folders" }))
        .toHaveText(/\/home\/s\/projects.*2/s)
    }),
  )

  it.effect("adds and removes a folder; the shell hears of each", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectsSection, props)
      s.resolve(LoadRoots, M.SucceededLoadRoots({ roots: ["/home/s/projects"] }))
      s.type(HtmlLocator.role("textbox", { name: "Add a folder" }), "/srv")
        .click(HtmlLocator.role("button", { name: "Add folder" }))
        .expectExact(AddRoot)
      assert.deepStrictEqual(s.pending[0]?.command.args, { path: "/srv" })
      s.resolve(
        AddRoot,
        M.SucceededChangeRoots({ roots: ["/home/s/projects", "/srv"], text: "Looking in /srv" }),
      ).emitted(
        SettingsSectionEvents.Changed({ what: "projects" }),
        SettingsSectionEvents.Noticed({ text: "Looking in /srv" }),
      )
      s.click(HtmlLocator.role("button", { name: "Remove /srv" })).expectExact(RemoveRoot)
      s.resolve(RemoveRoot, M.FailedRoots({ reason: "no" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("no")
    }),
  )
})
