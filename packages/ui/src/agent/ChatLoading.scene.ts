import { Html } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { ChatLoading } from "./ChatLoading.ts"

const Shown = Html.component({
  name: "Shown",
  props: Schema.Struct({ name: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    ChatLoading(h, {
      title: h.props.name,
      status: `Starting ${h.props.name}…`,
      placeholder: `Starting ${h.props.name}…`,
    }),
})

describe("a chat waiting", () => {
  it.effect("is drawn as the chat: turns' shapes, one status line, the composer disabled", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shown, { name: "eba" })
      s.expect(HtmlLocator.role("region", { name: "Chat with eba" }))
        .toHaveAttribute("aria-busy", "true")
        .expect(HtmlLocator.role("status"))
        .toHaveText("Starting eba…")
        .expect(HtmlLocator.role("textbox", { name: "Message eba" }))
        .toBeDisabled()
        .expect(HtmlLocator.role("textbox", { name: "Message eba" }))
        .toHaveAttribute("placeholder", "Starting eba…")
        // Two turns' shapes, not an empty box.
        .expect(Locator.attr("class", "chat-skeleton-turn flex flex-col gap-3 py-2"))
        .toHaveCount(2)
    }),
  )
})
