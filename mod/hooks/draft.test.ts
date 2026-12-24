// Run with: claude plugin test mod
// The request, the box and the answer, without an engine or a throne.
import { describe, expect, test } from "claude-code/testing"
import { answerDraft, draftRequest } from "./draft"

const box = (text: string, cursor = text.length) => ({ text, cursor })

/** Records the fills the box took; `write` answers each. */
function fills(write: (text: string, cursor?: number) => { isFilled: boolean }) {
  const calls: Array<{ text: string; mode: "replace"; cursor?: number }> = []
  return {
    calls,
    fill: async (input: { text: string; mode: "replace"; cursor?: number }) => {
      calls.push(input)
      return write(input.text, input.cursor)
    },
  }
}

describe("a request from throne", () => {
  test("no expected is a read; text and a cursor are read when throne writes", () => {
    expect(draftRequest(null)).toBeNull()
    expect(draftRequest({})).toBeNull()
    expect(draftRequest({ id: "" })).toBeNull()
    expect(draftRequest({ id: 7 })).toBeNull()
    expect(draftRequest({ id: "d1" })).toEqual({ id: "d1" })
    expect(draftRequest({ id: "d1", expected: "", text: "", cursor: 0 })).toEqual({
      id: "d1",
      expected: "",
      text: "",
      cursor: 0,
    })
    // Not strings and not offsets: left out, not guessed at.
    expect(draftRequest({ id: "d1", expected: 1, text: false, cursor: "2" })).toEqual({ id: "d1" })
    expect(draftRequest({ id: "d1", text: "ab", cursor: 9 })).toEqual({
      id: "d1",
      text: "ab",
      cursor: 2,
    })
    expect(draftRequest({ id: "d1", text: "ab", cursor: -1 })).toEqual({
      id: "d1",
      text: "ab",
      cursor: 0,
    })
  })
})

describe("answering a request", () => {
  test("a read reports the terminal's draft and writes nothing", async () => {
    const write = fills(() => ({ isFilled: true }))
    const reply = await answerDraft({ id: "d1" }, async () => box("half a thought", 4), write.fill)
    expect(reply).toEqual({ id: "d1", status: "ok", text: "half a thought", cursor: 4 })
    expect(write.calls).toEqual([])
  })

  test("a write that no longer matches what throne saw is a conflict, not a replacement", async () => {
    const write = fills(() => ({ isFilled: true }))
    const reply = await answerDraft(
      { id: "d1", expected: "old", text: "new" },
      async () => box("old and more", 12),
      write.fill,
    )
    expect(reply).toEqual({ id: "d1", status: "conflict", text: "old and more", cursor: 12 })
    expect(write.calls).toEqual([])
  })

  test("a write that still matches replaces the draft, caret where throne put it", async () => {
    const write = fills((text, cursor) => ({ isFilled: true, text, cursor }))
    const reply = await answerDraft(
      { id: "d1", expected: "old", text: "new", cursor: 1 },
      async () => box("old", 3),
      write.fill,
    )
    expect(write.calls).toEqual([{ text: "new", mode: "replace", cursor: 1 }])
    expect(reply).toEqual({ id: "d1", status: "ok", text: "new", cursor: 1 })
  })

  test("a multi-line event batch is one replace in the editor", async () => {
    const text = "one\ntwo"
    const write = fills((value, cursor) => ({ isFilled: true, text: value, cursor }))
    const reply = await answerDraft(
      { id: "d1", expected: "", text, cursor: text.length },
      async () => box(""),
      write.fill,
    )
    expect(write.calls).toEqual([{ text, mode: "replace", cursor: text.length }])
    expect(reply).toEqual({ id: "d1", status: "ok", text, cursor: text.length })
  })

  test("an empty text clears a draft that still matches", async () => {
    const write = fills(() => ({ isFilled: true, text: "", cursor: 0 }))
    const reply = await answerDraft(
      { id: "d1", expected: "old", text: "" },
      async () => box("old", 3),
      write.fill,
    )
    expect(write.calls).toEqual([{ text: "", mode: "replace" }])
    expect(reply).toEqual({ id: "d1", status: "ok", text: "", cursor: 0 })
  })

  test("a write of the draft it already holds leaves the box and its undo history alone", async () => {
    const write = fills(() => ({ isFilled: true }))
    const reply = await answerDraft(
      { id: "d1", expected: "same", text: "same", cursor: 0 },
      async () => box("same", 2),
      write.fill,
    )
    expect(write.calls).toEqual([])
    expect(reply).toEqual({ id: "d1", status: "ok", text: "same", cursor: 2 })
  })

  test("a dialog holding the keys, or no box, is unavailable and the box is unchanged", async () => {
    const write = fills(() => ({ isFilled: false }))
    const reply = await answerDraft(
      { id: "d1", expected: "old", text: "new" },
      async () => box("old", 3),
      write.fill,
    )
    expect(reply).toEqual({ id: "d1", status: "unavailable", text: "old", cursor: 3 })
    expect(write.calls).toEqual([{ text: "new", mode: "replace" }])
  })

  test("a chip in the draft never round-trips through .text", async () => {
    const write = fills(() => ({ isFilled: true }))
    for (const text of ["[Image #1]", "see [Pasted text #2 +40 lines] here"]) {
      const read = await answerDraft({ id: "d1" }, async () => box(text), write.fill)
      expect(read).toEqual({ id: "d1", status: "unavailable", text, cursor: text.length })
      // Not even a write throne believes still matches may replace the chip.
      const wrote = await answerDraft(
        { id: "d2", expected: text, text: "plain" },
        async () => box(text),
        write.fill,
      )
      expect(wrote).toEqual({ id: "d2", status: "unavailable", text, cursor: text.length })
    }
    expect(write.calls).toEqual([])
  })

  test("no box to read, or a fill that fails, is unavailable", async () => {
    const readFails = await answerDraft(
      { id: "d1" },
      async () => {
        throw new Error("no prompt box")
      },
      fills(() => ({ isFilled: true })).fill,
    )
    expect(readFails).toEqual({ id: "d1", status: "unavailable", text: "", cursor: 0 })

    const fillFails = await answerDraft(
      { id: "d1", expected: "old", text: "new" },
      async () => box("old", 3),
      async () => {
        throw new Error("withheld")
      },
    )
    expect(fillFails).toEqual({ id: "d1", status: "unavailable", text: "old", cursor: 3 })
  })

  test("a filled box without its own text falls back to what was written", async () => {
    const reply = await answerDraft(
      { id: "d1", expected: "", text: "new" },
      async () => box(""),
      async () => ({ isFilled: true }),
    )
    expect(reply).toEqual({ id: "d1", status: "ok", text: "new", cursor: 3 })
  })
})
