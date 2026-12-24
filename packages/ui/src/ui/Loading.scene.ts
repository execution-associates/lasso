import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Button } from "./Button.ts"
import { Failed, Loading, Skeleton } from "./Loading.ts"

const ShownMessage = UiSchema.TaggedEnum({ Retried: {} })

const Shown = Html.component({
  name: "Shown",
  props: Schema.Struct({
    kind: Schema.Literals(["line", "rows", "failed", "pending"]),
  }),
  model: Schema.Struct({ retried: Schema.Number }),
  message: ShownMessage,
}).make({
  init: () => ({ retried: 0 }),
  update: { Retried: ($) => $.evolve({ retried: (n) => n + 1 }) },
  view: (h, model) => {
    switch (h.props.kind) {
      case "line":
        return Loading(h, "Loading the profiles…")
      case "rows":
        return Skeleton(h, { label: "Loading the jobs…", rows: 4 })
      case "failed":
        return h.div.children(
          Failed(h, "throne did not answer", ShownMessage.Retried()),
          h.span.children(`retried ${model.retried}`),
        )
      case "pending":
        return Button(h, { kind: "primary", label: "Saving…", pending: true })
    }
  },
})

describe("Loading", () => {
  it.effect("a line is a busy status that says what it reads, revealed after 150ms", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shown, { kind: "line" })
      s.expect(HtmlLocator.role("status"))
        .toHaveText("Loading the profiles…")
        .expect(HtmlLocator.role("status"))
        .toHaveAttribute("aria-busy", "true")
        .expect(HtmlLocator.role("status"))
        .toHaveAttribute("class", /loading-reveal/)
        // The spinner is decoration: hidden from a screen reader.
        .expect(Locator.inside(HtmlLocator.role("status"), Locator.tag("span")))
        .toHaveAttribute("aria-hidden", "true")
    }),
  )

  it.effect("a skeleton draws the rows to come, named for a screen reader", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shown, { kind: "rows" })
      s.expect(HtmlLocator.role("status", { name: "Loading the jobs…" }))
        .toHaveAttribute("aria-busy", "true")
        .expect(Locator.inside(HtmlLocator.role("status"), Locator.attr("aria-hidden", "true")))
        .toHaveCount(4)
    }),
  )

  it.effect("a failure says why and asks again on Retry", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shown, { kind: "failed" })
      s.expect(HtmlLocator.role("alert")).toHaveText(/throne did not answer/)
      s.click(HtmlLocator.role("button", { name: "Retry" }))
      s.expect(Locator.text("retried 1")).toExist()
    }),
  )

  it.effect("a pending button is disabled and busy, its spinner in the icon's place", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shown, { kind: "pending" })
      s.expect(HtmlLocator.role("button", { name: "Saving…" }))
        .toBeDisabled()
        .expect(HtmlLocator.role("button", { name: "Saving…" }))
        .toHaveAttribute("aria-busy", "true")
        .expect(Locator.inside(HtmlLocator.role("button"), Locator.attr("aria-hidden", "true")))
        .toHaveCount(1)
    }),
  )
})
