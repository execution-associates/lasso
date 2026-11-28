import { Subscription } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Story } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Changes } from "../domain/diff.ts"
import { ChangesFace, ChangesFaceMessage, LoadChanges } from "./ChangesFace.ts"

const turnKey = (address: string, turn: number) => Subscription.keyOf("turn", [address, turn])

const none: Changes = { repository: true, branch: "main", files: [], diff: "", truncated: false }

const some: Changes = {
  repository: true,
  branch: "fix-build",
  files: [
    { path: "src/a.ts", status: "modified" },
    { path: "notes.md", status: "untracked" },
  ],
  diff: [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,2 @@",
    " keep",
    "-old",
    "+new",
    "",
  ].join("\n"),
  truncated: false,
}

describe("ChangesFace", () => {
  it.effect("reads when it opens, and again each time the terminal ends a turn", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(ChangesFace, { address: "t1", turn: 1 })
      s.expectNone()
      s.subscription(turnKey("t1", 1), ChangesFaceMessage.ReachedTurn()).expectExact(LoadChanges)
      assert.deepStrictEqual(s.pending[0]?.command.args, { address: "t1" })
      s.resolve(LoadChanges, ChangesFaceMessage.SucceededLoadChanges({ changes: none }))
      assert.strictEqual(s.model.loading, false)

      // The same turn asks for nothing more; a new one is a new source.
      s.props({ address: "t1", turn: 1 }).expectNone()
      s.props({ address: "t1", turn: 2 })
      assert.throws(() => s.subscription(turnKey("t1", 1), ChangesFaceMessage.ReachedTurn()))
      s.subscription(turnKey("t1", 2), ChangesFaceMessage.ReachedTurn()).expectExact(LoadChanges)
      // What was read stays on screen while the new answer is on its way.
      assert.deepStrictEqual(s.model.changes, none)
      assert.strictEqual(s.model.loading, true)
      s.resolve(LoadChanges, ChangesFaceMessage.SucceededLoadChanges({ changes: some }))
      assert.deepStrictEqual(s.model.changes, some)
    }),
  )

  it.effect("says plainly when the folder is not a repository or has no changes", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ChangesFace, { address: "t1", turn: 0 })
      const face = HtmlLocator.role("region", { name: "Changes" })
      s.subscription(turnKey("t1", 0), ChangesFaceMessage.ReachedTurn())
        .resolve(
          LoadChanges,
          ChangesFaceMessage.SucceededLoadChanges({
            changes: { ...none, repository: false, branch: null },
          }),
        )
        .expect(face)
        .toHaveText(/Not a repository/)
        .expect(face)
        .toHaveText(/not in a git repository/)
        .click("Refresh")
        .resolve(LoadChanges, ChangesFaceMessage.SucceededLoadChanges({ changes: none }))
        .expect(face)
        .toHaveText(/Nothing has changed since the last commit\./)
        .click("Refresh")
        .resolve(LoadChanges, ChangesFaceMessage.FailedLoadChanges({ reason: "no such terminal" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The changes could not be read: no such terminal")
    }),
  )

  it.effect("shows the branch, the files with their marks, and the diff by file", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ChangesFace, { address: "t1", turn: 0 })
      s.subscription(turnKey("t1", 0), ChangesFaceMessage.ReachedTurn())
        .resolve(LoadChanges, ChangesFaceMessage.SucceededLoadChanges({ changes: some }))
        .expect(HtmlLocator.role("region", { name: "Changes" }))
        .toHaveText(/fix-build/)
        .expect(HtmlLocator.role("list", { name: "Changed files" }))
        .toHaveText(/M.*src\/a\.ts.*\?.*notes\.md/s)
        .expect(HtmlLocator.role("region", { name: "src/a.ts" }))
        .toHaveText(/@@ -1,2 \+1,2 @@.*keep.*old.*new/s)
        .expect(HtmlLocator.role("region", { name: "Changes" }))
        .toHaveText(/1 untracked file is new to git/)
    }),
  )
})
