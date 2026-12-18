import { afterEach, expect, test } from "bun:test"
import type { Db } from "@lasso/chat-server/pg"
import { agentSecretActions } from "../src/api-agent-secrets.ts"
import { refusedRoute, toolsFor } from "../src/api-server-settings.ts"
import { notActions, runAction } from "../src/actions.ts"
import { AgentSecrets, serveSecretValues } from "../src/agent-secrets.ts"
import { botAccess } from "../src/bot-tools.ts"
import { planExec } from "../src/secret-cli.ts"
import { SecretError } from "../src/secrets.ts"
import { memoryStore } from "../src/store.ts"

const key = "sk-live-0123456789abcdef"

const opened: Array<Db> = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  opened.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

/** A 1Password that counts its reads and fails while `down` is set. */
const fake = () => {
  const state = { reads: 0, down: false }
  const resolve = async (reference: string) => {
    state.reads++
    if (state.down) throw new SecretError(`1Password could not read ${reference}`)
    return `value-of-${reference}`
  }
  return { state, resolve }
}

test("a secret is kept in lasso, served by name and never listed with its value", async () => {
  const db = await fresh()
  let now = 1_000_000
  const { state, resolve } = fake()
  const secrets = new AgentSecrets(db, resolve, () => now)
  await secrets.set({ name: "STRIPE_API_KEY", value: `  ${key}\n`, note: "Ticket 500's Stripe" })
  expect(await secrets.values(["STRIPE_API_KEY"])).toEqual({
    values: { STRIPE_API_KEY: key },
    missing: {},
  })
  now += 1000
  await secrets.values(["STRIPE_API_KEY"])
  const listed = await secrets.list()
  expect(listed).toHaveLength(1)
  expect(listed[0]).toEqual({
    name: "STRIPE_API_KEY",
    note: "Ticket 500's Stripe",
    updatedAt: new Date(1_000_000).toISOString(),
    served: 2,
    readAt: new Date(now).toISOString(),
  })
  expect(JSON.stringify(listed)).not.toContain(key)
  const kv = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'agent_secrets'")
  expect(kv?.value).not.toContain(key)
  // A value that looks like a reference is a value: nothing is read from 1Password.
  await secrets.set({ name: "ODD", value: "op://Agents/fal/credential" })
  expect((await secrets.values(["ODD"])).values.ODD).toBe("op://Agents/fal/credential")
  expect(state.reads).toBe(0)
})

test("one set to 1Password is read once an hour, shared in flight, and shown as written", async () => {
  const db = await fresh()
  let now = 1_000_000
  const { state, resolve } = fake()
  const secrets = new AgentSecrets(db, resolve, () => now)
  await secrets.set({ name: "FAL_KEY", onePassword: "op://Agents/fal/credential" })
  const [a, b] = await Promise.all([secrets.values(["FAL_KEY"]), secrets.values(["FAL_KEY"])])
  expect(a.values.FAL_KEY).toBe("value-of-op://Agents/fal/credential")
  expect(b).toEqual(a)
  expect(state.reads).toBe(1)
  await secrets.values(["FAL_KEY"])
  expect(state.reads).toBe(1)
  now += 3600_000
  await secrets.values(["FAL_KEY"])
  expect(state.reads).toBe(2)
  await secrets.values(["FAL_KEY"], true)
  expect(state.reads).toBe(3)
  expect((await secrets.list())[0]).toMatchObject({
    onePassword: "op://Agents/fal/credential",
    served: 5,
  })
  // Failing later, the value read before is served and the problem named.
  state.down = true
  now += 7200_000
  expect((await secrets.values(["FAL_KEY"])).values.FAL_KEY).toBe(
    "value-of-op://Agents/fal/credential",
  )
  expect((await secrets.list())[0]?.problem).toContain("serving the value read before")
  await secrets.set({ name: "OTHER", onePassword: "op://Agents/other/credential" })
  expect((await secrets.values(["OTHER"])).missing.OTHER).toBe(
    "1Password could not read op://Agents/other/credential",
  )
})

test("names, required values, switching where a value lives, and removal", async () => {
  const db = await fresh()
  const { resolve } = fake()
  const secrets = new AgentSecrets(db, resolve)
  await expect(secrets.set({ name: "not a name", value: "x" })).rejects.toThrow("is not a name")
  await expect(secrets.set({ name: "NEW" })).rejects.toThrow("value is required")
  await expect(secrets.set({ name: "NEW", onePassword: "op://only/two" })).rejects.toThrow(
    "op://vault/item/field",
  )
  await expect(secrets.set({ name: "NEW", value: "x", onePassword: "op://a/b/c" })).rejects.toThrow(
    "not both",
  )
  await secrets.set({ name: "TOKEN", value: "first-value", note: "first" })
  // A note alone keeps the value.
  await secrets.set({ name: "TOKEN", note: "second" })
  expect((await secrets.values(["TOKEN"])).values.TOKEN).toBe("first-value")
  expect((await secrets.list())[0]).toMatchObject({ note: "second" })
  // To 1Password: the value lasso kept goes.
  await secrets.set({ name: "TOKEN", onePassword: "op://a/b/c" })
  expect(await db.get("SELECT name FROM secrets WHERE name = 'agent-secret:TOKEN'")).toBeUndefined()
  expect((await secrets.values(["TOKEN"])).values.TOKEN).toBe("value-of-op://a/b/c")
  // Back to lasso needs a value.
  await expect(secrets.set({ name: "TOKEN", onePassword: "" })).rejects.toThrow(
    "give a value to keep in lasso",
  )
  await secrets.set({ name: "TOKEN", value: "kept-again" })
  expect((await secrets.list())[0]?.onePassword).toBeUndefined()
  expect((await secrets.values(["TOKEN"])).values.TOKEN).toBe("kept-again")
  await secrets.remove("TOKEN")
  expect(await secrets.list()).toEqual([])
  expect((await secrets.values(["TOKEN"])).missing.TOKEN).toBe("no secret TOKEN")
  expect(await db.get("SELECT name FROM secrets WHERE name = 'agent-secret:TOKEN'")).toBeUndefined()
  await expect(secrets.remove("TOKEN")).rejects.toThrow("no secret TOKEN")
})

test("the actions never answer a value, change only locally, and are no bot's", async () => {
  const db = await fresh()
  const secrets = new AgentSecrets(db)
  const actions = agentSecretActions(secrets)
  const set = actions.find((one) => one.name === "set_secret")!
  const answered = await runAction(set, { name: "K", value: key })
  expect(JSON.stringify(answered)).not.toContain(key)
  expect(toolsFor("access", actions).map((one) => one.name)).toEqual(["list_secrets"])
  expect(toolsFor("local", actions)).toHaveLength(3)
  expect(refusedRoute("access", "PUT", "/api/secrets", actions)).toBe("set_secret")
  expect(refusedRoute("access", "DELETE", "/api//secrets/K", actions)).toBe("remove_secret")
  expect(refusedRoute("local", "PUT", "/api/secrets", actions)).toBeUndefined()
  for (const one of actions) expect(botAccess[one.name]).toBe("admin")
  expect(notActions.some((one) => one.path === "secrets/values")).toBe(true)
})

test("the values route takes names and answers what it could not serve", async () => {
  const db = await fresh()
  const secrets = new AgentSecrets(db)
  await secrets.set({ name: "A", value: "typed-a" })
  const post = (body: unknown) =>
    serveSecretValues(
      new Request("http://lasso/api/secrets/values", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      secrets,
    )
  const ok = await post({ names: ["A"] })
  expect(ok.status).toBe(200)
  expect(ok.headers.get("cache-control")).toBe("no-store")
  expect(await ok.json()).toEqual({ values: { A: "typed-a" }, missing: {} })
  const none = await post({ names: ["B"] })
  expect(none.status).toBe(404)
  expect(await none.json()).toEqual({ values: {}, missing: { B: "no secret B" } })
  expect((await post({ names: "A" })).status).toBe(400)
  expect((await post({})).status).toBe(400)
  const get = await serveSecretValues(new Request("http://lasso/api/secrets/values"), secrets)
  expect(get.status).toBe(405)
})

test("exec's plan: names and renames", () => {
  expect([...planExec(["STRIPE_API_KEY", "KEY=FAL_KEY"])]).toEqual([
    ["STRIPE_API_KEY", "STRIPE_API_KEY"],
    ["KEY", "FAL_KEY"],
  ])
  expect(() => planExec(["9BAD"])).toThrow("names no variable")
  expect(() => planExec(["A=op://x/y/z"])).toThrow("not a secret's name")
})
