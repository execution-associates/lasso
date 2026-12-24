import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Arrival, Source } from "./client.ts"
import { endOf } from "./WebhookLog.ts"
import { bindingFor } from "../jobs/JobPage.ts"
import {
  Act,
  changesOf,
  draftOf,
  inputOf,
  goesTo,
  LoadCoordinators,
  LoadEvents,
  LoadWebhooks,
  nameOf,
  WebhooksMessage as M,
  Rotate,
  Save,
  Webhooks,
} from "./Webhooks.ts"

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
  url: `https://throne.example/hooks/in/${id}`,
  auth: "bearer",
  routes: [route(`r${id}`, to)],
  jobs: [],
})
const props = { now, only: "bot:ops", linked: false, at: null, targets: [] }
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
  instructions: "",
}

describe("webhooks", () => {
  it.effect("a bot's tab lists what reaches it: its webhooks, its jobs' and its channels", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Webhooks, props)
      const rest = { routes: [], bot: "ops" }
      s.resolve(
        LoadWebhooks,
        M.Loaded({
          sources: [
            source("a", "Mine", "bot:ops"),
            source("b", "Theirs", "bot:sales"),
            { ...source("trg_1", "ops.mail", null), ...rest, kind: "job" },
            {
              ...source("channel:ops:gmail-channel", "gmail-channel", null),
              ...rest,
              kind: "channel",
            },
          ],
        }),
      )
      for (const name of ["Mine", "ops.mail", "gmail"])
        s.expect(HtmlLocator.role("button", { name })).toExist()
      s.expect(HtmlLocator.role("button", { name: "Theirs" })).toBeAbsent()
      // The first is open beside the list.
      s.expect(HtmlLocator.role("region", { name: "Mine" })).toExist()
    }),
  )

  it.effect("removed from one bot, a shared one stays for the others", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Webhooks, props)
      const shared = source("a", "Mine", "bot:ops")
      s.resolve(
        LoadWebhooks,
        M.Loaded({
          sources: [{ ...shared, routes: [...shared.routes, route("other", "bot:sales")] }],
        }),
      )
      s.click(HtmlLocator.role("button", { name: "Remove Mine" }))
      s.click(HtmlLocator.role("button", { name: "Remove" })).expectExact(
        Act.make({ what: { unroute: "ra" } }),
      )
      s.resolve(Act, M.Done())
      s.resolve(LoadWebhooks, M.Loaded({ sources: [] }))
    }),
  )

  it.effect("a secret not copied yet outlives an edit, and one made for another", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Webhooks, props)
      const sources = [source("a", "Mine", "bot:ops"), source("b", "Other", "bot:ops")]
      const secret = (of: string) => ({ source: of, value: `key-${of}`, how: "" })
      const loaded = M.Loaded({ sources })
      s.resolve(LoadWebhooks, loaded)
      s.click(HtmlLocator.role("button", { name: "New secret for Mine" }))
      s.resolve(Rotate, M.Rotated({ secret: secret("a") }))
      s.resolve(LoadWebhooks, loaded)
      s.click(HtmlLocator.role("button", { name: "Edit Mine" }))
      s.click(HtmlLocator.role("button", { name: "Save" }))
      s.resolve(Save, M.Made({ at: "a", secret: null }))
      s.resolve(LoadWebhooks, loaded)
      s.expect(HtmlLocator.role("status", { name: "Secret of Mine" })).toExist()
      s.click(HtmlLocator.role("button", { name: "Other" }))
      s.click(HtmlLocator.role("button", { name: "New secret for Other" }))
      s.resolve(Rotate, M.Rotated({ secret: secret("b") }))
      s.resolve(LoadWebhooks, loaded)
      s.expect(HtmlLocator.role("status", { name: "Secret of Other" })).toExist()
      s.click(HtmlLocator.role("button", { name: "Mine" }))
      s.expect(HtmlLocator.role("status", { name: "Secret of Mine" })).toExist()
    }),
  )

  const toProject = (id: string, name: string) => ({
    ...source("a", "Tickets", null),
    routes: [{ ...route("ra", `project:${name}`), project: id }],
  })

  it("a project is told by its id, though another has the name it had", () => {
    const there = toProject("chan_1", "Axel")
    const at = there.routes[0]!
    const shown = draftOf(there, at)
    assert.strictEqual(shown.to, "project:chan_1")
    const changed = (to: string) =>
      (changesOf({ ...shown, to }, there, at) as { change: object }).change
    assert.notProperty(changed("project:chan_1"), "to")
    assert.deepInclude(changed("project:chan_2"), { to: { project: "chan_2" } })
  })

  it.effect("a webhook can go to any Duet channel or Claude project, told apart", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Webhooks, { ...props, only: null })
      s.resolve(LoadWebhooks, M.Loaded({ sources: [toProject("chan_gone", "Gone")] }))
      s.click(HtmlLocator.role("button", { name: "New webhook" }))
      // What could be read of them so far, or ever: the main one is always there.
      s.expect(HtmlLocator.role("option", { name: "Duet" })).toExist()
      s.resolve(
        LoadCoordinators,
        M.LoadedCoordinators({
          coordinators: {
            duet: ["duet:Claude", "duet:ticket-500"],
            projects: [{ id: "project:chan_t", label: "Project Ticket 500" }],
            problem: null,
          },
        }),
      )
      s.resolve(LoadEvents, M.LoadedEvents({ events: [] }))
      for (const name of ["Duet", "Duet ticket-500", "Project Ticket 500"])
        s.expect(HtmlLocator.role("option", { name })).toExist()
      // One that is gone stays what its route says until another is picked.
      s.click(HtmlLocator.role("button", { name: "Cancel" }))
      s.click(HtmlLocator.role("button", { name: "Edit Tickets" }))
      s.resolve(
        LoadCoordinators,
        M.LoadedCoordinators({ coordinators: { duet: [], projects: [], problem: "away" } }),
      )
      s.expect(HtmlLocator.role("option", { name: "Project Gone" })).toExist()
    }),
  )

  it("each says where it goes and what became of what came", () => {
    const shared = source("a", "Orders", "duet:tickets")
    assert.strictEqual(
      goesTo({ ...shared, routes: [...shared.routes, route("r2", null)] }),
      "→ Duet tickets, the log",
    )
    assert.strictEqual(nameOf({ ...shared, kind: "channel", name: "gmail-channel" }), "gmail")
    const became = (...states: Array<[string, string]>): Arrival["became"] =>
      states.map(([to, state], id) => ({ id, route: "r", to, state, outcome: "deliver" }))
    const at = new Date(now - 60_000).toISOString()
    const end = (one: Partial<Arrival>) => endOf({ at, became: [], ...one }, now)
    assert.deepStrictEqual(
      end({ became: became(["bot:ops", "delivered"], ["bot:b", "delivered"]) }),
      {
        text: "delivered",
        tone: "plain",
      },
    )
    assert.deepStrictEqual(
      end({ became: became(["bot:ops", "delivered"], ["duet:Claude", "failed"]) }),
      {
        text: "failed, delivered",
        tone: "bad",
      },
    )
    assert.strictEqual(end({}).text, "log only")
    assert.strictEqual(end({ at: "2026-01-01T00:00:00Z" }).text, "no record left")
    assert.deepStrictEqual(end({ run: { id: "run_1", status: "failed" } }), {
      text: "run failed",
      tone: "bad",
    })
  })

  it("a webhook's name becomes one a script can use, never one it has", () => {
    assert.strictEqual(bindingFor("shop-orders", []), "SHOP_ORDERS")
    assert.strictEqual(bindingFor("Shop orders", ["SHOP_ORDERS"]), "SHOP_ORDERS_2")
    assert.strictEqual(bindingFor("500 tickets", []), "HOOK_500_TICKETS")
    assert.strictEqual(bindingFor("…", []), "HOOK")
  })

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
      change: { filter: at.filter, digest: at.digest, content: "inline", instructions: null },
      auth: null,
    })
    const changed = changesOf({ ...shown, name: "Ships", auth: "github", to: "" }, there, at)
    assert.deepInclude(changed, { name: "Ships", auth: "github" })
    assert.deepInclude((changed as { change: object }).change, { name: "Ships", to: null })
    const closed = changesOf({ ...shown, auth: "" }, there, at)
    assert.deepInclude(closed, { auth: "" })
    const half = [{ field: "branch", op: "is" as const, value: " " }]
    assert.property(changesOf({ ...shown, conditions: half }, there, at), "wrong")
  })

  it("the form becomes what create_push takes, or says what is missing", () => {
    assert.deepStrictEqual(inputOf(draft), {
      input: { name: "Deploys", from: { webhook: "github" }, to: { agent: "mac/t2" } },
    })
    assert.deepInclude(
      (inputOf({ ...draft, auth: "" }) as { input: object }).input,
      { from: { job: true } },
      "made for jobs alone unless it is opened",
    )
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
