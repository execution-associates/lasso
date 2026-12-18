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

/** A resolver that counts its reads and fails while `down` is set. */
const fake = () => {
  const state = { reads: 0, down: false }
  const resolve = async (reference: string) => {
    state.reads++
    if (state.down) throw new SecretError(`1Password could not read ${reference}`)
    return `value-of-${reference}`
  }
  return { state, resolve }
}

test("a typed secret is kept, served by name and never listed with its value", async () => {
  const db = await fresh()
  const secrets = new AgentSecrets(db)
  await secrets.set({ name: "STRIPE_API_KEY", value: `  ${key}\n`, note: "Ticket 500's Stripe" })
  expect(await secrets.values({ names: ["STRIPE_API_KEY"] })).toEqual({
    values: { STRIPE_API_KEY: key },
    missing: {},
  })
  const listed = await secrets.list()
  expect(listed).toHaveLength(1)
  expect(listed[0]).toMatchObject({
    name: "STRIPE_API_KEY",
    kind: "typed",
    note: "Ticket 500's Stripe",
  })
  expect(JSON.stringify(listed)).not.toContain(key)
  // Only the value table holds it.
  const kv = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'agent_secrets'")
  expect(kv?.value).not.toContain(key)
})

test("a reference is read once an hour, shared while in flight, and shown as written", async () => {
  const db = await fresh()
  let now = 1_000_000
  const { state, resolve } = fake()
  const secrets = new AgentSecrets(db, resolve, () => now)
  await secrets.set({ name: "FAL_KEY", value: "op://Agents/fal/credential" })
  const [a, b] = await Promise.all([
    secrets.values({ names: ["FAL_KEY"] }),
    secrets.values({ names: ["FAL_KEY"] }),
  ])
  expect(a.values.FAL_KEY).toBe("value-of-op://Agents/fal/credential")
  expect(b).toEqual(a)
  expect(state.reads).toBe(1)
  await secrets.values({ names: ["FAL_KEY"] })
  expect(state.reads).toBe(1)
  now += 3600_000
  await secrets.values({ names: ["FAL_KEY"] })
  expect(state.reads).toBe(2)
  // fresh reads past the cache.
  await secrets.values({ names: ["FAL_KEY"] }, true)
  expect(state.reads).toBe(3)
  const [view] = await secrets.list()
  expect(view).toMatchObject({
    kind: "reference",
    reference: "op://Agents/fal/credential",
    served: 5,
  })
})

test("when 1Password fails, the value read before is served and the problem named", async () => {
  const db = await fresh()
  let now = 0
  const { state, resolve } = fake()
  const secrets = new AgentSecrets(db, resolve, () => now)
  await secrets.set({ name: "RUNPOD", value: "op://Agents/runpod/credential" })
  await secrets.values({ names: ["RUNPOD"] })
  state.down = true
  now += 7200_000
  const served = await secrets.values({ names: ["RUNPOD"] })
  expect(served.values.RUNPOD).toBe("value-of-op://Agents/runpod/credential")
  expect((await secrets.list())[0]?.problem).toContain("serving the value read before")
  // Never read: missing, with 1Password's reason, which names the reference only.
  await secrets.set({ name: "OTHER", value: "op://Agents/other/credential" })
  const failed = await secrets.values({ names: ["OTHER"] })
  expect(failed.values).toEqual({})
  expect(failed.missing.OTHER).toBe("1Password could not read op://Agents/other/credential")
})

test("op:// references are read unnamed; env: only through a named secret", async () => {
  const db = await fresh()
  const { resolve } = fake()
  const secrets = new AgentSecrets(db, resolve)
  const got = await secrets.values({
    references: ["op://titan/item/FIELD", "env:LASSO_DATABASE_URL", "op://only-two/parts"],
  })
  expect(got.values).toEqual({ "op://titan/item/FIELD": "value-of-op://titan/item/FIELD" })
  expect(Object.keys(got.missing).toSorted()).toEqual([
    "env:LASSO_DATABASE_URL",
    "op://only-two/parts",
  ])
  expect((await secrets.values({ names: ["NOPE"] })).missing.NOPE).toBe("no secret NOPE")
})

test("names, required values, changes and removal", async () => {
  const db = await fresh()
  const { state, resolve } = fake()
  const secrets = new AgentSecrets(db, resolve)
  await expect(secrets.set({ name: "not a name", value: "x" })).rejects.toThrow("is not a name")
  await expect(secrets.set({ name: "NEW" })).rejects.toThrow("value is required")
  await secrets.set({ name: "TOKEN", value: "op://a/b/c", note: "first" })
  await secrets.values({ names: ["TOKEN"] })
  // A note alone keeps the value and the cache.
  await secrets.set({ name: "TOKEN", note: "second" })
  await secrets.values({ names: ["TOKEN"] })
  expect(state.reads).toBe(1)
  expect((await secrets.list())[0]).toMatchObject({ note: "second", reference: "op://a/b/c" })
  // A new value is read anew.
  await secrets.set({ name: "TOKEN", value: "typed-now" })
  expect((await secrets.values({ names: ["TOKEN"] })).values.TOKEN).toBe("typed-now")
  expect((await secrets.list())[0]?.kind).toBe("typed")
  await secrets.remove("TOKEN")
  expect(await secrets.list()).toEqual([])
  expect((await secrets.values({ names: ["TOKEN"] })).missing.TOKEN).toBe("no secret TOKEN")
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

test("the values route takes names and references and answers what it could not read", async () => {
  const db = await fresh()
  const { resolve } = fake()
  const secrets = new AgentSecrets(db, resolve)
  await secrets.set({ name: "A", value: "typed-a" })
  const post = (body: unknown) =>
    serveSecretValues(
      new Request("http://lasso/api/secrets/values", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      secrets,
    )
  const ok = await post({ names: ["A"], references: ["op://v/i/f"] })
  expect(ok.status).toBe(200)
  expect(ok.headers.get("cache-control")).toBe("no-store")
  expect(await ok.json()).toEqual({
    values: { A: "typed-a", "op://v/i/f": "value-of-op://v/i/f" },
    missing: {},
  })
  const none = await post({ names: ["B"] })
  expect(none.status).toBe(404)
  expect(await none.json()).toEqual({ values: {}, missing: { B: "no secret B" } })
  expect((await post({ names: "A" })).status).toBe(400)
  const get = await serveSecretValues(new Request("http://lasso/api/secrets/values"), secrets)
  expect(get.status).toBe(405)
})

test("exec's plan: names, renames, references, and op run's variables", () => {
  const plan = planExec(["STRIPE_API_KEY", "KEY=FAL_KEY", "TOKEN=op://Agents/x/credential"], {
    HCLOUD_TOKEN: "op://Agents/h/credential",
    PATH: "/usr/bin",
    TOKEN: "op://overridden/by/item",
  })
  expect([...plan.names]).toEqual([
    ["STRIPE_API_KEY", "STRIPE_API_KEY"],
    ["KEY", "FAL_KEY"],
  ])
  expect([...plan.references]).toEqual([
    ["HCLOUD_TOKEN", "op://Agents/h/credential"],
    ["TOKEN", "op://Agents/x/credential"],
  ])
  expect(() => planExec(["9BAD"], {})).toThrow("names no variable")
  expect(() => planExec(["A=https://x"], {})).toThrow("a secret's name or an op:// reference")
})
