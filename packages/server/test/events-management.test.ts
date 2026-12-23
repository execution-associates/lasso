import { expect, test } from "bun:test"
import { runAction } from "../src/actions.ts"
import { BotToolTokens } from "../src/bot-tools.ts"
import { Gateway } from "../src/gateway/catalog.ts"
import { managedActions } from "../src/gateway/events/management.ts"
import type { Runtime, Target } from "../src/gateway/events/model.ts"
import { policyActions } from "../src/gateway/events/policy.ts"
import { checkpoint, get, retire } from "../src/gateway/events/store.ts"
import { botCaller, gatewayContext } from "../src/gateway/http.ts"
import { type Caller, owner } from "../src/gateway/registry.ts"
import { memoryStore } from "../src/store.ts"

test("concurrent managed registrations preserve checkpoints and never transfer items to replacement targets", async () => {
  const db = await memoryStore()
  const gateway = await Gateway.open(db, { origins: () => [] })
  try {
    const bot = { kind: "bot" as const, name: "watch", id: "first" }
    const agent = {
      kind: "agent" as const,
      address: "t1",
      program: "omp",
      owner: "first",
      createdMs: 1,
    }
    const targets = new Map<string, Target>([
      ["bot:watch", bot],
      ["agent:t1", agent],
    ])
    const rt: Runtime = {
      db,
      gateway,
      admins: () => [],
      target: async (principal) => targets.get(principal),
      connected: () => true,
      held: () => true,
      poke() {},
      abort() {},
    }
    const actions = [...managedActions(rt), ...policyActions(rt)]
    const call = (caller: Caller | undefined, tool: string, args: Record<string, unknown> = {}) =>
      gatewayContext.run(caller, () =>
        runAction(
          actions.find((a) => a.name === tool)!,
          args,
        ),
      )
    const name = "lasso.job.run_status"
    const grants = [...targets.keys()].map((principal) => ({ principal, name, webhook: false }))
    const grant = (enabled: boolean) =>
      call(owner, "set_mcp_event_policy", {
        allowedUrls: [],
        grants: enabled ? grants : [],
        agentsDefault: "custom",
        botsDefault: "custom",
      })
    const tokens = new BotToolTokens(db)
    const watcher = botCaller("watch", await tokens.keep("watch"))
    const worker = { ...owner, principal: "agent:t1" }
    const subscribe = "subscribe_mcp_event"
    const list = "list_mcp_event_subscriptions"
    const read = "read_mcp_event"
    const remove = "unsubscribe_mcp_event"
    await grant(false)
    await expect(call(undefined, list)).rejects.toMatchObject({ status: 403 })
    await expect(call(owner, subscribe, { name })).rejects.toMatchObject({ status: 400 })
    await expect(call(owner, subscribe, { name, target: { bot: "watch" } })).rejects.toMatchObject({
      status: 403,
    })
    await grant(true)
    await expect(call(watcher, subscribe, { name, target: { agent: "t1" } })).rejects.toMatchObject(
      { status: 403 },
    )
    await expect(call(worker, subscribe, { name, arguments: { jobId: 1 } })).rejects.toMatchObject({
      status: 400,
    })
    const [first, second] = await Promise.all([
      call(watcher, subscribe, { name }),
      call(watcher, subscribe, { name, arguments: {}, mode: "auto" }),
    ])
    const { id } = first as { id: string }
    expect(second).toMatchObject({ id, mode: "push" })
    await expect(call(watcher, subscribe, { name, maxAgeMs: 0 })).rejects.toMatchObject({
      status: 409,
    })
    const event = {
      name,
      eventId: "event",
      timestamp: new Date().toISOString(),
      data: { jobId: "job", runId: "run", status: "queued" },
    }
    const sub = (await get(rt, id))!
    await checkpoint(rt, sub, [{ ...event, cursor: "opaque" }], "checkpoint", false)
    const { seq } = (await db.get<{ seq: number }>(
      "SELECT seq FROM mcp_event_items WHERE subscription=?",
      id,
    ))!
    expect(await call(watcher, list)).toMatchObject({ subscriptions: [{ id, pendingSeqs: [seq] }] })
    expect(await call(worker, list)).toEqual({ subscriptions: [] })
    await expect(call(worker, read, { seq })).rejects.toMatchObject({ status: 404 })
    await expect(call(worker, remove, { id })).rejects.toMatchObject({ status: 404 })
    await grant(false)
    expect(await call(watcher, list)).toEqual({ subscriptions: [] })
    await expect(call(watcher, read, { seq })).rejects.toMatchObject({ status: 403 })
    await expect(call(owner, read, { seq })).rejects.toMatchObject({ status: 403 })
    await retire(rt, sub, "blocked", "forbidden")
    await grant(true)
    const renewed = botCaller("watch", await tokens.keep("watch"))
    await expect(call(watcher, list)).rejects.toMatchObject({ status: 403 })
    expect(await call(renewed, list)).toEqual({ subscriptions: [] })
    await expect(call(renewed, read, { seq })).rejects.toMatchObject({ status: 403 })
    expect(await call(renewed, subscribe, { name })).toMatchObject({ id, state: "starting" })
    expect((await get(rt, id))?.cursor).toBe("checkpoint")
    expect(await call(renewed, read, { seq: String(seq) })).toEqual({ untrusted: true, event })
    targets.set("bot:watch", { ...bot, id: "replacement" })
    expect(await call(renewed, list)).toEqual({ subscriptions: [] })
    await expect(call(renewed, read, { seq })).rejects.toMatchObject({ status: 404 })
    await expect(call(renewed, remove, { id })).rejects.toMatchObject({ status: 404 })
    await call(owner, remove, { id })
    await expect(call(owner, read, { seq })).rejects.toMatchObject({ status: 404 })

    const managed = (await call(owner, subscribe, { name, target: { agent: "t1" } })) as {
      id: string
    }
    expect(await call(worker, list)).toMatchObject({ subscriptions: [{ id: managed.id }] })
    targets.set("agent:t1", { ...agent, createdMs: 2 })
    expect(await call(worker, list)).toEqual({ subscriptions: [] })
    await expect(call(worker, remove, { id: managed.id })).rejects.toMatchObject({ status: 404 })
  } finally {
    gateway.stop()
    await db.close()
  }
})
