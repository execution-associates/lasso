import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Source } from "./client.ts"
import { inputOf, LoadPushes, Pushes, PushesMessage as M } from "./Pushes.ts"

const now = Date.parse("2026-12-23T12:00:00Z")
const route = (id: string, to: string | null) => ({
  id,
  name: "Deploys",
  to,
  filter: [],
  digest: null,
  shadow: false,
  content: "inline" as const,
  enabled: true,
})
const source = (id: string, name: string, to: string | null): Source => ({
  id,
  name,
  kind: "webhook",
  owner: "you",
  enabled: true,
  last: null,
  url: `https://lasso.example/hooks/in/${id}`,
  auth: "bearer",
  routes: [route(`r${id}`, to)],
})
const draft = {
  name: "Deploys",
  from: "webhook" as const,
  auth: "github" as const,
  event: "",
  arguments: "",
  to: "agent:mac/t2",
  field: "",
  value: "",
  times: "",
}

describe("pushes", () => {
  it.effect("a bot's tab lists only what goes to it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Pushes, { now, only: "bot:ops", targets: [] })
      s.resolve(
        LoadPushes,
        M.Loaded({ sources: [source("a", "Mine", "bot:ops"), source("b", "Theirs", "bot:sales")] }),
      )
      s.expect(HtmlLocator.role("region", { name: "Mine" })).toExist()
      s.expect(HtmlLocator.role("region", { name: "Theirs" })).toBeAbsent()
    }),
  )

  it("the form becomes what create_push takes, or says what is missing", () => {
    assert.deepStrictEqual(inputOf(draft), {
      input: { name: "Deploys", from: { webhook: "github" }, to: { agent: "mac/t2" } },
    })
    const made = inputOf({
      ...draft,
      from: "event",
      event: "alerts_incident.created",
      arguments: '{"severity":"P1"}',
      to: "",
      field: "title",
      value: "in*",
      times: "06:00, 18:00",
    }) as { input: Record<string, unknown> }
    assert.deepStrictEqual(made.input.from, {
      event: { name: "alerts_incident.created", arguments: { severity: "P1" } },
    })
    assert.deepStrictEqual(made.input.filter, [{ field: "title", op: "matches", value: "in*" }])
    assert.isUndefined(made.input.to)
    assert.deepStrictEqual((made.input.digest as { times: unknown }).times, ["06:00", "18:00"])
    assert.property(inputOf({ ...draft, name: " " }), "wrong")
    assert.property(inputOf({ ...draft, from: "event", event: "x", arguments: "{" }), "wrong")
  })
})
