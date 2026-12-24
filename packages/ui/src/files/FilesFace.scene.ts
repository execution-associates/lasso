import { HtmlCommand } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Menu, MenuEvents } from "@effect/ui-kit"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  FilesFace,
  FilesFaceEvents,
  FilesFaceMessage,
  FindPath,
  ListDir,
  ReadFileCmd,
  WriteFile,
} from "./FilesFace.ts"

const props = { host: "box", root: "/w/app", request: null }
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const M = FilesFaceMessage
/** What the face tells its page: the file the person opened, or the tree again. */
const shown = (path: string | null) => FilesFaceEvents.Showed({ path })

const root = M.ListedDir({
  path: "/w/app",
  entries: [
    { name: "src", dir: true, link: false, ignored: false },
    { name: "dist", dir: true, link: false, ignored: true },
    { name: ".git", dir: true, link: false, ignored: false },
    { name: "README.md", dir: false, link: false, ignored: false },
    { name: "notes.txt", dir: false, link: false, ignored: false },
  ],
})
const notes = M.ReadFile({
  content: { kind: "text", path: "/w/app/notes.txt", text: "one\ntwo\n", version: "v1" },
})

describe("FilesFace", () => {
  it.effect(
    "lists the agent's folder on its machine, opens a folder a level at a time, and shows a file",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FilesFace, props)
        assert.deepStrictEqual(s.pending[0]?.command.args, { host: "box", path: "/w/app" })
        s.resolve(ListDir, root)
        s.expect(button("src")).toExist()
        // .git is never listed.
        s.expect(button(".git")).toBeAbsent()
        s.click(button("src")).expectExact(ListDir)
        assert.deepStrictEqual(s.pending[0]?.command.args, { host: "box", path: "/w/app/src" })
        s.resolve(
          ListDir,
          M.ListedDir({
            path: "/w/app/src",
            entries: [{ name: "main.ts", dir: false, link: false, ignored: false }],
          }),
        )
        s.expect(button("main.ts")).toExist()
        s.click(button("notes.txt")).emitted(shown("/w/app/notes.txt")).expectExact(ReadFileCmd)
        s.resolve(ReadFileCmd, notes)
        s.expect(Locator.text("two")).toExist()
        // A long path is cut from its start, so the file's name stays in view.
        s.expect(Locator.attr("title", "/w/app/notes.txt")).toHaveAttribute("dir", "rtl")
        // The open file downloads from its header.
        s.expect(HtmlLocator.role("link", { name: "Download" })).toHaveAttribute(
          "href",
          "/api/file/raw?path=%2Fw%2Fapp%2Fnotes.txt&host=box&download=1",
        )
        s.click(button("Files")).emitted(shown(null)).expect(button("notes.txt")).toExist()
      }),
  )

  it.effect("saves over the version it read; a copy changed on disk is not overwritten", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilesFace, props)
      s.resolve(ListDir, root)
        .click(button("notes.txt"))
        .emitted(shown("/w/app/notes.txt"))
        .resolve(ReadFileCmd, notes)
      s.click(button("Edit"))
      s.type(HtmlLocator.role("textbox", { name: "Editing notes.txt" }), "one\ntwo\nthree\n")
      s.click(button("Save")).expectExact(WriteFile)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        host: "box",
        path: "/w/app/notes.txt",
        text: "one\ntwo\nthree\n",
        base: "v1",
      })
      s.resolve(
        WriteFile,
        M.FailedSave({
          reason: "the file changed since it was opened; reload it first",
          conflict: true,
        }),
      )
      s.expect(HtmlLocator.role("alert")).toHaveText(/Not saved: the file changed/)
      s.click(button("Reload, losing my edits")).expectExact(ReadFileCmd)
      s.resolve(ReadFileCmd, notes)
      s.expect(button("Edit")).toExist()
    }),
  )

  it.effect(
    "the file the page keeps opens when its Files do, and is not read again while shown",
    () =>
      Effect.gen(function* () {
        // The page kept notes.txt for this agent: its Files open on it.
        const kept = { ...props, request: { seq: 1, path: "/w/app/notes.txt", line: null } }
        const s = yield* HtmlScene.make(FilesFace, kept)
        s.resolve(ListDir, root)
        s.subscription('ask:"1"', M.AskedOpen({ seq: 1, path: "/w/app/notes.txt", line: null }))
        s.resolve(ReadFileCmd, notes)
        s.expect(Locator.text("two")).toExist()
        // The same file asked for again, with no line to go to: nothing is read.
        s.props({ ...props, request: { seq: 2, path: "/w/app/notes.txt", line: null } })
        s.subscription('ask:"2"', M.AskedOpen({ seq: 2, path: "/w/app/notes.txt", line: null }))
        assert.strictEqual(s.pending.length, 0)
      }),
  )

  it.effect("a file an agent opens never replaces unsaved edits: the person is asked first", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilesFace, props)
      s.resolve(ListDir, root)
        .click(button("notes.txt"))
        .emitted(shown("/w/app/notes.txt"))
        .resolve(ReadFileCmd, notes)
      s.click(button("Edit"))
      s.type(HtmlLocator.role("textbox", { name: "Editing notes.txt" }), "changed\n")
      s.props({ ...props, request: { seq: 1, path: "/w/app/README.md", line: null } })
      s.subscription('ask:"1"', M.AskedOpen({ seq: 1, path: "/w/app/README.md", line: null }))
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /Asked to open README\.md, but your edits here are not saved/,
      )
      // The edits are still there.
      s.expect(HtmlLocator.role("textbox", { name: "Editing notes.txt" })).toHaveValue("changed\n")
      s.click(button("Discard and open")).emitted(shown("/w/app/README.md"))
      s.expectExact(ReadFileCmd)
      assert.deepStrictEqual(s.pending[0]?.command.args, { host: "box", path: "/w/app/README.md" })
      s.resolve(
        ReadFileCmd,
        M.ReadFile({
          content: { kind: "text", path: "/w/app/README.md", text: "# app\n", version: "r1" },
        }),
      )
    }),
  )

  it.effect("a file an agent opens shows at once when nothing is unsaved, at its line", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilesFace, props)
      s.resolve(ListDir, root)
      s.props({ ...props, request: { seq: 2, path: "/w/app/notes.txt", line: 2 } })
      s.subscription('ask:"2"', M.AskedOpen({ seq: 2, path: "/w/app/notes.txt", line: 2 }))
      s.expectExact(ReadFileCmd)
      s.resolve(ReadFileCmd, notes)
      // It scrolls to the line asked for.
      s.resolve(HtmlCommand.ScrollIntoView, { found: true })
      s.expect(Locator.text("two")).toExist()
    }),
  )

  it.effect(
    "a video plays from throne's bytes with seeking, a picture opens full size, a binary offers a download",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FilesFace, props)
        s.resolve(ListDir, root).click(button("notes.txt")).emitted(shown("/w/app/notes.txt"))
        s.resolve(
          ReadFileCmd,
          M.ReadFile({
            content: {
              kind: "media",
              path: "/w/app/notes.txt",
              media: "video",
              mediaType: "video/mp4",
              size: 22347,
              version: "22347-1",
            },
          }),
        )
        s.expect(HtmlLocator.label("notes.txt")).toHaveAttribute(
          "src",
          "/api/file/raw?path=%2Fw%2Fapp%2Fnotes.txt&host=box&v=22347-1",
        )
        s.expect(Locator.text("video/mp4 · 21.8 KB")).toExist()
        s.click(button("Files"))
          .emitted(shown(null))
          .click(button("README.md"))
          .emitted(shown("/w/app/README.md"))
        s.resolve(
          ReadFileCmd,
          M.ReadFile({
            content: {
              kind: "media",
              path: "/w/app/README.md",
              media: "image",
              mediaType: "image/png",
              size: 4,
              version: "4-1",
            },
          }),
        )
        s.click(button("README.md, full size")).emitted(
          FilesFaceEvents.OpenedImage({
            src: "/api/file/raw?path=%2Fw%2Fapp%2FREADME.md&host=box&v=4-1",
          }),
        )
        s.click(button("Files"))
          .emitted(shown(null))
          .click(button("notes.txt"))
          .emitted(shown("/w/app/notes.txt"))
        s.resolve(
          ReadFileCmd,
          M.ReadFile({ content: { kind: "binary", path: "/w/app/notes.txt", size: 2048 } }),
        )
        s.expect(HtmlLocator.role("link", { name: "Download" })).toHaveAttribute(
          "href",
          "/api/file/raw?path=%2Fw%2Fapp%2Fnotes.txt&host=box&download=1",
        )
      }),
  )

  it.effect(
    "goes up a folder, to a typed folder or file (opening it in its folder), and back to the agent's folder",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FilesFace, props)
        s.resolve(ListDir, root)
        const path = HtmlLocator.role("textbox", { name: "Go to a folder or file" })
        s.expect(path).toHaveValue("/w/app")
        // The agent's folder is a click away only once the tree has left it.
        s.expect(button("The agent's folder")).toBeAbsent()
        s.click(button("Up a folder")).expectExact(ListDir)
        assert.deepStrictEqual(s.pending[0]?.command.args, { host: "box", path: "/w" })
        s.resolve(
          ListDir,
          M.ListedDir({
            path: "/w",
            entries: [{ name: "app", dir: true, link: false, ignored: false }],
          }),
        )
        s.expect(path).toHaveValue("/w")
        s.type(path, "~/scratch/demo.mp4").fire(HtmlLocator.role("form"), "submit")
        s.expectExact(FindPath)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          host: "box",
          path: "~/scratch/demo.mp4",
          from: "/w",
        })
        s.resolve(FindPath, M.Found({ path: "/home/me/scratch/demo.mp4", kind: "file" }))
          .emitted(shown("/home/me/scratch/demo.mp4"))
          .expectExact(ListDir, ReadFileCmd)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          host: "box",
          path: "/home/me/scratch",
        })
        s.resolve(
          ListDir,
          M.ListedDir({
            path: "/home/me/scratch",
            entries: [{ name: "demo.mp4", dir: false, link: false, ignored: false }],
          }),
        )
        s.resolve(ReadFileCmd, M.FailedRead({ path: "/home/me/scratch/demo.mp4", reason: "gone" }))
        s.click(button("Files")).emitted(shown(null))
        s.expect(path).toHaveValue("/home/me/scratch")
        s.expect(button("demo.mp4")).toExist()
        s.type(path, "nowhere").fire(HtmlLocator.role("form"), "submit").expectExact(FindPath)
        s.resolve(FindPath, M.Found({ path: "/home/me/scratch/nowhere", kind: "none" }))
        s.expect(Locator.text("Nothing at nowhere")).toExist()
        s.click(button("The agent's folder")).expectExact(ListDir)
        s.resolve(ListDir, root)
        s.expect(path).toHaveValue("/w/app")
        s.expect(button("The agent's folder")).toBeAbsent()
      }),
  )

  it.effect("a folder's right click shows it in the tree; a file's opens or downloads it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilesFace, props)
      s.resolve(ListDir, root)
      s.fire(button("src"), "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(Locator.text("Show this folder")).toExist()
      s.childEmit(Menu, "files-menu-1", MenuEvents.Picked({ value: "focus" })).expectExact(ListDir)
      assert.deepStrictEqual(s.pending[0]?.command.args, { host: "box", path: "/w/app/src" })
      s.resolve(
        ListDir,
        M.ListedDir({
          path: "/w/app/src",
          entries: [{ name: "main.ts", dir: false, link: false, ignored: false }],
        }),
      )
      s.expect(HtmlLocator.role("textbox", { name: "Go to a folder or file" })).toHaveValue(
        "/w/app/src",
      )
      s.fire(button("main.ts"), "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(HtmlLocator.role("menuitem", { name: "Download" })).toHaveAttribute(
        "href",
        "/api/file/raw?path=%2Fw%2Fapp%2Fsrc%2Fmain.ts&host=box&download=1",
      )
      s.childEmit(Menu, "files-menu-1", MenuEvents.Picked({ value: "open" }))
        .emitted(shown("/w/app/src/main.ts"))
        .expectExact(ReadFileCmd)
      s.resolve(ReadFileCmd, M.FailedRead({ path: "/w/app/src/main.ts", reason: "gone" }))
    }),
  )
})
