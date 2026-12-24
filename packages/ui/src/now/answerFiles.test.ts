import { describe, expect, it } from "vitest"
import { addFiles, dropFile, resolveFiles, type DraftFile } from "./answerFiles.ts"

const sending = (ids: ReadonlyArray<string>, start: number, end = start, image = true) =>
  ({
    phase: "sending",
    files: ids.map((id) => ({ id, image })),
    start,
    end,
  }) as const

describe("files pasted into an answer", () => {
  it("puts the shorthand where the paste landed and numbers on from the last", () => {
    const first = addFiles("see this", [], sending(["a"], 8))
    expect(first.text).toBe("see this [Image 1]")
    const second = addFiles(first.text, first.files, sending(["b", "c"], 0))
    expect(second.text).toBe("[Image 2] [Image 3] see this [Image 1]")
    expect(second.files.map((one) => one.n)).toEqual([1, 2, 3])
  })

  it("calls a file that is not an image a File", () => {
    expect(addFiles("", [], sending(["a"], 0, 0, false)).text).toBe("[File 1]")
  })

  it("sends each shorthand as its path, and waits for one still going", () => {
    const files: ReadonlyArray<DraftFile> = [
      { id: "a", n: 1, kind: "Image", path: "/home/me/.throne/uploads/a.png" },
      { id: "b", n: 2, kind: "Image", path: null },
    ]
    expect(resolveFiles("look [Image 1]", files)).toEqual({
      text: "look /home/me/.throne/uploads/a.png",
      waiting: false,
    })
    expect(resolveFiles("look [Image 1] and [Image 2]", files).waiting).toBe(true)
    // A shorthand the person typed with no file behind it stays as typed.
    expect(resolveFiles("[Image 9]", files).text).toBe("[Image 9]")
  })

  it("takes a refused file's shorthand out", () => {
    const added = addFiles("a b", [], sending(["x"], 1))
    expect(added.text).toBe("a [Image 1] b")
    expect(dropFile(added.text, added.files, "x")).toEqual({ text: "a b", files: [] })
  })
})
