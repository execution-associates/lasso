import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import { LoadRoots, RepoRootsPanel, RepoRootsPanelMessage, SaveRoots } from "./RepoRootsPanel.ts"

describe("Settings › Agents › Git repos directories", () => {
  it.effect("one field, a folder a line, saved when it is left and only when it changed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RepoRootsPanel, {})
      s.resolve(
        LoadRoots,
        RepoRootsPanelMessage.SucceededLoadRoots({ roots: ["/home/you/projects"] }),
      )
      const roots = HtmlLocator.role("textbox", { name: "Git repos directories" })
      s.expect(roots).toHaveValue("/home/you/projects")
      s.type(roots, "/home/you/projects\n~/code\n")
      s.blur(roots).expectExact(SaveRoots)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        roots: ["/home/you/projects", "~/code"],
      })
      s.resolve(
        SaveRoots,
        RepoRootsPanelMessage.SucceededSaveRoots({
          roots: ["/home/you/projects", "/home/you/code"],
        }),
      ).emitted(
        SettingsSectionEvents.Changed({ what: "projects" }),
        SettingsSectionEvents.Noticed({ text: "Saved the folders to look in" }),
      )
      s.blur(roots).expectNone()
    }),
  )
})
