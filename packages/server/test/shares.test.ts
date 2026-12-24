import { pageActions } from "../src/pages.ts"
import { Files } from "../src/files.ts"
import { afterEach, test, expect } from "bun:test"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import { shareRoute } from "../src/api-shares.ts"
import { setSettings } from "../src/server-settings.ts"
import { shortLinks } from "../src/share-redirect.ts"
import { setup } from "../src/share-setup.ts"
import { pageEventsConfig } from "../src/pages.ts"
import { EventDelivery } from "../src/event-delivery.ts"
import { pageEventProvider } from "../src/page-events.ts"
import { closeShares, fixture, harness, wait, tls, host, email, cleanups } from "./share-fixture.ts"
import { personOwner } from "../src/shares.ts"
afterEach(closeShares)
const unexpectedRefresh = () => {
  throw Error("unexpected refresh")
}
const account = "a".repeat(32)
const expression =
  '(http.host eq "throne.example.test" and starts_with(http.request.uri.path, "/share/") and len(http.request.uri.path) ge 43)'
for (const mode of ["create", "append", "adopt"]) {
  test(`short links ${mode} one rule and remove only that rule`, async () => {
    const { db, accounts, fake, calls, route } = await fixture()
    await setSettings(db, {}, { THRONE_HOSTNAMES: "throne.example.test,other.example.test" })
    const other = { id: "other", expression: "unrelated" }
    if (mode !== "create") {
      fake.entry = true
      fake.rules.push({ ...other })
    }
    if (mode === "adopt") fake.rules.push({ id: "manual", ref: "original", expression })
    await setup(db, accounts, account, host, null)
    await setup(db, accounts, account, host, null)
    const rules = fake.rules.filter((r) => r.expression === expression)
    expect(rules).toHaveLength(1)
    if (mode === "adopt") expect(rules[0]!.ref).toBe("original")
    else expect(rules[0]!.ref).toMatch(/^lasso_share_/)
    expect(rules[0]).toMatchObject({
      ...(mode === "adopt" ? { id: "manual" } : {}),
      enabled: true,
      action: "redirect",
      action_parameters: {
        from_value: {
          status_code: 302,
          preserve_query_string: false,
          target_url: {
            expression:
              'concat("https://share.example.test/", substring(http.request.uri.path, 7, 43), "/")',
          },
        },
      },
    })
    expect(calls.filter((c) => c.startsWith("POST /zones/zone/rulesets"))).toHaveLength(
      mode === "adopt" ? 0 : 1,
    )
    const slug = crypto.randomUUID()
    const links = await shortLinks(db, accounts, unexpectedRefresh)
    expect(links({ host, account, slug })).toEqual({
      shortUrl: `https://throne.example.test/share/${slug}`,
    })
    expect(links({ host: "site.example.test", account, slug })).toEqual({})
    await setSettings(db, {}, { THRONE_PUBLIC_HOSTNAME: "outside.test" })
    expect((await shortLinks(db, accounts, unexpectedRefresh))({ host, account, slug })).toEqual({})
    expect((await route({ action: "remove", id: account })).ok).toBeTrue()
    expect(fake.rules).toEqual(mode === "create" ? [] : [other])
  })
}

test("teardown leaves edited rules and replacement ids alone", async () => {
  const { db, accounts, fake, route } = await fixture()
  await setSettings(db, {}, { THRONE_PUBLIC_HOSTNAME: "throne.example.test" })
  await setup(db, accounts, account, host, null)
  const rule = fake.rules[0]!
  fake.rules.push({ ...rule, id: "replacement" })
  rule.expression = "unrelated"
  expect((await route({ action: "remove", id: account })).ok).toBeTrue()
  expect(fake.rules).toHaveLength(2)
})

test("account removal succeeds and names the remaining rule after permission loss", async () => {
  const { db, accounts, fake, route } = await fixture()
  await setSettings(
    db,
    {},
    { THRONE_PUBLIC_HOSTNAME: "throne.example.test", THRONE_CLOUDFLARE_ACCOUNT_ID: "" },
  )
  expect((await route({ id: account, token: "test-only", label: "Example" })).ok).toBeTrue()
  await setup(db, accounts, account, host, null)
  fake.redirects = false
  const response = await route({ action: "remove", id: account })
  expect(response.ok).toBeTrue()
  const body = (await response.json()) as { ok: boolean; warnings: string[] }
  expect(body.ok).toBeTrue()
  expect(body.warnings[0]).toContain(fake.rules[0]!.id)
  expect(body.warnings[0]).toContain("throne.example.test/share/")
  expect(await accounts.list()).toEqual([])
  expect(await db.all("SELECT host FROM share_hosts")).toEqual([])
  expect(await db.all("SELECT origin FROM share_redirects")).toEqual([])
})

test("list and save revalidate redirects in the background once per interval", async () => {
  let time = 1000
  const { db, shares, page, id, fake, calls } = await harness(undefined, () => time)
  await setSettings(db, {}, { THRONE_PUBLIC_HOSTNAME: "throne.example.test" })
  await shares.prepare(account, host)
  await shares.save(page, id, { visibility: "public" })
  const url = async () => (await shares.list(page))[0]!.shortUrl
  const short = await url()
  expect(short).toBeDefined()
  const reads = () => calls.filter((c) => c.endsWith("/entrypoint")).length
  const initial = reads()
  const rule = fake.rules[0]!
  time += 179999
  expect((await shares.all())[0]!.shortUrl).toBe(short)
  await shares.drain()
  expect(reads()).toBe(initial)
  time++
  let release!: () => void
  fake.delay = new Promise((resolve) => {
    release = resolve
  })
  rule.enabled = false
  try {
    expect(await url()).toBe(short)
    await wait(() => reads() > initial)
    expect((await shares.all())[0]!.shortUrl).toBe(short)
  } finally {
    release()
  }
  await shares.drain()
  expect(await url()).toBeUndefined()
  expect(reads()).toBe(initial + 1)
  rule.enabled = true
  time += 180000
  await shares.save(page, id, { visibility: "public" })
  await shares.drain()
  expect(await url()).toBe(short)
  const target = rule.action_parameters!.from_value.target_url
  const original = target.expression
  const check = async (expected: string | undefined) => {
    time += 180000
    await shares.all()
    await shares.drain()
    expect(await url()).toBe(expected)
  }
  target.expression = "elsewhere"
  await check(undefined)
  target.expression = original
  await check(short)
  rule.expression = "other"
  await check(undefined)
  rule.expression = expression
  await check(short)
  fake.redirects = false
  await check(undefined)
  fake.redirects = true
  await check(short)
  fake.rules.length = 0
  await check(undefined)
  expect(reads()).toBe(initial + 9)
})

test("Single Redirect permission is optional, including when token policies are unreadable", async () => {
  const { db, accounts, fake, calls } = await fixture()
  await setSettings(db, {}, { THRONE_PUBLIC_HOSTNAME: "throne.example.test" })
  fake.redirects = false
  const report = await (await accounts.api(account)).inspect(account)
  expect(report.warnings.join(" ")).toContain(
    "Zone › Single Redirect › Edit (Dynamic URL Redirects Write)",
  )
  await setup(db, accounts, account, host, null)
  expect(calls.some((c) => c.includes("/rulesets"))).toBeFalse()
  fake.unreadable = true
  await setup(db, accounts, account, host, null)
  expect(calls.some((c) => c.includes("/rulesets"))).toBeTrue()
  expect(await db.get("SELECT 1 FROM share_hosts WHERE host=?", host)).toBeDefined()
  expect(
    (await shortLinks(db, accounts, unexpectedRefresh))({
      host,
      account,
      slug: crypto.randomUUID(),
    }),
  ).toEqual({})
})

test("Access stays first, tokens stay local, and setup checks permissions, host conflicts and mail", async () => {
  const { accounts, route, calls, fake, db, upload } = await fixture()
  const token = "test-only"
  expect((await route({ token }, false)).status).toBe(403)
  expect(calls).toEqual([])
  expect(await (await route({ token })).json()).toHaveLength(2)
  expect((await route({ token, id: "b", label: "Second" })).ok).toBeTrue()
  expect(await accounts.list()).toEqual([
    { id: "a".repeat(32), label: "Access", access: true },
    { id: "b", label: "Second", access: false },
  ])
  fake.permissions.shift()
  const run = () => setup(db, accounts, "a".repeat(32), host, null)
  await expect(run()).rejects.toThrow("permissions")
  fake.permissions.push("Workers Scripts Write")
  fake.taken = true
  await expect(run()).rejects.toThrow("Another Worker")
  expect(calls.some((c) => c.startsWith("PUT"))).toBeFalse()
  fake.taken = false
  fake.dns = true
  await expect(run()).rejects.toThrow("DNS record")
  fake.dns = false
  fake.foreign = true
  await expect(run()).rejects.toThrow("another installation")
  fake.foreign = false
  expect(await db.get("SELECT name FROM secrets WHERE name LIKE 'share-key:%'")).toBeUndefined()
  fake.unreadable = true
  expect(
    (await (await accounts.api("a".repeat(32))).inspect("a".repeat(32))).warnings,
  ).toHaveLength(1)
  fake.race = true
  fake.mail = false
  expect(await run()).toContain("Email Sending")
  expect(upload.metadata).toContain("new_sqlite_classes")
  expect(upload.worker.length).toBeGreaterThan(1000)
  const key = upload.key
  await run()
  expect(upload.key === key).toBeTrue()
  expect(upload.metadata).not.toContain("migrations")
  expect(calls.some((c) => c === "GET /accounts/" + "a".repeat(32) + "/r2/buckets")).toBeFalse()
  expect(
    calls.filter((c) => c.includes("GET ") && c.includes("/r2/buckets/throne-share-")),
  ).toHaveLength(3)
}, 60000)
test("Inbox approval gates publishing, and local workerd carries guest events, state and revocation", async () => {
  const { db, origin, mail, shares, asks, page, id, events, state, messages, at, drop } =
    await harness()
  await setSettings(db, {}, { THRONE_PUBLIC_HOSTNAME: "throne.example.test" })
  await shares.prepare(account, host)
  const ask = async () =>
    (await shares.save(
      page,
      id,
      { host, visibility: "public", people: { [email]: "edit" } },
      { address: "t1", title: "Board" },
    )) as { ask_id: string }
  const dismissed = await ask()
  await asks.drop(dismissed.ask_id)
  await shares.tick()
  expect(await shares.list(page)).toHaveLength(0)
  const { ask_id } = await ask()
  expect(await shares.list(page)).toHaveLength(0)
  await asks.answer(ask_id, { choice: "approve" })
  await shares.tick()
  await shares.drain()
  await shares.tick()
  await shares.drain()
  const row = (await shares.list(page))[0]!
  expect(row.error).toBeNull()
  expect(row.status).toBe("live")
  expect(row.shortUrl).toBe(
    "https://throne.example.test/share/" + new URL(row.url).pathname.split("/")[1],
  )
  expect((await shares.all())[0]!.shortUrl).toBe(row.shortUrl)
  const base = origin + new URL(row.url).pathname
  const letters = await mail()
  expect(letters.length).toBe(1)
  const url = letters[0]!.text.match(/https:\/\/\S+/)![0]
  if (!url.startsWith(base)) throw Error("Unexpected test mail")
  const login = await fetch(url, { method: "POST", headers: { origin }, redirect: "manual", tls })
  expect(login.status).toBe(303)
  const guest = async (cookie: string) => {
    const ws = new WebSocket(base.replace("https:", "wss:") + "_ws", {
      headers: { origin, cookie },
      tls,
    } as unknown as string[])
    cleanups.push(() => ws.close())
    const inbox: string[] = []
    ws.onmessage = (e) => inbox.push(String(e.data))
    await wait(() => inbox.some((m) => m.includes("hello")))
    return { ws, inbox, send: (m: object) => ws.send(JSON.stringify({ throne: 1, ...m })) }
  }
  const alice = await guest(login.headers.get("set-cookie")!.split(";")[0]!),
    anon = await guest("")
  const emit = (n: number) => ({ type: "event", name: "pick", data: { n, label: "abcdef" } })
  alice.send(emit(1))
  anon.send(emit(2))
  await wait(async () => Number((await shares.list(page))[0]?.held) === 1)
  const sent: string[] = []
  const delivery = new EventDelivery({
    provider: pageEventProvider(events, async () => () => ({ address: "t1", title: "Board" })),
    human: () => ({ lastKeyAt: null, typing: false }),
    terminal: () => ({ program: "claude", state: "idle", live: true }),
    drafts: {
      read: async () => ({ status: "unavailable", text: "", cursor: 0, noBridge: true }),
      write: async () => ({ status: "ok", text: "", cursor: 0 }),
    },
    send: async (_, line) => {
      sent.push(line)
    },
    enter: async () => {},
    sleep: async () => {},
  })
  cleanups.push(() => delivery.stop())
  await delivery.pass()
  expect(sent.join("")).toContain(email.replace("@", "\\u0040") + " (guest)")
  expect(sent.join("")).toContain("abc")
  expect(sent.join("")).not.toContain("anonymous")
  const op = { type: "state", id: 1, scope: "shared", key: "key" }
  alice.send({ ...op, op: "set", value: 42 })
  await wait(async () => (await state.get(at, "key")).value === 42)
  messages.change(at, "key", "answer", await state.set(at, "key", "answer", "owner"), "owner")
  await wait(() => alice.inbox.some((m) => m.includes("answer")))
  alice.send({ ...op, op: "delete" })
  await wait(async () => (await state.get(at, "key")).rev === 0)
  await messages.send(page, id, "message-test")
  await wait(() => alice.inbox.some((m) => m.includes("message-test")))
  drop()
  alice.send(emit(3))
  alice.send(emit(4))
  // The link comes back after its backoff, which grows with every earlier
  // failed connect: on a slow machine that is several seconds.
  await wait(async () => (await events.owed()).length === 2, 480)
  expect((await events.owed()).map((e) => e.data)).toEqual([
    { n: 3, label: "abc" },
    { n: 4, label: "abc" },
  ])
  await delivery.pass()
  await delivery.pass()
  expect(await events.owed()).toHaveLength(0)
  await shares.save(page, id, { people: {} })
  await wait(() => alice.ws.readyState === 3)
  expect(await mail()).toHaveLength(1)
  await shares.remove(page, id)
  await shares.drain()
  expect((await fetch(base, { tls })).status).toBe(404)
  expect(await db.all("SELECT * FROM shares")).toHaveLength(0)
}, 60000)

test("restart after upload and after mail acceptance reuses the pending generation and invitation", async () => {
  const { db, shares, asks, create, page, id, fault, mail, dir } = await harness()
  fault.after = "manifest"
  const approval = await shares.save(
    page,
    id,
    { visibility: "people", people: { [email]: "view" } },
    { address: "t1", title: "Board" },
  )
  if (!("ask_id" in approval)) throw Error("Approval expected")
  await asks.answer(approval.ask_id, { choice: "approve" })
  await shares.tick()
  await wait(() => fault.hit)
  expect(await db.all("SELECT ask FROM share_requests")).toHaveLength(0)
  shares.close()
  const second = create()
  fault.hit = false
  fault.after = "invite"
  await second.tick()
  await wait(() => fault.hit)
  second.close()
  expect(await mail()).toHaveLength(1)
  const third = create()
  cleanups.push(() => third.close())
  await third.tick()
  const live = async () => (await third.list(page))[0]?.status === "live"
  await wait(live)
  expect(await shares.failures(page)).toHaveLength(0)
  expect(await mail()).toHaveLength(1)
  await third.resend(page, id, email)
  expect(await mail()).toHaveLength(2)
  const first = (await third.list(page))[0]!.version
  await db.run("DELETE FROM kv WHERE key='ui_state'")
  expect(await pageEventsConfig(db, page, id)).toEqual({ fields: { pick: { label: 3 } } })
  writeFileSync(join(dir, "style.css"), "h1{color:green}")
  await third.tick()
  await third.drain()
  await Bun.sleep(3100)
  await third.tick()
  await third.drain()
  await third.tick()
  await wait(live)
  expect((await third.list(page))[0]!.version).not.toBe(first)
  expect(await mail()).toHaveLength(2)
  await third.remove(page)
  await third.drain()
  expect(await third.list(page)).toHaveLength(0)
}, 60000)

test("cleanup marks every share first and retries individual failures without blocking siblings", async () => {
  const { db, shares, page, id } = await harness()
  await shares.save(page, id, { visibility: "private" })
  await db.run(
    `INSERT INTO shares(slug,page,page_id,account,host,config,generation,owner_ref) SELECT 'other',page,'other','missing','share.example.test',config,'other',owner_ref FROM shares`,
  )
  await shares.remove(page)
  await shares.drain()
  expect(await db.all("SELECT slug,status,attempts FROM shares")).toEqual([
    { slug: "other", status: "deleting", attempts: 1 },
  ])
  expect((await db.get<{ revision: string }>("SELECT revision FROM shares"))?.revision).toBeTruthy()
  await shares.tick()
  await shares.drain()
  expect((await db.get<{ attempts: number }>("SELECT attempts FROM shares"))?.attempts).toBe(1)
  await shares.forget(page, "other", "other")
  expect(await shares.list(page)).toHaveLength(0)
}, 60000)

test("Page actions gate each widening and the Access listener cannot provision a host", async () => {
  const { db, page, id, shares, tools, dir, asks, mail } = await harness()
  const act = (name: string, input: object = {}) =>
    tools.find((t) => t.name === name)!.run({ terminal: "t1", ...input } as never) as Promise<{
      ask_id: string
    }>
  const propose = async (options: object) => {
    const result = await act("share", { page: id, ...options })
    expect(result.ask_id).toBeString()
    return result.ask_id
  }
  const post = (action: string, config: object = {}) =>
    shareRoute(
      new Request("http://localhost/api/shares", {
        method: "POST",
        body: JSON.stringify({ page, id, action, config }),
      }),
      shares,
      false,
    )
  const bad = await shareRoute(
    new Request("http://localhost/api/shares", { method: "POST", body: "not JSON" }),
    shares,
    true,
  )
  expect(await bad.json()).toEqual({ error: "Sharing failed. Refresh and try again." })
  await expect(act("unshare", { page: id })).rejects.toThrow("not shared")
  expect(await (await post("remove")).json()).toEqual({ error: "This Page is not shared." })
  const identity = shares.identity
  shares.identity = () => undefined
  // No agent, and not a page the Library keeps: nobody may share it.
  const kept = await db.get<Record<string, unknown>>(
    "SELECT * FROM library_pages WHERE page=? AND page_id=?",
    page,
    id,
  )
  await db.run("DELETE FROM library_pages WHERE page=? AND page_id=?", page, id)
  const unavailable = await shareRoute(
    new Request(`http://localhost/api/shares?page=${page}&id=${id}`),
    shares,
    true,
  )
  expect(await unavailable.json()).toMatchObject({ canShare: false })
  expect(await (await post("save")).json()).toMatchObject({
    error: expect.stringContaining("opened by an agent"),
  })
  await db.run(
    `INSERT INTO library_pages(${Object.keys(kept!).join(",")}) VALUES(${Object.keys(kept!)
      .map(() => "?")
      .join(",")})`,
    ...(Object.values(kept!) as Array<string | number | boolean | null>),
  )
  shares.identity = identity
  const privateNames = [
    "secret.txt",
    "id_ecdsa",
    "id_dsa",
    "data.pfx",
    "data.p12",
    "data.jks",
    "data.keystore",
    "data.tfstate",
    "data.tfvars",
    "data.sqlite",
    "data.sqlite3",
    "data.db",
    "npmrc",
    ".npmrc",
    ".netrc",
    ".pgpass",
    "credentials",
    "token",
  ]
  for (const name of privateNames) writeFileSync(join(dir, name), "excluded")
  writeFileSync(join(dir, "credentials-test.json"), "excluded")
  writeFileSync(join(dir, "id_ed25519.pub"), "excluded")
  const first = await propose({ visibility: "private" })
  const ask = await asks.get(first)
  expect(ask.why).toContain(dir)
  expect(ask.why).toContain("2 files")
  expect(ask.why).toMatch(/\d+ KB/)
  expect(ask.why).toContain("this machine")
  expect(ask.why).toContain("Access")
  expect(ask.why).not.toContain("a".repeat(32))
  expect(ask.why).not.toContain("approval time")
  expect(ask.why).not.toContain("delete shared data")
  for (const name of privateNames) expect(ask.why).toContain(`“${name}”`)
  expect(ask.why).toContain("credentials-test.json")
  expect(ask.why).toContain("id_ed25519.pub")
  expect(await act("list_shares")).toEqual([])
  expect((await post("save", { host: "other.example.test" })).status).toBe(400)
  expect((await post("setup")).status).toBe(403)
  expect(await propose({ visibility: "public" })).toBe(first)
  expect((await asks.get(first)).why).toBe(ask.why)
  await asks.answer(first, { choice: "approve" })
  const replacement = await propose({ host: "other.example.test" })
  await db.run("UPDATE share_requests SET superseded=1 WHERE ask=?", replacement)
  const fresh = await propose({ visibility: "private" })
  expect(fresh).not.toBe(replacement)
  await asks.drop(fresh)
  await asks.drop(replacement)
  await shares.tick()
  await shares.drain()
  expect((await asks.get(first)).answer?.label).toContain("newer")
  expect(await shares.list(page)).toHaveLength(0)
  const approve = async (key: string) => {
    await asks.answer(key, { choice: "approve" })
    await shares.tick()
    await shares.drain()
  }
  const next = await propose({ visibility: "people", people: { [email]: "view" } })
  const invitation = (await asks.get(next)).why!
  expect(invitation).toContain(`${email} can view`)
  expect(invitation).toContain(`email ${email}`)
  await asks.drop(next)
  await shares.tick()
  await shares.drain()
  await asks.reopen(next)
  writeFileSync(join(dir, "index.html"), "edited")
  await approve(next)
  expect(await mail()).toHaveLength(1)
  expect(await act("list_shares")).toHaveLength(1)
  expect(invitation).toContain((await shares.all())[0]!.url)
  const publicAsk = await asks.get(
    await propose({
      visibility: "public",
      people: { [email]: "edit" },
      anonymousWrite: true,
      pushAnonymous: true,
    }),
  )
  expect(publicAsk.why).toContain("Anyone with the link")
  expect(publicAsk.why).toContain(`${email} can edit`)
  expect(publicAsk.why).toContain("delete shared data")
  expect(publicAsk.why).toContain("agent’s session")
  for (const input of [
    { visibility: "public" },
    { people: { [email]: "edit" } },
    { people: { [email]: "view", "second@example.test": "view" } },
    { visibility: "public", anonymousWrite: true },
    { visibility: "public", pushAnonymous: true },
  ])
    await propose(input)
  await act("share", { page: id, anonymousWrite: true, pushAnonymous: true })
  expect((await shares.list(page))[0]).toMatchObject({
    anonymousWrite: false,
    pushAnonymous: false,
  })
  const expired = await propose({ visibility: "public" })
  await db.run("UPDATE agent_asks SET deadline_ms=1 WHERE id=?", expired)
  await shares.tick()
  await shares.drain()
  expect((await asks.get(expired)).state).toBe("expired")
  const stale = await propose({ visibility: "public" })
  expect(await act("share", { page: id, people: {} })).toMatchObject({
    status: "pending",
    page: id,
  })
  await shares.drain()
  await approve(stale)
  expect((await asks.get(stale)).answer?.label).toContain("not changed")
  await approve(await propose({ people: { [email]: "view" } }))
  expect(await mail()).toHaveLength(2)
  const changed = await propose({ visibility: "public" })
  await db.run("UPDATE kv SET value=replace(value,?,?) WHERE key='ui_state'", dir, dir + "other")
  await approve(changed)
  expect((await asks.get(changed)).answer?.label).toContain("not changed")
  expect((await shares.list(page))[0]?.visibility).toBe("people")
  await db.run("UPDATE shares SET source=?", JSON.stringify({ path: "/work/Board/" }))
  expect((await shares.all())[0]?.title).toBe("Board")
  await db.run("UPDATE shares SET source='{}'")
  await db.run("UPDATE shares SET error='provider body with private details'")
  expect((await shares.list(page))[0]?.error).toBe("Sharing failed. Refresh and try again.")
  const untitled = (await shares.all())[0]!
  expect(untitled.title).toBe(untitled.url)
  const all = await shareRoute(new Request("http://localhost/api/shares"), shares, false)
  expect(((await all.json()) as { all: unknown[] }).all).toHaveLength(1)
  await act("unshare", { page: id })
  await shares.drain()
  expect(await shares.list(page)).toHaveLength(0)
}, 60000)

test("unverified guest events stay held, absurd sequences are ignored and rejected state does not break later frames", async () => {
  const { shares, db, page, id, events, state, messages, at } = await harness()
  await shares.save(page, id, { visibility: "public" })
  const { slug } = (await shares.all())[0]!
  const { ShareLink, Edge } = await import("../src/share-edge.ts")
  const link = new ShareLink(
    { slug, page, id, pushAnonymous: false },
    new Edge(slug, host, "00".repeat(32)),
    db,
    events,
    state,
    messages,
  )
  const sent: object[] = []
  link.send = (m) => sent.push(m)
  const receive = (m: object) => link.receive(m as never)
  const event = {
    type: "event",
    who: "unknown@example.test",
    anonymous: false,
    name: "pick",
    data: { label: "abcdef" },
  }
  await receive({ ...event, seq: Number.MAX_SAFE_INTEGER + 1 })
  await receive({ ...event, seq: 1 })
  await receive({ ...event, seq: 1 })
  await receive({ ...event, seq: 2, anonymous: true })
  expect(await events.owed()).toHaveLength(0)
  expect((await shares.list(page))[0]?.held).toBe(1)
  expect(await events.read({ page, id, ownerRef: "replacement" })).toEqual([])
  expect(await shares.list(page, "replacement")).toEqual([])
  await expect(shares.checkOwner(page, id, "replacement")).rejects.toThrow("another agent")
  expect(await events.read({ page, id, ownerRef: page })).toMatchObject([
    { who: "unverified guest", state: "held" },
    { who: "anonymous", state: "held" },
  ])
  expect((await shares.list(page))[0]?.held).toBe(0)
  await receive({ ...event, seq: 2503 })
  await receive({ ...event, seq: 2504 })
  expect((await events.read({ page, id, ownerRef: page })).slice(-3)).toMatchObject([
    { name: "events_dropped", data: { count: 2500 } },
    { name: "pick" },
    { name: "pick" },
  ])
  const m = {
    type: "state.change",
    scope: "shared",
    source: "edge",
    key: "color",
    rev: 1,
    by: "guest",
  }
  await receive({ ...m, value: "x".repeat(300000) })
  expect(sent.at(-1)).toEqual({ type: "state.reject", key: "color", rev: 1 })
  await receive({ ...m, rev: 2, value: "green" })
  expect(await state.get(at, "color")).toEqual({ value: "green", rev: 2 })
}, 60000)

test("failed publish is visible and retries after backoff, and Access can unshare it", async () => {
  const { shares, db, page, id, fault } = await harness()
  fault.fail = "publish"
  await shares.save(page, id, { visibility: "public" })
  expect((await shares.all())[0]).toMatchObject({
    status: "failed",
    error: "Sharing failed. Refresh and try again.",
  })
  await shares.tick()
  await shares.drain()
  expect(fault.attempts).toBe(1)
  await db.run("UPDATE shares SET retry_at=0")
  await shares.tick()
  await shares.drain()
  await shares.tick()
  await shares.drain()
  expect((await shares.all())[0]?.status).toBe("live")
  expect(fault.attempts).toBe(2)
  const response = await shareRoute(
    new Request("http://localhost/api/shares", {
      method: "POST",
      body: JSON.stringify({ page, id, action: "remove" }),
    }),
    shares,
    false,
  )
  expect(response.status).toBe(200)
  await shares.drain()
  expect(await shares.all()).toEqual([])
}, 60000)

test("a reused address cannot erase the parked owner's share, events or state, which follow resume", async () => {
  const { shares, db, page, id, events, state, at } = await harness()
  await db.run("INSERT INTO page_owners VALUES(?,?,?)", page, id, page)
  await shares.save(page, id, { visibility: "public" })
  await state.set(at, "saved", 42, "owner")
  await events.accept({ page, id, name: "pick", data: { label: "abc" }, who: "owner" }, true)
  expect(await shares.remove(page, undefined, "other")).toBe(0)
  await events.forget(page, undefined, "other")
  await state.forget(page, undefined, "other")
  expect(await events.read({ page, ownerRef: "other" })).toEqual([])
  await db.run("INSERT INTO page_owners VALUES(?,?,?)", "taken", id, "other")
  await shares.resume(page, "taken", "t7")
  expect(await shares.list(page)).toHaveLength(1)
  await shares.resume(page, "new", "t7")
  expect(await shares.list(page)).toHaveLength(0)
  expect(await shares.list("new", page)).toHaveLength(1)
  expect(await events.read({ page: "new", ownerRef: page })).toHaveLength(1)
  expect((await state.get({ ...at, page: "new" }, "saved")).value).toBe(42)
  expect(await shares.remove("new", id, page)).toBe(1)
  await shares.drain()
})

test("owner absence holds a live share until explicit removal", async () => {
  const { shares, page, id } = await harness()
  await shares.save(page, id, { visibility: "public" })
  shares.owners = async () => new Set()
  await shares.tick()
  await shares.drain()
  expect((await shares.all())[0]).toMatchObject({ agentGone: true, status: "live" })
  shares.owners = async () => new Set([page])
  expect((await shares.all())[0]?.agentGone).toBe(false)
})

for (const shared of [false, true])
  test(`reuse opens the same path without inheriting the previous owner's data (shared=${shared})`, async () => {
    const { db, dir, id, page, shares, state, events, at } = await harness()
    await db.run("INSERT INTO page_owners VALUES(?,?,?)", page, id, page)
    if (shared) await shares.save(page, id, { visibility: "public" })
    await state.set(at, "saved", 42, "owner")
    await events.accept({ page, id, name: "pick", data: { label: "abc" }, who: "owner" }, true)
    shares.owners = async () => new Set(["new"])
    const tools = pageActions({
      store: db,
      shares,
      events,
      state,
      files: new Files(async () => {
        throw Error()
      }),
      ownerAt: () => ({ page, identity: "new", address: "t1", machine: null, cwd: dir }),
      sessionTerminal: async () => undefined,
    })
    const open = async () =>
      (
        (await tools
          .find((t) => t.name === "open_page")!
          .run({ terminal: "t1", path: dir } as never)) as { tab: string }
      ).tab.slice(2)
    const key = await open()
    expect(await open()).toBe(key)
    expect(key === id).toBe(!shared)
    expect((await state.get({ ...at, id: key }, "saved")).value).toBeUndefined()
    expect(await events.read({ page, ownerRef: "new" })).toHaveLength(0)
    if (shared) {
      expect(await shares.list(page, page)).toHaveLength(1)
      expect((await state.get(at, "saved")).value).toBe(42)
    }
  })

test("a page whose tab closed is shared as the Library keeps it", async () => {
  const { db, page, id, shares } = await harness()
  const query = () =>
    shareRoute(new Request(`http://localhost/api/shares?page=${page}&id=${id}`), shares, true)
  const before = await (await query()).json()
  // Its tab closes: the pane forgets it, the Library keeps it.
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'ui_state'")
  const state = JSON.parse(row!.value)
  delete state.panes[page]
  await db.run("UPDATE kv SET value = ? WHERE key = 'ui_state'", JSON.stringify(state))
  const after = await (await query()).json()
  expect(after).toMatchObject({ canShare: true, folder: before.folder })
  const saved = await (
    await shareRoute(
      new Request("http://localhost/api/shares", {
        method: "POST",
        body: JSON.stringify({ page, id, action: "save", config: {} }),
      }),
      shares,
      true,
    )
  ).json()
  expect(saved.error).not.toBe("Open the Page first.")
})

test("the person shares a page whose agent has ended, and the agent takes it back", async () => {
  const { db, page, id, shares } = await harness()
  const identity = shares.identity
  shares.identity = () => undefined
  shares.owners = async () => new Set([personOwner])
  const post = (body: object) =>
    shareRoute(
      new Request("http://localhost/api/shares", { method: "POST", body: JSON.stringify(body) }),
      shares,
      true,
    )
  const query = async () =>
    (
      await shareRoute(
        new Request(`http://localhost/api/shares?page=${page}&id=${id}`),
        shares,
        true,
      )
    ).json()
  expect(await query()).toMatchObject({ canShare: true })
  // An agent's own share tool never gets it: only throne's pages pass the person.
  await expect(shares.save(page, id, { visibility: "public" })).rejects.toThrow()
  expect(
    await (await post({ page, id, action: "save", config: { visibility: "public" } })).json(),
  ).not.toHaveProperty("error")
  await shares.tick()
  await shares.drain()
  const owned = () =>
    db.get<{ owner_ref: string }>(
      "SELECT owner_ref FROM shares WHERE page=? AND page_id=?",
      page,
      id,
    )
  expect((await owned())?.owner_ref).toBe(personOwner)
  expect((await shares.all())[0]).toMatchObject({ agentGone: false, status: "live" })
  // Another agent under the same page key never takes it: it did not open this page.
  shares.identity = () => "someone-else"
  expect(await query()).toMatchObject({ canShare: true })
  await shares.reclaim(page, id, "someone-else")
  expect((await owned())?.owner_ref).toBe(personOwner)
  // Its agent is back and opens the page again: the share is its own once more.
  shares.identity = identity
  await db.run("INSERT INTO page_owners VALUES(?,?,?)", page, id, page)
  await shares.reclaim(page, id, page)
  expect((await owned())?.owner_ref).toBe(page)
})
