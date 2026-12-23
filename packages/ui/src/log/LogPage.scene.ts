import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { LogHit } from "./client.ts"
import { LogPage, LogPageMessage as M, ReadLogEntry, SearchLog } from "./LogPage.ts"

const now = Date.parse("2026-12-23T12:00:00Z")
const hit = (id: number, over: Partial<LogHit> = {}): LogHit => ({
  id,
  at: "2026-12-23T11:59:00Z",
  kind: "push",
  source: "webhook:src_a",
  from: "webhook",
  to: "bot:ops",
  state: "full",
  snippet: `entry ${id}`,
  ...over,
})
const loaded = (
  entries: ReadonlyArray<LogHit>,
  next: number | null = null,
  older = false,
  text = "",
) => M.Loaded({ of: JSON.stringify([text, null]), entries, next, older })
const row = (name: RegExp) => HtmlLocator.role("button", { name })

describe("the log", () => {
  it.effect("opens an entry to all of it, and says why one has no content", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LogPage, { now })
      s.resolve(
        SearchLog,
        loaded([
          hit(2),
          hit(1, { state: "excluded", why: "Private", from: "", to: "", snippet: "" }),
        ]),
      )
      s.expect(row(/webhook → ops/)).toExist()
      s.expect(row(/Kept out by Private/)).toExist()
      s.click(row(/webhook → ops/))
      s.resolve(ReadLogEntry, M.Read({ entry: { ...hit(2), text: "all of it" } }))
      s.expect(HtmlLocator.label("What it says")).toHaveText("all of it")
    }),
  )

  it.effect("drops the answer to a search the person has typed past", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LogPage, { now })
      s.resolve(SearchLog, loaded([hit(1)]))
      s.type(HtmlLocator.role("searchbox"), "tree")
      s.resolve(SearchLog, loaded([hit(9)], null, false, "tr"))
      s.expect(row(/entry 9/)).toBeAbsent()
    }),
  )
})
