import { afterEach, beforeEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { runAction } from "../src/actions.ts"
import { gatewayContext } from "../src/gateway/http.ts"
import { type Caller, owner } from "../src/gateway/registry.ts"
import { logActions } from "../src/log/actions.ts"
import { cleanText, excludedBy, textCap } from "../src/log/clean.ts"
import { EventLog, type NewEntry } from "../src/log/log.ts"
import { defaultLogSettings, keepOfTool } from "../src/log/settings.ts"
import { answerText, logged } from "../src/log/tools.ts"
import { botOfTerminal } from "../src/page-owner.ts"
import { memoryStore } from "../src/store.ts"

let db: Db
let log: EventLog
let masks: Array<{ name: string; value: string }> | undefined
let now: number
beforeEach(async () => {
  db = await memoryStore()
  masks = []
  now = Date.parse("2026-12-23T12:00:00Z")
  log = new EventLog(
    db,
    () => masks,
    () => now,
  )
})
afterEach(() => db.close())

const push = (text: string, more: Partial<NewEntry> = {}): NewEntry => ({
  kind: "push",
  source: "webhook:src_a",
  from: "webhook",
  to: "bot:ops",
  text,
  ...more,
})
const call = (caller: Caller | undefined, tool: string, args: Record<string, unknown> = {}) =>
  gatewayContext.run(caller, () =>
    runAction(
      logActions(log).find((one) => one.name === tool)!,
      args,
    ),
  )
const bot = (name: string): Caller => ({ ...owner, principal: `bot:${name}`, credential: "c" })
type Found = { entries: Array<{ id: number; snippet: string; state: string }>; next?: number }

// ---- what is taken out ---------------------------------------------------------

test("known secrets are masked, as they are and escaped in JSON", async () => {
  masks = [{ name: "KEY", value: 'pa"ss-word-1' }]
  const id = await log.record(
    push('the key is pa"ss-word-1.', { data: { nested: ['pa"ss-word-1'] } }),
  )
  const entry = await log.read(id!)
  expect(entry).toMatchObject({
    state: "masked",
    text: "the key is ⟨secret KEY⟩.",
    data: { nested: ["⟨secret KEY⟩"] },
  })
})

test("a secret across the cut leaves no part of itself", () => {
  const secret = "s3cret-value-that-is-long"
  const { text, cut } = cleanText("a".repeat(textCap - 5) + secret, [{ name: "K", value: secret }])
  expect(cut).toBe(true)
  expect(text).not.toContain("s3cre")
})

test("card numbers go; ids, times and phone numbers stay", () => {
  const kept = "order 4111111111111112, at 1797000000000, +1 562 555 0100, id 6011000990139425000"
  expect(cleanText(kept, []).text).toBe(kept)
  expect(cleanText("card 4111 1111 1111 1111 exp", []).text).toBe("card [card number removed] exp")
  expect(cleanText("amex 378282246310005", []).text).toBe("amex [card number removed]")
})

test("one-time codes and sign-in links go, only beside words that say so", () => {
  const mail =
    "Your verification code is 482913. Or open https://a.example/login?t=abcdefghijklmnop1234"
  const { text, masked } = cleanText(mail, [])
  expect(masked).toBe(true)
  expect(text).toBe("Your verification code is [code removed]. Or open [link removed: a.example]")
  const plain = "Invoice 482913 is due, see https://a.example/i/abcdefghijklmnop1234"
  expect(cleanText(plain, []).text).toBe(plain)
})

test("an exclusion matches when all of its terms do", () => {
  const domain = [{ name: "d", terms: [{ kind: "address" as const, value: "acme.example" }] }]
  expect(excludedBy("from jo@acme.example", domain)).toBe("d")
  expect(excludedBy("from jo@mail.acme.example to me", domain)).toBe("d")
  expect(excludedBy("jo@notacme.example, jo@acme.example.org", domain)).toBeUndefined()
  const both = [
    {
      name: "b",
      terms: [
        { kind: "word" as const, value: "Project  X" },
        { kind: "pattern" as const, value: "the*quote" },
      ],
    },
  ]
  expect(excludedBy("project x: the QUOTE", both)).toBe("b")
  expect(excludedBy("project xy: the quote", both)).toBeUndefined()
  expect(excludedBy("project x", both)).toBeUndefined()
})

test("an exclusion applies to the next entry and leaves a stub that says nothing of it", async () => {
  await call(owner, "set_log_settings", {
    exclusions: [{ name: "Private", terms: [{ kind: "word", value: "hush" }] }],
  })
  const id = await log.record(push("hush now", { title: "hush", data: { a: 1 }, thread: "t" }))
  const row = await db.get("SELECT * FROM log_entries WHERE id=?", id)
  expect(row).toMatchObject({ state: "excluded", why: "Private", body: "", title: "", data: null })
  expect(JSON.stringify(row)).not.toContain("hush")
  expect(JSON.stringify(row)).not.toContain("bot:ops")
})

test("a pattern is text with stars, and one that matches nearly everything is refused", async () => {
  const one = [{ name: "p", terms: [{ kind: "pattern" as const, value: "invoice*acme" }] }]
  expect(excludedBy("x\nINVOICE 12 from Acme", one)).toBe("p")
  expect(excludedBy("invoice 12\nacme", one)).toBeUndefined()
  expect(excludedBy("acme invoice", one)).toBeUndefined()
  for (const value of ["*", "a*", " * "])
    await expect(
      call(owner, "set_log_settings", {
        addExclusion: { name: "x", terms: [{ kind: "pattern", value }] },
      }),
    ).rejects.toMatchObject({ status: 400 })
})

test("changes made at once do not undo each other", async () => {
  const term = (value: string) => ({ name: value, terms: [{ kind: "word", value }] })
  await Promise.all([
    call(owner, "set_log_settings", { addExclusion: term("one") }),
    call(owner, "set_log_settings", { addExclusion: term("two") }),
    call(owner, "set_log_settings", { wholeLogBot: { bot: "a", on: true } }),
    call(owner, "set_log_settings", { wholeLogBot: { bot: "b", on: true } }),
  ])
  await call(owner, "set_log_settings", { removeExclusion: "one" })
  await call(owner, "set_log_settings", { wholeLogBot: { bot: "a", on: false } })
  const kept = await log.settings(true)
  expect(kept.exclusions.map((one) => one.name)).toEqual(["two"])
  expect(kept.wholeLogBots).toEqual(["b"])
})

test("codes go however a sender words them", () => {
  for (const code of [
    "Enter this code to log in: 482913",
    "Use code 482913 to log in",
    "Your confirmation code is 482913",
    "Your access code is 482913",
    "482913 is your Google code",
    "Your Uber code: 4829",
    "G-482913 is your verification code",
    "Here is your code:\n\n482913",
    "Code: 482913",
    "The code is 482913",
    "Google code: 482913",
    "PIN: 4829",
    "Your code to finish signing up is 482913",
    "<p>Your code</p><b>482913</b>",
    '{"verification_code": 482913}',
    '{"verificationCode":"482913"}',
    '{"otpCode": 482913}',
    '{"mfa_code": 482913}',
    '{"body":"Your verification code is:\\n\\n482913\\nThanks"}',
    '{"text":"{\\"body\\":\\"Here is your code:\\\\n482913\\"}"}',
  ])
    expect(cleanText(code, []).text).not.toMatch(/\d{4}/)
})

test("links that sign someone in go, wherever they are", () => {
  for (const url of [
    "https://a.example/magic?token=abcdef0123456789",
    "https://a.example/x?next=1&reset_token=abcdef0123",
    "https://a.example/password-reset/AbCdEf0123456789xyz",
    "https://a.example/verify/AbCdEf0123456789xyz",
  ])
    expect(cleanText(`Sign in: ${url} now`, []).text).toBe("Sign in: [link removed: a.example] now")
  for (const url of [
    "https://a.example/login",
    "https://a.example/reset/help",
    "https://a.example/d/AbCdEf0123456789xyz",
  ])
    expect(cleanText(`see ${url} now`, []).text).toBe(`see ${url} now`)
})

test("ordinary numbers and links stay, whatever they are near", () => {
  for (const plain of [
    "zip code 92614",
    "error code 5001",
    "status code: 4040",
    "NAICS code 541511",
    "your tax code 1257",
    "the code 2026 edition",
    "To access the report, use the link below. Invoice 48291, order 7734512, room 1204 https://docs.example.com/d/1AbCdEfGhIjKlMnOpQrStUv",
    "Please confirm the meeting link. Budget 45000, PO 778812, flight AA1234",
    String.raw`{"path":"C:\new\report 48291","note":"a\\nb"}`,
  ])
    expect(cleanText(plain, []).text).toBe(plain)
})

test("a card on its own line inside JSON goes, and the line breaks stay as they were", () => {
  expect(cleanText(String.raw`{"b":"card\n4111 1111 1111 1111\r\nend"}`, []).text).toBe(
    String.raw`{"b":"card\n[card number removed]\r\nend"}`,
  )
})

test("an exclusion finds its words at the start of a line inside JSON", () => {
  const text = String.raw`{"body":"Hello\nhush now\njo@acme.example","from":"\u003csam@other.example\u003e"}`
  const of = (kind: "word" | "address", value: string) =>
    excludedBy(text, [{ name: "x", terms: [{ kind, value }] }])
  expect(of("word", "hush")).toBe("x")
  expect(of("address", "jo@acme.example")).toBe("x")
  expect(of("address", "sam@other.example")).toBe("x")
  expect(of("word", "hus")).toBeUndefined()
  // Some writers spell every letter past ASCII, and slashes, as escapes.
  const spelled = String.raw`{"from":"Jos\u00e9 Ruiz","in":"{\"path\":\"a\/b\",\"to\":\"Zo\\u00eb\"}"}`
  for (const value of ["José Ruiz", "a/b", "Zoë"])
    expect(excludedBy(spelled, [{ name: "x", terms: [{ kind: "word", value }] }])).toBe("x")
})

test("a code is found by the words in another field or its own name, numbers too; the rest stays", async () => {
  const id = await log.record(
    push("x", {
      data: {
        subject: "Your verification code",
        body: "482913",
        code: 482913,
        n: 12,
        on: true,
        list: ["a", null],
      },
    }),
  )
  expect((await log.read(id!))!.data).toEqual({
    subject: "Your verification code",
    body: "[code removed]",
    code: "[code removed]",
    n: 12,
    on: true,
    list: ["a", null],
  })
  const other = await log.record(
    push("x", { data: { oneTimeCode: 482913, card: 4111111111111111 } }),
  )
  expect((await log.read(other!))!.data).toEqual({
    oneTimeCode: "[code removed]",
    card: "[card number removed]",
  })
  const plain = { invoice: 48291, total: 1204.5, at: 1797000000000 }
  const kept = await log.record(push("x", { data: plain }))
  expect((await log.read(kept!))!.data).toEqual(plain)
})

test("nothing that comes in can hold the process up", () => {
  const size = textCap
  const hard = [
    "verification code " + "http://a.".repeat(size / 9),
    "verification code http://" + "a.".repeat(size / 2),
    "verification code " + "A".repeat(size),
    "verification code " + "1".repeat(size),
    "code ".repeat(size / 5),
    "4111 ".repeat(size / 5),
    "login ".repeat(size / 6),
    "1234 is your ".repeat(size / 13),
    "your ".repeat(size / 5),
    "your code ".repeat(size / 10),
    "code: <".repeat(size / 7),
    `code: ${"<b>".repeat(size / 3)}`,
    `https://a.example/${"reset/".repeat(size / 6)}`,
    `https://a.example/?${"&token=a".repeat(size / 8)}`,
    "https://a.example/verify/".repeat(size / 25),
    "\\\\u00e".repeat(size / 6),
    `your code${" ".repeat(size)}`,
    "\\n".repeat(size / 2),
    "\\".repeat(size),
    "invoice ".repeat(size / 8),
  ]
  const exclusions = [
    { name: "a", terms: [{ kind: "pattern" as const, value: "a*b*c*d*e" }] },
    { name: "b", terms: [{ kind: "address" as const, value: "x.example" }] },
    { name: "c", terms: [{ kind: "word" as const, value: "one two" }] },
  ]
  for (const text of hard) {
    const started = performance.now()
    cleanText(text, [])
    excludedBy(text, exclusions)
    expect(performance.now() - started).toBeLessThan(1500)
  }
})

// ---- what is kept --------------------------------------------------------------

test("every gateway server is kept by default, a new one too, and one can be off", async () => {
  const settings = defaultLogSettings
  expect(keepOfTool(settings, "added-later", "look_up")).toBe("full")
  expect(keepOfTool({ ...settings, servers: { a: "off" } }, "a", "x")).toBe("off")
  expect(keepOfTool({ ...settings, servers: { a: "names" } }, "a", "x")).toBe("names")
  expect(keepOfTool({ ...settings, serversDefault: "none" }, "a", "x")).toBe("off")
  expect(
    keepOfTool({ ...settings, serversDefault: "none", servers: { a: "full" } }, "a", "x"),
  ).toBe("full")
  expect(keepOfTool(settings, "vault", "secret_get")).toBe("names")
})

test("a tool's call is kept with its arguments, answer and outcome", async () => {
  const caller = { ...owner, principal: "agent:t7" }
  const params = { name: "look_up", arguments: { query: "maple" } }
  await logged(log, caller, "records", "tools/call", params, async () => ({
    content: [
      { type: "text", text: "found a maple" },
      { type: "image", mimeType: "image/png", data: "AAAA" },
    ],
  }))
  await expect(
    logged(log, caller, "records", "tools/call", params, async () => {
      throw new Error("upstream away")
    }),
  ).rejects.toThrow("upstream away")
  await log.flush()
  const { entries } = await log.search({ kinds: ["tool_call"] })
  expect(entries).toHaveLength(2)
  expect(await log.read(entries[1]!.id)).toMatchObject({
    from: "agent:t7",
    to: "server:records",
    source: "mcp:records",
    title: "look_up",
    text: "found a maple\n[image/png, 3 bytes]",
    data: { arguments: { query: "maple" }, ok: true },
  })
  expect(await log.read(entries[0]!.id)).toMatchObject({
    title: "look_up (failed)",
    text: "upstream away",
    data: { ok: false },
  })
})

test("a credential tool is kept by name alone, and so is every tool before the secrets are read", async () => {
  const get = (name: string) =>
    logged(log, owner, "vault", "tools/call", { name, arguments: { id: "bank" } }, async () => ({
      content: [{ type: "text", text: "hunter2" }],
    }))
  await get("secret_get")
  await log.flush()
  masks = undefined
  log = new EventLog(
    db,
    () => masks,
    () => now,
  )
  await get("list")
  await log.flush()
  // A message no more than a tool's answer.
  await log.record(push("the bank says hunter2", { kind: "message", title: "hunter2" }))
  const rows = await db.all("SELECT * FROM log_entries")
  expect(rows).toHaveLength(3)
  expect(JSON.stringify(rows)).not.toContain("hunter2")
  expect(JSON.stringify(rows)).not.toContain("bank")
})

test("a stuck or full log neither delays nor fails a call", async () => {
  const stuck = Promise.withResolvers<never>()
  const slow = new EventLog({ ...db, get: () => stuck.promise } as Db)
  const answer = await Promise.race([
    logged(slow, owner, "a", "tools/call", { name: "x" }, async () => ({ content: [] })),
    Bun.sleep(1000).then(() => "late"),
  ])
  expect(answer).toEqual({ content: [] })
  for (let i = 0; i < 2100; i++) slow.later(push("x"))
  expect(slow.dropped).toBeGreaterThan(0)
})

test("the same event is kept once, and what cannot be stored as it is still is", async () => {
  const first = await log.record(push("a\0b", { externalId: "1", data: { x: "\0 \ud800" } }))
  expect(await log.record(push("again", { externalId: "1" }))).toBe(first)
  expect(await log.read(first!)).toMatchObject({ text: "ab" })
})

test("answers without text blocks fall back to their structured content", () => {
  expect(answerText({ structuredContent: { n: 4 } })).toBe('{"n":4}')
  expect(answerText({ contents: [{ uri: "a", text: "whole" }] })).toBe("whole")
})

test("each kind is deleted past its own days, and kept without them", async () => {
  await log.record(push("old push", { at: now - 400 * 86_400_000 }))
  await log.record(push("old call", { kind: "tool_call", at: now - 91 * 86_400_000 }))
  await log.record(push("new call", { kind: "tool_call", at: now - 89 * 86_400_000 }))
  expect(await log.prune()).toBe(1)
  expect((await log.search({ query: "call" })).entries.map((one) => one.snippet)).toEqual([
    "new **call**",
  ])
})

// ---- searching -----------------------------------------------------------------

test("words, phrases, parts of words and names are found, by filter and page", async () => {
  await log.record(push("Invoices were paid by Marisol", { title: "billing" }))
  await log.record(push("deploy finished on hydra-node-17", { source: "mcp:ci" }))
  await log.record(push("the invoice for the deploy", { from: "agent:t9", at: now - 86_400_000 }))
  const texts = async (query: Parameters<EventLog["search"]>[0]) =>
    (await log.search(query)).entries.length
  expect(await texts({ query: "invoice" })).toBe(2)
  expect(await texts({ query: '"invoice for the deploy"' })).toBe(1)
  expect(await texts({ query: "invoice -deploy" })).toBe(1)
  expect(await texts({ query: "ydra-no" })).toBe(1)
  expect(await texts({ query: "100%" })).toBe(0)
  expect(await texts({ query: "invoice", since: now - 3600_000 })).toBe(1)
  expect(await texts({ who: "t9" })).toBe(1)
  expect(await texts({ source: "mcp:" })).toBe(1)
  const first = (await call(owner, "search_log", { limit: 2 })) as Found
  expect(first.entries).toHaveLength(2)
  const rest = (await call(owner, "search_log", { limit: 2, before: first.next })) as Found
  expect(rest.entries).toHaveLength(1)
  expect(rest.next).toBeUndefined()
})

test("a bot finds only its own, unless it is let into the whole log", async () => {
  const own = await log.record(push("shared word for ops"))
  const other = await log.record(push("shared word for sales", { to: "bot:sales" }))
  const ids = async (caller: Caller) =>
    ((await call(caller, "search_log", { query: "shared" })) as Found).entries.map((e) => e.id)
  expect(await ids(bot("ops"))).toEqual([own!])
  await expect(call(bot("ops"), "read_log", { id: other })).rejects.toMatchObject({ status: 404 })
  expect(await call(bot("ops"), "read_log", { id: own })).toMatchObject({ untrusted: true })
  expect(await ids({ ...owner, principal: "agent:t1" })).toEqual([other!, own!])
  await expect(call(undefined, "search_log")).rejects.toMatchObject({ status: 403 })
  for (const tool of ["get_log_settings", "set_log_settings"])
    await expect(call(bot("ops"), tool)).rejects.toMatchObject({ status: 403 })
  await call(owner, "set_log_settings", { wholeLogBots: ["ops"] })
  expect(await ids(bot("ops"))).toEqual([other!, own!])
})

test("a bot never finds chats in the log, as others may write to it", async () => {
  await log.record(push("a chat", { kind: "message", source: "chat", from: "person:Sam" }))
  const found = (await call(bot("ops"), "search_log", { query: "chat" })) as Found
  expect(found.entries).toEqual([])
})

test("a bot asking from its own terminal is that bot, and an unknown terminal sees nothing", async () => {
  const places: Record<string, string | null> = { t1: "ops", t2: null }
  log = new EventLog(
    db,
    () => [],
    () => now,
    (address) => places[address],
  )
  await log.record(push("shared word for ops"))
  await log.record(push("shared word for sales", { to: "bot:sales" }))
  const at = (address: string) => ({ ...owner, principal: `agent:${address}` })
  const count = async (address: string) =>
    ((await call(at(address), "search_log", { query: "shared" })) as Found).entries.length
  expect(await count("t1")).toBe(1)
  expect(await count("t2")).toBe(2)
  await expect(count("t9")).rejects.toMatchObject({ status: 503 })
})

test("an agent a bot started is the bot's, however far down; one whose parent is gone is nobody's", () => {
  const at = (address: string, labels: Record<string, string>) =>
    ({ address, live: true, name: null, labels: { "throne.kind": "agent", ...labels } }) as never
  const all = [
    at("t1", { "throne.kind": "bot", "throne.bot": "ops" }),
    at("t2", { "throne.parent": "bot:ops" }),
    at("t3", { "throne.parent": "t2" }),
    at("t4", {}),
    at("t5", { "throne.parent": "t4" }),
    at("t6", { "throne.parent": "t99" }),
    at("t7", { "throne.parent": "t1" }),
    // Moved to the top (move_agent): its parent is empty.
    at("t8", { "throne.parent": "" }),
  ]
  const of = (address: string) => botOfTerminal(all, address)
  expect(["t1", "t2", "t3", "t7"].map(of)).toEqual(["ops", "ops", "ops", "ops"])
  expect(["t4", "t5", "t8"].map(of)).toEqual([null, null, null])
  expect(["t6", "t99"].map(of)).toEqual([undefined, undefined])
})

test("what may leave for a model outside is without secrets and codes, and nothing of what is kept out", async () => {
  masks = [{ name: "KEY", value: "hunter2-long" }]
  const given = {
    names: ["mail"],
    text: "pass hunter2-long, your code is 482913",
    facts: { k: "hunter2-long" },
  }
  const sent = await log.forOutside(given)
  expect(sent).toEqual({
    text: "pass ⟨secret KEY⟩, your code is [code removed]",
    facts: { k: "⟨secret KEY⟩" },
  })
  await log.change({ addExclusion: { name: "x", terms: [{ kind: "word", value: "maple" }] } })
  const far = `${"y ".repeat(30_000)}maple`
  for (const one of [
    { ...given, names: ["Maple desk"] },
    { ...given, facts: { patient: "maple" } },
    { ...given, data: { deep: ["maple"] } },
    { ...given, text: far },
  ])
    expect(await log.forOutside(one)).toEqual({ why: "kept out by an exclusion" })
  masks = undefined
  expect(await log.forOutside(given)).toMatchObject({ why: expect.stringContaining("secrets") })
})
