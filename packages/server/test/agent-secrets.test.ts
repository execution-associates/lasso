import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { agentSecretActions } from "../src/api-agent-secrets.ts"
import { refusedRoute, toolsFor } from "../src/api-server-settings.ts"
import { notActions, runAction } from "../src/actions.ts"
import { AgentSecrets, serveSecretValues } from "../src/agent-secrets.ts"
import { Sealer } from "../src/alerts.ts"
import { planExec, readerOf } from "../src/secret-cli.ts"
import { SecretError } from "../src/secrets.ts"
import { memoryStore } from "../src/store.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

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

test("a secret is kept in throne, served by name and never listed with its value", async () => {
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
    readBy: "throne",
  })
  expect(JSON.stringify(listed)).not.toContain(key)
  const kv = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'agent_secrets'")
  expect(kv?.value).not.toContain(key)
  // env: is no reference: kept as typed, read from nowhere.
  await secrets.set({ name: "ODD", value: "env:HOME" })
  expect((await secrets.values(["ODD"])).values.ODD).toBe("env:HOME")
  expect(state.reads).toBe(0)
})

test("an op:// value is read from 1Password once an hour, shared in flight, shown as written", async () => {
  const db = await fresh()
  let now = 1_000_000
  const { state, resolve } = fake()
  const secrets = new AgentSecrets(db, resolve, () => now)
  await secrets.set({ name: "FAL_KEY", value: "op://Agents/fal/credential" })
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
  await secrets.set({ name: "OTHER", value: "op://Agents/other/credential" })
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
  await expect(secrets.set({ name: "NEW", value: "op://only/two" })).rejects.toThrow(
    "op://vault/item/field",
  )
  await secrets.set({ name: "TOKEN", value: "first-value", note: "first" })
  // A note alone keeps the value.
  await secrets.set({ name: "TOKEN", note: "second" })
  expect((await secrets.values(["TOKEN"])).values.TOKEN).toBe("first-value")
  expect((await secrets.list())[0]).toMatchObject({ note: "second" })
  // To 1Password: the value throne kept goes.
  await secrets.set({ name: "TOKEN", value: "op://a/b/c" })
  expect(await db.get("SELECT name FROM secrets WHERE name = 'agent-secret:TOKEN'")).toBeUndefined()
  expect((await secrets.values(["TOKEN"])).values.TOKEN).toBe("value-of-op://a/b/c")
  // A note alone keeps the reference; a raw value brings it back into throne.
  await secrets.set({ name: "TOKEN", note: "third" })
  expect((await secrets.list())[0]?.onePassword).toBe("op://a/b/c")
  await secrets.set({ name: "TOKEN", value: "kept-again" })
  expect((await secrets.list())[0]?.onePassword).toBeUndefined()
  expect((await secrets.values(["TOKEN"])).values.TOKEN).toBe("kept-again")
  await secrets.remove("TOKEN")
  expect(await secrets.list()).toEqual([])
  expect((await secrets.values(["TOKEN"])).missing.TOKEN).toBe("no secret TOKEN")
  expect(await db.get("SELECT name FROM secrets WHERE name = 'agent-secret:TOKEN'")).toBeUndefined()
  await expect(secrets.remove("TOKEN")).rejects.toThrow("no secret TOKEN")
})

test("the actions never answer a value unasked, and change only locally", async () => {
  const db = await fresh()
  const secrets = new AgentSecrets(db)
  const actions = agentSecretActions(secrets)
  const set = actions.find((one) => one.name === "set_secret")!
  const answered = await runAction(set, { name: "K", value: key })
  expect(JSON.stringify(answered)).not.toContain(key)
  const read = actions.find((one) => one.name === "read_secret")!
  expect(JSON.stringify(await runAction(read, { name: "K" }))).not.toContain(key)
  expect(toolsFor("access", actions).map((one) => one.name)).toEqual([
    "list_secrets",
    "search_secrets",
    "read_secret",
    "unmask_secret",
    "read_login",
    "list_secret_links",
    "list_link_vaults",
    "sync_secret_links",
  ])
  expect(refusedRoute("access", "PUT", "/api/secrets", actions)).toBe("set_secret")
  // Linking and unlinking a vault decide what every session is served: local only.
  expect(refusedRoute("access", "POST", "/api/secrets/links", actions)).toBe("link_vault")
  expect(refusedRoute("access", "DELETE", "/api/secrets/links/l1", actions)).toBe("unlink_vault")
  expect(refusedRoute("access", "DELETE", "/api//secrets/K", actions)).toBe("remove_secret")
  expect(refusedRoute("local", "PUT", "/api/secrets", actions)).toBeUndefined()
  expect(notActions.some((one) => one.path === "secrets/values")).toBe(true)
})

test("the values route takes names, answers what it could not serve, and logs who read", async () => {
  const db = await fresh()
  const secrets = new AgentSecrets(db)
  await secrets.set({ name: "A", value: "typed-a" })
  const post = (body: unknown, reader?: string) =>
    serveSecretValues(
      new Request("http://throne/api/secrets/values", {
        method: "POST",
        headers: reader === undefined ? {} : { "x-throne-reader": reader },
        body: JSON.stringify(body),
      }),
      secrets,
    )
  const ok = await post({ names: ["A"] }, "t12")
  expect(ok.status).toBe(200)
  expect(ok.headers.get("cache-control")).toBe("no-store")
  expect(await ok.json()).toEqual({ values: { A: "typed-a" }, missing: {} })
  const none = await post({ names: ["B"] })
  expect(none.status).toBe(404)
  expect(await none.json()).toEqual({ values: {}, missing: { B: "no secret B" } })
  expect((await post({ names: "A" })).status).toBe(400)
  expect((await post({})).status).toBe(400)
  const get = await serveSecretValues(new Request("http://throne/api/secrets/values"), secrets)
  expect(get.status).toBe(405)
  expect((await secrets.list())[0]).toMatchObject({ served: 1, readBy: "t12" })
  await post({ names: ["A"] })
  expect((await secrets.list())[0]).toMatchObject({ served: 2, readBy: "your shell" })
})

test("a kept value is sealed in the database; one kept in the clear is sealed when read", async () => {
  const db = await fresh()
  const sealer = new Sealer(join(mkdtempSync(join(tmpdir(), "throne-seal-")), "key"))
  const secrets = new AgentSecrets(db, undefined, undefined, undefined, sealer)
  await secrets.set({ name: "STRIPE_API_KEY", value: key })
  const stored = async (name: string) =>
    (
      await db.get<{ value: string }>(
        "SELECT value FROM secrets WHERE name = ?",
        `agent-secret:${name}`,
      )
    )?.value ?? ""
  expect(await stored("STRIPE_API_KEY")).toStartWith("sealed:v1:")
  expect(await stored("STRIPE_API_KEY")).not.toContain(key)
  expect((await secrets.values(["STRIPE_API_KEY"])).values.STRIPE_API_KEY).toBe(key)
  // Written before throne sealed values: served as it was, sealed on that read.
  await db.run("INSERT INTO secrets (name, value) VALUES ('agent-secret:OLD', 'old-value')")
  await db.run(
    `UPDATE kv SET value = jsonb_set(value::jsonb, '{entries}', (value::jsonb->'entries') || '[{"name":"OLD","updatedAt":"2026-12-01T00:00:00.000Z"}]'::jsonb)::text WHERE key = 'agent_secrets'`,
  )
  expect((await secrets.values(["OLD"])).values.OLD).toBe("old-value")
  expect(await stored("OLD")).toStartWith("sealed:")
  // reseal() seals whatever is left in the clear, at start.
  await db.run("INSERT INTO secrets (name, value) VALUES ('agent-secret:LEFT', 'left-value')")
  expect(await secrets.reseal()).toBe(1)
  expect(await stored("LEFT")).not.toContain("left-value")
  expect(await secrets.reseal()).toBe(0)
  // Another key cannot open them: named as a problem, never served wrong.
  const stranger = new Sealer(join(mkdtempSync(join(tmpdir(), "throne-seal-")), "key"))
  const other = new AgentSecrets(db, undefined, undefined, undefined, stranger)
  expect((await other.values(["STRIPE_API_KEY"])).missing.STRIPE_API_KEY).toContain(
    "a key throne no longer has",
  )
})

test("the CLI names its reader: a session's terminal, a bot, else your shell", () => {
  expect(readerOf({ HC_TERMINAL_ID: " t7 " })).toBe("t7")
  expect(readerOf({ HC_TERMINAL_ID: "t9", THRONE_BOT: "stub" })).toBe("bot stub (t9)")
  expect(readerOf({ THRONE_BOT: "stub" })).toBe("bot stub")
  expect(readerOf({})).toBe("your shell")
})

test("exec's plan: names and renames", () => {
  expect([...planExec(["STRIPE_API_KEY", "KEY=FAL_KEY"])]).toEqual([
    ["STRIPE_API_KEY", "STRIPE_API_KEY"],
    ["KEY", "FAL_KEY"],
  ])
  expect(() => planExec(["9BAD"])).toThrow("names no variable")
  expect(() => planExec(["A=op://x/y/z"])).toThrow("not a secret's name")
})

/** A 1Password item, as `op item get --format json` gives it. */
const item = (fields: Array<{ label: string; value?: string; section?: string }>) => ({
  id: "itm123",
  title: "titan/global",
  vault: { id: "vlt456", name: "titan" },
  fields: fields.map((one, n) => ({
    id: `f${n}`,
    label: one.label,
    ...(one.value === undefined ? {} : { value: one.value }),
    ...(one.section === undefined
      ? {}
      : { section: { id: `s-${one.section}`, label: one.section } }),
  })),
})

test("an item's fields come in as references in one change, and are read an item at a time", async () => {
  const db = await fresh()
  const { state, resolve } = fake()
  let itemReads = 0
  const global = item([
    { label: "STRIPE_API_KEY", value: "sk_live_aaaaaaaaaaaa" },
    { label: "RUNPOD_API_KEY", value: "rp_bbbbbbbbbbbb" },
    { label: "not a name", value: "x" },
    { label: "EMPTY", value: "" },
    { label: "notesPlain", value: "notes" },
  ])
  const secrets = new AgentSecrets(
    db,
    resolve,
    undefined,
    undefined,
    undefined,
    async (vault, id) => {
      itemReads++
      expect([vault, id]).toEqual(["vlt456", "itm123"])
      return global
    },
  )
  await secrets.set({ name: "RUNPOD_API_KEY", value: "kept-before-import" })
  const before = await secrets.revision()
  // By the item's name: what is kept refers to its ids, which a rename leaves.
  itemReads = -1
  const done = await new AgentSecrets(db, resolve, undefined, undefined, undefined, async () => {
    itemReads++
    return global
  }).importItem("titan", "titan/global")
  expect(done.added).toEqual(["STRIPE_API_KEY"])
  expect(done.skipped.map((one) => one.field)).toEqual([
    "RUNPOD_API_KEY",
    "not a name",
    "EMPTY",
    "notesPlain",
  ])
  expect(await secrets.revision()).not.toBe(before)
  const stripe = (await secrets.entries()).find((one) => one.name === "STRIPE_API_KEY")!
  expect(stripe.onePassword).toBe("op://vlt456/itm123/STRIPE_API_KEY")
  expect(stripe.note).toBe("from 1Password: titan/global")
  // Two more fields of the same item: one read of the item for all three, no op read.
  await secrets.set({ name: "A_KEY", value: "op://vlt456/itm123/RUNPOD_API_KEY" })
  await secrets.set({ name: "B_KEY", value: "op://vlt456/itm123/f0" })
  itemReads = 0
  const got = await secrets.values(["STRIPE_API_KEY", "A_KEY", "B_KEY", "RUNPOD_API_KEY"])
  expect(got.values).toEqual({
    STRIPE_API_KEY: "sk_live_aaaaaaaaaaaa",
    A_KEY: "rp_bbbbbbbbbbbb",
    B_KEY: "sk_live_aaaaaaaaaaaa",
    RUNPOD_API_KEY: "kept-before-import",
  })
  expect(itemReads).toBe(1)
  expect(state.reads).toBe(0)
  // Cached: the next read asks 1Password nothing.
  await secrets.values(["STRIPE_API_KEY", "A_KEY"])
  expect(itemReads).toBe(1)
})

test("a field the item read does not have is read on its own, and an item that fails falls back", async () => {
  const db = await fresh()
  const { state, resolve } = fake()
  let down = false
  const secrets = new AgentSecrets(db, resolve, undefined, undefined, undefined, async () => {
    if (down) throw new SecretError("1Password could not read op://v/i")
    return item([{ label: "ONE", value: "one-value" }])
  })
  await secrets.set({ name: "ONE", value: "op://v/i/ONE" })
  await secrets.set({ name: "TWO", value: "op://v/i/TWO" })
  expect((await secrets.values(["ONE", "TWO"])).values).toEqual({
    ONE: "one-value",
    TWO: "value-of-op://v/i/TWO",
  })
  expect(state.reads).toBe(1)
  down = true
  const later = new AgentSecrets(db, resolve, undefined, undefined, undefined, async () => {
    throw new SecretError("down")
  })
  expect((await later.values(["ONE", "TWO"])).values).toEqual({
    ONE: "value-of-op://v/i/ONE",
    TWO: "value-of-op://v/i/TWO",
  })
})

test("search_secrets finds by words in name, note or reference, best first, and import is the local listener's", async () => {
  const db = await fresh()
  const { resolve } = fake()
  const secrets = new AgentSecrets(db, resolve)
  for (const [name, note] of [
    ["STRIPE_API_KEY", "Ticket 500's Stripe"],
    ["STRIPE", "the old one"],
    ["STRIPE_WEBHOOK_SECRET", ""],
    ["RUNPOD_API_KEY", "GPU pods"],
    ["OCAI_KEY", "stripe for OCAI"],
  ] as const) {
    await secrets.set({ name, value: `value-for-${name}`, note })
  }
  const actions = agentSecretActions(secrets)
  const search = actions.find((one) => one.name === "search_secrets")!
  const found = (await runAction(search, { query: "stripe" })) as {
    total: number
    secrets: Array<{ name: string }>
  }
  expect(found.total).toBe(4)
  expect(found.secrets.map((one) => one.name)).toEqual([
    "STRIPE",
    "STRIPE_API_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "OCAI_KEY",
  ])
  const keyed = (await runAction(search, { query: "stripe key", limit: "1" })) as typeof found
  expect(keyed.total).toBe(2)
  expect(keyed.secrets.map((one) => one.name)).toEqual(["STRIPE_API_KEY"])
  expect(JSON.stringify(found)).not.toContain("value-for")
  expect(refusedRoute("access", "POST", "/api/secrets/import", actions)).toBe("import_secrets")
  expect(refusedRoute("bots", "POST", "/api/secrets/import", actions)).toBe("import_secrets")
  expect(refusedRoute("access", "GET", "/api/secrets/search", actions)).toBeUndefined()
})

test("a label two fields share is imported by field id, and a path two fields answer to is left to op read", async () => {
  const db = await fresh()
  const { state, resolve } = fake()
  const twice = {
    id: "itm1",
    title: "Login",
    vault: { id: "vlt1" },
    fields: [
      { id: "password", label: "PASSWORD", value: "built-in-one" },
      { id: "custom9", label: "PASSWORD", value: "custom-one" },
      // Its label is another field's id: "password" names two fields.
      { id: "abc", label: "password", value: "third-one" },
      { id: "TOKEN", label: "TOKEN", value: "token-one" },
    ],
  }
  const secrets = new AgentSecrets(db, resolve, undefined, undefined, undefined, async () => twice)
  const done = await secrets.importItem("vlt1", "itm1", "X_")
  expect(done.added).toEqual(["X_PASSWORD", "X_password", "X_TOKEN"])
  expect(done.skipped).toEqual([{ field: "PASSWORD", why: "X_PASSWORD is kept already" }])
  const kept = new Map((await secrets.entries()).map((one) => [one.name, one.onePassword]))
  // PASSWORD is not one field's: the reference names the first by its id.
  expect(kept.get("X_PASSWORD")).toBe("op://vlt1/itm1/password")
  expect(kept.get("X_TOKEN")).toBe("op://vlt1/itm1/TOKEN")
  // "password" is the first field's id too: the third is named by its own id.
  expect(kept.get("X_password")).toBe("op://vlt1/itm1/abc")
  const got = await secrets.values(["X_PASSWORD", "X_TOKEN"])
  // "password" is the first field's id and the third's label: op read settles it.
  expect(got.values.X_PASSWORD).toBe("value-of-op://vlt1/itm1/password")
  expect(got.values.X_TOKEN).toBe("token-one")
  expect(state.reads).toBe(1)
})
