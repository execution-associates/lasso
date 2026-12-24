import { expect, test } from "bun:test"
import { runAction } from "../src/actions.ts"
import { refusedRoute, toolsFor } from "../src/api-server-settings.ts"
import { botAccess, BotToolTokens } from "../src/bot-tools.ts"
import { Gateway } from "../src/gateway/catalog.ts"
import type { Runtime } from "../src/gateway/events/model.ts"
import { permitted, policy, policyActions } from "../src/gateway/events/policy.ts"
import { botCaller, gatewayContext } from "../src/gateway/http.ts"
import { owner } from "../src/gateway/registry.ts"
import { memoryStore } from "../src/store.ts"

test("event grants are local, exact and cannot outlive a bot token or admin membership", async () => {
  const db = await memoryStore()
  try {
    const admins = ["admin@example.org"]
    const rt: Runtime = {
      db,
      gateway: await Gateway.open(db, { origins: () => [] }),
      admins: () => admins,
      held: () => true,
      connected: () => true,
      target: async (principal) =>
        principal === "bot:watch" ? { kind: "bot", name: "watch", id: "42" } : undefined,
      poke() {},
      abort() {},
    }
    const actions = policyActions(rt)
    expect(refusedRoute("access", "PUT", "/api/mcp%2Devents//policy/", actions)).toBe(
      "set_mcp_event_policy",
    )
    // The policy changes on this machine alone; a server's switch is an admin's anywhere, never a bot's.
    expect(toolsFor("access", actions).map((one) => one.name)).toEqual([
      "get_mcp_event_servers",
      "set_mcp_event_server",
    ])
    for (const { name } of actions) expect(botAccess[name]).toBe("admin")
    const access = { ...owner, access: true, email: "admin@example.org" }
    const tokens = new BotToolTokens(db)
    const token = await tokens.keep("watch")
    const bot = botCaller("watch", token)
    const name = "lasso.job.run_status"
    const grant = { principal: "bot:watch", name, webhook: true }
    const config = {
      allowedUrls: ["https://example.org/receiver"],
      grants: [grant],
      agentsDefault: "custom",
      botsDefault: "custom",
    }
    const set = (value: Record<string, unknown>) =>
      gatewayContext.run(owner, () => runAction(actions[0]!, value))
    // With no word from the owner, whoever may use a server may take its events, never send them out.
    const alerts = {
      ...rt,
      gateway: {
        registry: {
          all: () => [{ id: "alerts", enabled: true }],
          allowed: () => true,
        },
      } as unknown as Gateway,
    }
    expect(await permitted(alerts, bot, "alerts", "incident.created")).toBe(true)
    expect(await permitted(alerts, bot, "alerts", "incident.created", true)).toBe(false)
    // Throne's own tell of every agent and job: an agent's, not a bot's unless granted.
    expect(await permitted(rt, { ...owner, principal: "agent:t1" }, null, name)).toBe(true)
    expect(await permitted(rt, bot, null, name)).toBe(false)
    await expect(gatewayContext.run(access, () => runAction(actions[0]!, config))).rejects.toThrow()
    await expect(set({ ...config, grants: [{ ...grant, principal: "bot:*" }] })).rejects.toThrow()
    await expect(set({ ...config, callbackOrigin: "https://127.0.0.1" })).rejects.toThrow()
    await set(config)
    expect(await permitted(rt, owner, null, name, true)).toBe(false)
    expect(await permitted(rt, access, null, name, true)).toBe(true)
    admins.length = 0
    expect(await permitted(rt, access, null, name, true)).toBe(false)
    expect(await permitted(rt, bot, null, name, true)).toBe(true)
    expect(await permitted(rt, bot, null, "lasso.agent.status")).toBe(false)
    await tokens.keep("watch")
    expect(await permitted(rt, bot, null, name, true)).toBe(false)
    await set({ allowedUrls: [], grants: [], agentsDefault: "custom", botsDefault: "custom" })
    const again = botCaller("watch", await tokens.keep("watch"))
    expect(await permitted(rt, again, null, name)).toBe(false)
    await set({ allowedUrls: [], grants: [] })
    expect(await permitted(alerts, again, "alerts", "incident.created")).toBe(true)
    // An open default is still only for a server the caller may use, and not one switched off.
    expect(await permitted(rt, again, "nowhere", "x")).toBe(false)
    const servers = (id: string, on: boolean) =>
      gatewayContext.run(owner, () =>
        runAction(
          actions.find((one) => one.name === "set_mcp_event_server")!,
          { id, on },
        ),
      )
    await Promise.all([servers("a", false), servers("b", false)])
    expect((await policy(rt)).serversOff?.toSorted()).toEqual(["a", "b"])
    await Promise.all([servers("a", true), servers("b", true)])
    expect((await policy(rt)).serversOff).toEqual([])
    await set({ allowedUrls: [], grants: [] })
    expect(await policy(rt)).toEqual({ allowedUrls: [], grants: [], pollFloorMs: 1000 })
  } finally {
    await db.close()
  }
})
