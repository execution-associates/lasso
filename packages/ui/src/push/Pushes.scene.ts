import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Source } from "./client.ts"
import {
  Act,
  changesOf,
  draftOf,
  inputOf,
  LoadPushes,
  Pushes,
  PushesMessage as M,
  Rotate,
  Save,
} from "./Pushes.ts"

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
  conditions: [],
  times: "",
  content: "inline" as const,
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

  it.effect("removed from one bot, a shared one stays for the others", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Pushes, { now, only: "bot:ops", targets: [] })
      const shared = source("a", "Mine", "bot:ops")
      s.resolve(
        LoadPushes,
        M.Loaded({
          sources: [{ ...shared, routes: [...shared.routes, route("other", "bot:sales")] }],
        }),
      )
      s.click(HtmlLocator.role("button", { name: "Remove Mine" }))
      s.click(HtmlLocator.role("button", { name: "Remove" })).expectExact(
        Act.make({ what: { unroute: "ra" } }),
      )
      s.resolve(Act, M.Done())
      s.resolve(LoadPushes, M.Loaded({ sources: [] }))
    }),
  )

  it.effect(
    "a secret not copied yet outlives an edit, and a new one leaves an open form alone",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Pushes, { now, only: "bot:ops", targets: [] })
        const sources = [source("a", "Mine", "bot:ops"), source("b", "Other", "bot:ops")]
        const secret = (of: string) => ({ source: of, value: `key-${of}`, how: "" })
        s.resolve(LoadPushes, M.Loaded({ sources }))
        s.click(HtmlLocator.role("button", { name: "New secret for Mine" }))
        s.resolve(Rotate, M.Rotated({ secret: secret("a") }))
        s.resolve(LoadPushes, M.Loaded({ sources }))
        s.click(HtmlLocator.role("button", { name: "Edit Mine" }))
        s.click(HtmlLocator.role("button", { name: "New secret for Other" }))
        s.resolve(Rotate, M.Rotated({ secret: secret("b") }))
        s.resolve(LoadPushes, M.Loaded({ sources }))
        s.click(HtmlLocator.role("button", { name: "Save" }))
        s.resolve(Save, M.Made({ secret: null }))
        s.resolve(LoadPushes, M.Loaded({ sources }))
        s.expect(HtmlLocator.role("status", { name: "Secret of Mine" })).toExist()
        s.expect(HtmlLocator.role("status", { name: "Secret of Other" })).toExist()
      }),
  )

  it("an edit keeps what the form does not show, and changes only what was changed", () => {
    const there = source("a", "Deploys", "agent:gone")
    const at = {
      ...there.routes[0]!,
      filter: [
        { field: "action", op: "is" as const, value: ["opened", "reopened"] },
        { field: "header:x-kind", op: "exists" as const },
        { field: "title", op: "contains" as const, value: "Build | failed " },
      ],
      digest: { times: ["06:00"], zone: "Asia/Tokyo" },
    }
    const shown = draftOf(there, at)
    assert.deepStrictEqual(changesOf(shown, there, at), {
      source: "a",
      route: "ra",
      name: null,
      change: { filter: at.filter, digest: at.digest, content: "inline" },
      auth: null,
    })
    const changed = changesOf({ ...shown, name: "Ships", auth: "github", to: "" }, there, at)
    assert.deepInclude(changed, { name: "Ships", auth: "github" })
    assert.deepInclude((changed as { change: object }).change, { name: "Ships", to: null })
    const half = [{ field: "branch", op: "is" as const, value: " " }]
    assert.property(changesOf({ ...shown, conditions: half }, there, at), "wrong")
  })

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
      conditions: [
        { field: "title", op: "matches", value: "in*" },
        { field: "", op: "is", value: "" },
      ],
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
