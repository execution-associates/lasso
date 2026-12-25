import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { AsyncLocalStorage } from "node:async_hooks"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentSecrets } from "../src/agent-secrets.ts"
import { agentSecretActions } from "../src/api-agent-secrets.ts"
import { runAction } from "../src/actions.ts"
import { SecretLinks } from "../src/secret-links.ts"
import { OnePassword } from "../src/secret-providers/onepassword.ts"
import { memoryStore } from "../src/store.ts"
import { fromBase32, parseTotp, totp } from "../src/totp.ts"
import { fakeOp, type FakeVaults } from "./fake-op.ts"

const opened: Array<Db> = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

/** RFC 6238's seed, "12345678901234567890", in base32. */
const rfcSeed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

const vaults = (): FakeVaults => ({
  vaults: [
    { id: "v-titan", name: "titan" },
    { id: "v-agents", name: "Agents" },
  ],
  items: [
    {
      id: "i-global",
      title: "titan/global",
      version: 1,
      category: "API_CREDENTIAL",
      vault: { id: "v-titan", name: "titan" },
      fields: [
        { id: "f-stripe", label: "STRIPE_KEY", type: "CONCEALED", value: "sk-live-stripe-0001" },
        { id: "f-fal", label: "FAL_KEY", type: "CONCEALED", value: "fal-key-00000001" },
        { id: "notesPlain", label: "notesPlain", purpose: "NOTES", value: "" },
        { id: "f-bad", label: "not a name", type: "STRING", value: "x" },
      ],
    },
    {
      id: "i-github",
      title: "GitHub",
      version: 3,
      category: "LOGIN",
      vault: { id: "v-agents", name: "Agents" },
      urls: [{ href: "https://github.com/login", primary: true }],
      additional_information: "octocat",
      fields: [
        {
          id: "username",
          label: "username",
          purpose: "USERNAME",
          type: "STRING",
          value: "octocat",
        },
        {
          id: "password",
          label: "password",
          purpose: "PASSWORD",
          type: "CONCEALED",
          value: "hunter2-hunter2",
        },
        {
          id: "TOTP_x",
          label: "one-time password",
          type: "OTP",
          value: `otpauth://totp/GitHub?secret=${rfcSeed}`,
        },
      ],
    },
  ],
  calls: {},
})

const setup = async () => {
  const db = await memoryStore()
  opened.push(db)
  const state = vaults()
  const argvs: string[][] = []
  const provider = new OnePassword(mkdtempSync(join(tmpdir(), "throne-op-")), async (argv) => {
    argvs.push([...argv])
    return fakeOp(state, argv)
  })
  let now = 59_000
  const links = new SecretLinks(db, [provider], undefined, () => now)
  const secrets = new AgentSecrets(
    db,
    async (ref) => `read-${ref}`,
    () => now,
  )
  secrets.useLinks(links)
  return { db, state, argvs, links, secrets, tick: (ms: number) => (now += ms) }
}

test("TOTP matches RFC 6238's SHA-1 vectors and reads otpauth URIs", () => {
  const spec = { secret: fromBase32(rfcSeed), digits: 8, period: 30, algorithm: "sha1" as const }
  expect(totp(spec, 59_000)).toEqual({ code: "94287082", secondsLeft: 1 })
  expect(totp(spec, 1111111109_000).code).toBe("07081804")
  expect(totp(spec, 20000000000_000).code).toBe("65353130")
  expect(parseTotp(`otpauth://totp/x?secret=${rfcSeed}&digits=8`)).toMatchObject({
    digits: 8,
    period: 30,
  })
  expect(parseTotp("otpauth://hotp/x?secret=AAAA")).toBeUndefined()
  expect(parseTotp("not base32 !")).toBeUndefined()
})

test("a linked item's fields are served, synced by version, and only changes are read", async () => {
  const { state, links, secrets, tick } = await setup()
  await links.link({ provider: "1password", vault: "titan", item: "titan/global", mode: "keys" })
  expect((await secrets.values(["STRIPE_KEY", "FAL_KEY"])).values).toEqual({
    STRIPE_KEY: "sk-live-stripe-0001",
    FAL_KEY: "fal-key-00000001",
  })
  const listed = await secrets.list()
  expect(listed.map((one) => one.name).sort()).toEqual(["FAL_KEY", "STRIPE_KEY"])
  expect(listed[0]?.linked).toMatchObject({ vault: "titan", item: "titan/global" })
  expect(JSON.stringify(listed)).not.toContain("sk-live")

  // Nothing changed: one list, no read.
  state.calls = {}
  tick(300_000)
  await links.sync()
  expect(state.calls).toEqual({ "item list": 1 })

  // Changed in 1Password: a field added, one removed, a value changed.
  const item = state.items[0]!
  item.fields = item.fields.filter((one) => one.id !== "f-fal")
  item.fields.push({ id: "f-new", label: "NEW_KEY", type: "CONCEALED", value: "brand-new-value" })
  item.fields[0]!.value = "sk-live-stripe-0002"
  item.version++
  state.calls = {}
  await links.sync()
  expect(state.calls).toEqual({ "item list": 1, "item get": 1 })
  const got = await secrets.values(["STRIPE_KEY", "FAL_KEY", "NEW_KEY"])
  expect(got.values).toEqual({ STRIPE_KEY: "sk-live-stripe-0002", NEW_KEY: "brand-new-value" })
  expect(got.missing.FAL_KEY).toBe("no secret FAL_KEY")
  // Served from what was read: no call.
  expect(state.calls).toEqual({ "item list": 1, "item get": 1 })
})

test("changing and removing a linked secret change its vault; a new name stays in throne", async () => {
  const { state, argvs, links, secrets } = await setup()
  await links.link({ provider: "1password", vault: "v-titan", item: "i-global", mode: "keys" })
  await secrets.set({ name: "STRIPE_KEY", value: "sk-live-rotated-77", note: "Stripe" })
  expect(state.items[0]!.fields.find((one) => one.id === "f-stripe")?.value).toBe(
    "sk-live-rotated-77",
  )
  // The value went in a template file, never on a command line.
  expect(argvs.flat().join(" ")).not.toContain("sk-live-rotated-77")
  expect((await secrets.values(["STRIPE_KEY"])).values.STRIPE_KEY).toBe("sk-live-rotated-77")
  expect((await secrets.list()).find((one) => one.name === "STRIPE_KEY")?.note).toBe("Stripe")
  await expect(secrets.set({ name: "STRIPE_KEY", value: "op://a/b/c" })).rejects.toThrow(
    "cannot be pointed at another reference",
  )

  await secrets.set({ name: "LOCAL_ONLY", value: "kept-in-throne-1" })
  expect(JSON.stringify(state.items)).not.toContain("kept-in-throne-1")

  await secrets.remove("FAL_KEY")
  expect(state.items[0]!.fields.some((one) => one.id === "f-fal")).toBe(false)
  expect((await secrets.list()).map((one) => one.name).sort()).toEqual(["LOCAL_ONLY", "STRIPE_KEY"])
})

test("a name throne keeps wins, and an imported reference becomes the link's", async () => {
  const { state, links, secrets } = await setup()
  await secrets.set({
    name: "STRIPE_KEY",
    value: "op://v-titan/i-global/STRIPE_KEY",
    note: "imported",
  })
  await secrets.set({ name: "FAL_KEY", value: "my-own-fal-key" })
  await links.link({ provider: "1password", vault: "titan", item: "i-global", mode: "keys" })
  // Throne's own FAL_KEY is served; the linked one is listed with why not.
  expect((await secrets.values(["FAL_KEY"])).values.FAL_KEY).toBe("my-own-fal-key")
  expect(
    (await secrets.list()).find((one) => one.linked && one.name === "FAL_KEY")?.problem,
  ).toContain("throne keeps its own")
  expect(await secrets.adoptLinked()).toEqual(["STRIPE_KEY"])
  const stripe = (await secrets.list()).filter((one) => one.name === "STRIPE_KEY")
  expect(stripe).toHaveLength(1)
  expect(stripe[0]).toMatchObject({ note: "imported", linked: { item: "titan/global" } })
  state.calls = {}
  expect((await secrets.values(["STRIPE_KEY"])).values.STRIPE_KEY).toBe("sk-live-stripe-0001")
  expect(state.calls).toEqual({})
})

test("logins are read when asked for, their codes computed by throne", async () => {
  const { db, state, links, secrets } = await setup()
  await links.link({ provider: "1password", vault: "Agents", mode: "logins" })
  // Linking lists the vault; no login is read until asked for.
  expect(state.calls["item get"]).toBeUndefined()
  expect(await links.logins()).toEqual([
    {
      link: expect.any(String),
      vault: "Agents",
      id: "i-github",
      title: "GitHub",
      urls: ["https://github.com/login"],
      username: "octocat",
    },
  ])
  const actions = agentSecretActions(secrets)
  const read = actions.find((one) => one.name === "read_login")!
  const masked = (await runAction(read, { login: "github" })) as Record<string, unknown>
  expect(masked).toMatchObject({ username: "octocat", password: "⟨secret login:GitHub⟩" })
  expect(masked.otp).toBeUndefined()
  const shown = (await runAction(read, { login: "i-github", reveal: true, otp: true })) as {
    password: string
    otp: { code: string; secondsLeft: number }
  }
  expect(shown.password).toBe("hunter2-hunter2")
  // 6 digits of RFC 6238's 94287082 at 59 s.
  expect(shown.otp).toEqual({ code: "287082", secondsLeft: 1 })
  expect(state.calls["item get"]).toBe(1)
  // The password served is masked by the tap from now on.
  expect(await secrets.extraMasks()).toEqual([{ name: "login:GitHub", value: "hunter2-hunter2" }])
  // Kept in the database, not this process: another throne (or this one restarted) masks it too.
  const other = new AgentSecrets(db)
  other.useLinks(new SecretLinks(db, []))
  expect(await other.extraMasks()).toEqual([{ name: "login:GitHub", value: "hunter2-hunter2" }])
  const search = actions.find((one) => one.name === "search_secrets")!
  expect(await runAction(search, { query: "github.com" })).toMatchObject({
    logins: [{ title: "GitHub" }],
    loginsTotal: 1,
  })
})

test("unlinking keeps the secrets served, as references read from 1Password", async () => {
  const { state, links, secrets } = await setup()
  await secrets.set({
    name: "STRIPE_KEY",
    value: "op://v-titan/i-global/STRIPE_KEY",
    note: "imported",
  })
  const link = await links.link({
    provider: "1password",
    vault: "titan",
    item: "i-global",
    mode: "keys",
  })
  await secrets.adoptLinked()
  expect(await secrets.unlink(link.id)).toEqual(["STRIPE_KEY", "FAL_KEY"])
  const listed = await secrets.list()
  expect(listed.map((one) => [one.name, one.onePassword, one.note, one.linked])).toEqual([
    ["STRIPE_KEY", "op://v-titan/i-global/f-stripe", "imported", undefined],
    ["FAL_KEY", "op://v-titan/i-global/f-fal", "from 1Password: titan/global", undefined],
  ])
  // Read as any reference is (the setup's resolver stands in for `op read`).
  expect((await secrets.values(["FAL_KEY"])).values.FAL_KEY).toBe(
    "read-op://v-titan/i-global/f-fal",
  )
  expect(state.calls["item get"]).toBe(1)
})

test("an edit someone else made meanwhile is named, and a sync never puts back an older value", async () => {
  const { state, links, secrets } = await setup()
  await links.link({ provider: "1password", vault: "titan", item: "i-global", mode: "keys" })
  // Someone edits the item in 1Password while throne writes it: the version jumps by two.
  const before = state.items[0]!.version
  const op = new OnePassword(mkdtempSync(join(tmpdir(), "throne-op-")), async (argv) => {
    const out = fakeOp(state, argv)
    if (argv[0] === "item" && argv[1] === "edit") {
      // fakeOp replaced the item; the other edit lands on top of it.
      state.items[0]!.version++
      return JSON.stringify(state.items[0])
    }
    return out
  })
  await expect(op.setField("v-titan", "i-global", "f-stripe", "x-value-123")).rejects.toThrow(
    "changed by someone else at the same time",
  )
  expect(state.items[0]!.version).toBe(before + 2)

  // A sync that read the item before throne's own write lands after it: the write's version stays.
  await links.sync()
  const slow = new OnePassword(mkdtempSync(join(tmpdir(), "throne-op-")), async (argv) => {
    const out = fakeOp(state, argv)
    if (argv[0] === "item" && argv[1] === "get")
      await secrets.set({ name: "STRIPE_KEY", value: "sk-written-later" })
    return out
  })
  const racing = new SecretLinks((links as unknown as { db: Db }).db, [slow])
  state.items[0]!.version++
  await racing.sync()
  expect((await secrets.values(["STRIPE_KEY"])).values.STRIPE_KEY).toBe("sk-written-later")
})

test("a read made while a change commits is not kept past it", async () => {
  const { db, links } = await setup()
  // Outside every transaction, as another request's read is.
  const outside = AsyncLocalStorage.snapshot()
  const tx = db.tx.bind(db)
  // A query on its own is a transaction too: the one read here is left alone.
  let reading = false
  db.tx = (fn) =>
    tx(async () => {
      const result = await fn()
      if (!reading) {
        reading = true
        // Written, not yet committed: this reads what was there before.
        await outside(() => links.logins())
        reading = false
      }
      return result
    })
  await links.link({ provider: "1password", vault: "Agents", mode: "logins" })
  expect((await links.logins()).map((one) => one.title)).toEqual(["GitHub"])
})
