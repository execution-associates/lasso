import { describe, expect, it } from "vitest"
import { highlightLog } from "./logHighlight.ts"

const kindOf = (line: ReadonlyArray<{ text: string; kind: string | null }>, text: string) =>
  line.find((piece) => piece.text === text)?.kind

describe("highlightLog", () => {
  it("keeps every character of the log, line by line", () => {
    const log =
      'Starting x.service...\n2026-12-19T04:39:58-08:00  indoor=72.08F  mode=HEAT\n{"ok": true, "n": 3}\n'
    const lines = highlightLog(log)
    expect(lines.map((line) => line.map((piece) => piece.text).join("")).join("\n")).toBe(
      log.replace(/\n$/, ""),
    )
  })

  it("colours times, keys, numbers, strings and levels", () => {
    const [stamped, json, failed] = highlightLog(
      '2026-12-19T04:39:58-08:00  indoor=72.08F took 480ms\n{"name": "nest", "n": 3, "ok": null}\nTypeError: failed to fetch https://example.com/x',
    )
    expect(kindOf(stamped!, "2026-12-19T04:39:58-08:00")).toBe("text-ansi-dim")
    expect(kindOf(stamped!, "indoor")).toBe("text-ansi-blue")
    expect(kindOf(stamped!, "72.08F")).toBe("text-ansi-yellow")
    expect(kindOf(stamped!, "480ms")).toBe("text-ansi-yellow")
    expect(kindOf(json!, '"name"')).toBe("text-ansi-blue")
    expect(kindOf(json!, '"nest"')).toBe("text-ansi-green")
    expect(kindOf(json!, "null")).toBe("text-ansi-yellow")
    expect(kindOf(failed!, "TypeError")).toContain("text-ansi-red")
    expect(kindOf(failed!, "failed")).toContain("text-ansi-red")
    expect(kindOf(failed!, "https://example.com/x")).toContain("text-ansi-blue")
  })

  it("leaves numbers and level words inside other words alone", () => {
    const [line] = highlightLog("exa-guest-team-watch v2 errors node18")
    expect(line).toEqual([{ text: "exa-guest-team-watch v2 errors node18", kind: null }])
  })

  it("dims a stack trace's frames", () => {
    const [, frame] = highlightLog("Error: boom\n    at main (job.ts:3:9)")
    expect(frame).toEqual([{ text: "    at main (job.ts:3:9)", kind: "text-ansi-dim" }])
  })

  it("shows a log's own ANSI colours, with the escapes cut out", () => {
    const lines = highlightLog(
      "\x1b[32m✓ passed\x1b[0m plain\n\x1b[1;31mFAIL\x1b[0m\x1b[2K\nTypeError: x\n\x1b[33mstill\nyellow\x1b[0m",
    )
    expect(lines).toEqual([
      [
        { text: "✓ passed", kind: "text-ansi-green" },
        { text: " plain", kind: null },
      ],
      [{ text: "FAIL", kind: "text-ansi-red font-semibold" }],
      [
        { text: "TypeError", kind: "font-semibold text-ansi-red" },
        { text: ": x", kind: null },
      ],
      [{ text: "still", kind: "text-ansi-yellow" }],
      [{ text: "yellow", kind: "text-ansi-yellow" }],
    ])
  })
})
