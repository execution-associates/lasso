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

  it("keeps the text around escapes it does not colour", () => {
    const [line] = highlightLog(
      "\x1b]8;;https://x\x1b\\link\x1b]8;;\x1b\\ rest \x1b[38:2:255:0:0mred\x1b[0m",
    )
    expect(line!.map((piece) => piece.text).join("")).toBe("link rest red")
  })

  it("stays fast on long lines and escaped quotes", () => {
    const started = performance.now()
    highlightLog(`{\\"user\\":\\"x\\"}`.repeat(20_000) + "\n" + "x-".repeat(100_000))
    highlightLog(
      Array.from({ length: 2_000 }, (_, n) =>
        `a-b.c-d.e-f-${n} {\\"k\\": \\"v\\"}`.repeat(10),
      ).join("\n"),
    )
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})
