import test from "node:test"
import assert from "node:assert/strict"
import { local, email, sha, until } from "./local.mjs"
test("publish, sign in and load the capability document", async (t) => {
  const x = await local(t),
    { base } = await x.setup("one")
  assert.equal(await x.publish("one"), 2)
  const cookie = await x.login("one"),
    ws = await x.guest(base, cookie),
    hello = await ws.next("hello")
  const doc = await x.fetch(base + "_p/" + hello.token + "/index.html")
  assert.equal(doc.status, 200)
  const html = await doc.text()
  assert.deepEqual(hello.viewer, { role: "guest", name: email })
  assert.ok(hello.secret && !hello.token.includes(hello.secret))
  assert.ok(html.includes(`window.__lassoBridge="${hello.secret}"`))
  assert.ok(html.includes("__lassoStorage"))
})
test("a signed-in guest of another share cannot open a named page", async (t) => {
  const x = await local(t)
  const invited = "reader@h-bar.solutions"
  const { base } = await x.setup("deck", { people: { [invited]: "view" } })
  await x.publish("deck")
  await x.setup("other")
  const outsider = await x.login("other")
  assert.equal((await (await x.guest(base, outsider)).next("close")).code, 4001)
  assert.equal((await x.api("deck", "invite", { email })).status, 400)
  const guest = await x.guest(base, await x.login("deck", invited))
  const hello = await guest.next("hello")
  assert.equal(hello.viewer.name, invited)
  assert.match(
    await (await x.fetch(`${base}_p/${hello.token}/index.html`)).text(),
    /<p>Example<\/p>/,
  )
})
const emit = (ws, n) =>
  ws.send({ type: "event", name: "pick", who: email, data: { n, label: "hello" } })
const other = "other@example.test"
const state = async (ws, m) => {
  ws.send({ type: "state", id: 1, scope: "shared", key: "a", ...m })
  return ws.next("state.result")
}
test("signature binds method, path, timestamp and bytes, survives delete and rejects replay", async (t) => {
  const x = await local(t),
    url = "/_lasso/api/a/delete",
    request = x.signed(url, "{}")
  await x.setup("a")
  for (const bad of [
    { ...x.signed(url, "{}", Date.now() - 1000), body: "[]" },
    { ...x.signed(url, "{}", Date.now(), "PUT"), method: "POST" },
    x.signed(url, "{}", Date.now() - 61000),
    x.signed(url, "{}", Date.now() + 65000),
    { method: "POST" },
  ])
    assert.equal((await x.fetch(url, bad)).status, 401)
  assert.equal((await x.fetch("/_lasso/api/b/delete", request)).status, 401)
  for (const endpoint of [url + "?a=1", "/_lasso/api/a/signout", "https://solo.test" + url])
    assert.equal((await x.fetch(endpoint, request)).status, 401)
  assert.deepEqual(
    await Promise.all([1, 2].map(async () => (await x.fetch(url, request)).status)).then((v) =>
      v.toSorted(),
    ),
    [204, 401],
  )
  assert.equal((await x.fetch(url, request)).status, 401)
})
test("one-use mail, address and share binding, expiry, removal and global revocation", async (t) => {
  const x = await local(t),
    c = await x.setup("a", { people: { [email]: "edit", [other]: "view" } })
  await x.setup("b")
  await x.publish("a")
  const url = await x.invite("a")
  await x.api("a", "invite", { email })
  assert.equal(x.mail.length, 1)
  assert.equal(x.mail[0].subject, "Owner shared Example with you")
  assert.ok(x.mail[0].html.includes(url))
  const exchange = (link, headers = {}) =>
    x.fetch(link, { method: "POST", redirect: "manual", headers: { origin: x.origin, ...headers } })
  for (const invalid of [url + "x", url + "&email=" + other, url.replace("/a/", "/b/")])
    assert.equal((await exchange(invalid)).status, 403)
  assert.equal((await exchange(url, { "test-expired": "1" })).status, 403)
  for (let n = 0; n < 2; n++) {
    const page = await x.fetch(url)
    assert.equal(page.status, 200)
    assert.ok((await page.text()).includes("Continue as"))
    assert.equal(page.headers.get("referrer-policy"), "no-referrer")
  }
  assert.equal((await exchange(url, { origin: "https://wrong.test" })).status, 403)
  const r = await exchange(url)
  assert.equal(r.status, 303)
  const set = r.headers.get("set-cookie")
  for (const part of [
    "__Secure-",
    "Secure",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=2592000",
    "Path=/a/",
  ])
    assert.ok(set.includes(part))
  assert.equal((await exchange(url)).status, 403)
  assert.ok((await (await x.fetch(url)).text()).includes("no longer good"))
  const first = await x.guest(c.base, set.split(";")[0]),
    second = await x.guest(c.base, await x.login("a", other))
  const { token } = await first.next("hello"),
    file = c.base + "_p/" + token + "/index.html"
  await second.next("hello")
  assert.equal((await state(second, { op: "set", value: 1 })).ok, false)
  const link = await x.link("a")
  await link.next("presence")
  await x.setup("a", { people: { [other]: "view" } })
  assert.equal((await x.fetch(file)).status, 404)
  assert.deepEqual((await link.next("presence")).viewers, [other])
  await x.api("a", "signout")
  await until(() => link.queue.some((m) => m.type === "presence" && m.viewers.length === 0))
})
test("mail requests have identical responses and sliding limits for IP and email", async (t) => {
  const x = await local(t),
    { base } = await x.setup("a", { people: { [email]: "edit", [other]: "edit" } })
  const ask = async (address, ip) => {
    const r = await x.fetch(base + "_auth/request", {
      method: "POST",
      headers: { origin: x.origin, "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify({ email: address }),
    })
    assert.equal(r.status, 202)
    assert.equal(await r.text(), "")
  }
  await ask("unknown@example.test", "192.0.2.3")
  for (let n = 0; n < 5; n++) await ask(email, "192.0.2.1")
  await until(() => x.mail.length === 3)
  await ask(email, "192.0.2.2")
  await ask(other, "192.0.2.1")
  await ask(other, "192.0.2.2")
  await until(() => x.mail.length >= 4)
  assert.equal(x.mail.length, 4)
  assert.equal(x.mail[3].to, other)
})
test("capabilities, document-only injection, stale versions, hash negotiation and quotas", async (t) => {
  const x = await local(t),
    { base } = await x.setup("a", { people: { [email]: "edit", [other]: "edit" } })
  const file = { path: "index.html", sha256: sha("body"), size: 4 },
    stage = (files) => x.api("a", "manifest", { files })
  assert.equal((await stage([{ ...file, path: "../index.html" }])).status, 400)
  assert.equal((await stage([{ ...file, size: 25 * 1024 * 1024 + 1 }])).status, 413)
  assert.equal(
    (
      await stage(
        Array.from({ length: 5 }, (_, i) => ({
          ...file,
          path: i ? String(i) : file.path,
          size: 25 * 1024 * 1024,
        })),
      )
    ).status,
    413,
  )
  const { version } = await (await stage([file])).json()
  assert.equal((await x.api("a", "blob/" + file.sha256, Buffer.from("bad"))).status, 400)
  assert.equal((await x.api("a", "publish", { version })).status, 409)
  await x.publish("a")
  const ws = await x.guest(base, await x.login("a")),
    root = base + "_p/" + (await ws.next("hello")).token + "/",
    doc = root + "index.html"
  const shell = await x.fetch(base)
  assert.ok(shell.headers.get("content-security-policy").includes("default-src 'none'"))
  assert.ok(!(await shell.text()).includes("Example"))
  const res = await x.fetch(doc)
  assert.equal(res.headers.get("access-control-allow-origin"), "*")
  const policy = res.headers.get("content-security-policy")
  assert.ok(policy.startsWith("sandbox allow-scripts") && !policy.includes("allow-same-origin"))
  assert.equal(
    await (await x.fetch(doc, { headers: { "sec-fetch-dest": "empty" } })).text(),
    "<!doctype html><p>Example</p>",
  )
  assert.equal(await (await x.fetch(root + "app.js")).text(), "void 0")
  for (const path of [
    root + "..%2findex.html",
    root + "%5cindex.html",
    base + "_p/" + "0".repeat(64) + "/index.html",
  ])
    assert.equal((await x.fetch(path)).status, 404)
  assert.equal((await x.fetch(doc, { headers: { cookie: await x.login("a", other) } })).status, 404)
  assert.equal(await x.publish("a"), 0)
  await ws.next("hello")
  assert.equal((await x.fetch(doc)).status, 404)
})
test("mine, shared, limits, attribution, link conflict resolution and reconnect tombstones", async (t) => {
  const x = await local(t),
    { base } = await x.setup("a", { people: { [email]: "edit", [other]: "edit" } })
  await x.publish("a")
  const a = await x.guest(base, await x.login("a")),
    b = await x.guest(base, await x.login("a", other)),
    link = await x.link("a")
  await a.next("hello")
  await b.next("hello")
  assert.equal((await state(a, { scope: "mine", op: "set", value: 12 })).rev, 1)
  assert.equal((await state(b, { scope: "mine", op: "get" })).rev, 0)
  assert.equal((await state(a, { op: "set", value: 13, by: "spoof" })).rev, 2)
  const stamp = (await b.next("state.change")).by
  assert.match(stamp, /^[a-f0-9]{64}$/)
  assert.equal((await link.next("state.change")).by, email)
  assert.equal((await state(link, { op: "set", value: 22, rev: 2 })).rev, 2)
  assert.equal((await a.next("state.change")).by, "lasso")
  assert.equal((await b.next("state.change")).value, 22)
  assert.ok(!link.queue.some((m) => m.type === "state.change"))
  assert.equal((await state(link, { op: "set", value: 11, rev: 1 })).current.value, 22)
  assert.equal((await state(a, { op: "delete" })).rev, 3)
  assert.equal((await b.next("state.change")).by, stamp)
  assert.equal((await state(a, { op: "delete" })).rev, 0)
  assert.equal((await state(a, { op: "set", value: "a".repeat(256 * 1024) })).ok, false)
  assert.equal((await state(a, { op: "set", key: "a".repeat(201), value: 1 })).ok, false)
  await state(a, { scope: "mine", op: "delete" })
  const value = "b".repeat(256 * 1024 - 8)
  for (let i = 0; i < 9; i++)
    assert.equal((await state(a, { scope: "mine", key: "ls:" + i, op: "set", value })).ok, i < 8)
  const next = await x.link("a"),
    snapshot = await next.next("state.change")
  assert.equal(snapshot.rev, 3)
  assert.ok(!("value" in snapshot))
  next.send({ type: "send_page", data: "hello" })
  for (const s of [a, b]) assert.equal((await s.next("message")).data, "hello")
})
test("public dedicated host, anonymous identity, ordered offline events, rate and acknowledgments", async (t) => {
  const x = await local(t),
    { base } = await x.setup("solo", {
      base: "https://solo.test/",
      visibility: "public",
      people: {},
    })
  await x.publish("solo")
  async function open() {
    const r = await x.fetch(base)
    assert.equal(r.status, 200)
    return x.guest(base, r.headers.get("set-cookie").split(";")[0])
  }
  const a = await open(),
    b = await x.guest(base, ""),
    hello = await a.next("hello")
  assert.deepEqual(hello.viewer, { role: "anonymous" })
  assert.ok(hello.token === (await b.next("hello")).token)
  assert.equal((await x.fetch(base + "_p/" + hello.token + "/index.html")).status, 200)

  for (const [name, reason] of [
    ["undeclared", "undeclared"],
    ["pick", "too-large"],
  ]) {
    a.send({ type: "event", id: "same", name, data: "x".repeat(8192) })
    assert.deepEqual(await a.next("event.result"), {
      type: "event.result",
      id: "same",
      accepted: false,
      reason,
    })
  }
  a.send({ lasso: 2, type: "event", name: "pick" })
  for (let n = 0; n < 60; n++) emit(a, n)
  for (const id of ["limit", "cooldown"]) {
    a.send({ type: "event", id, name: "pick" })
    assert.deepEqual(await a.next("event.result"), {
      type: "event.result",
      id,
      accepted: false,
      reason: "rate-limited",
    })
  }
  assert.ok(!b.queue.some((m) => m.type === "event.result"))
  await state(a, { op: "get" })
  emit(b, 100)
  await state(b, { op: "get" })
  const link = await x.link("solo")
  for (let n = 0; n < 61; n++) {
    const event = await link.next("event")
    assert.equal(event.who, "anonymous")
    assert.equal(event.anonymous, true)
    assert.equal(event.data.n, n === 60 ? 100 : n)
    assert.equal(event.data.label, "hel")
  }
  link.send({ type: "ack", seq: 60 })
  await state(link, { op: "get" })
  const next = await x.link("solo")
  assert.equal((await next.next("event")).seq, 61)
})
test("anonymous share and address limits protect the signed backlog", async (t) => {
  const x = await local(t),
    { base } = await x.setup("overflow", { visibility: "public" })
  await x.publish("overflow")
  const signed = await x.guest(base, await x.login("overflow"))
  emit(signed, -1)
  await state(signed, { op: "get" })
  for (let n = 0; n < 7; n++) {
    const viewer = await x.guest(base, "", `192.0.2.${n < 3 ? 1 : n}`)
    await viewer.next("hello")
    for (let i = 0; i < 60; i++) emit(viewer, n * 60 + i)
    await state(viewer, { op: "get" })
    viewer.close()
  }
  const link = await x.link("overflow")
  assert.equal((await link.next("presence")).dropped, 50)
  const events = link.queue.filter((m) => m.type === "event")
  assert.equal(events.length, 251)
  assert.equal(events[0].who, email)
  assert.deepEqual(
    events.slice(1).map((e) => e.data.n),
    Array.from({ length: 250 }, (_, i) => (i < 70 ? i + 50 : i + 110)),
  )
})

test("upgrades enforce origin and one-use link signatures", async (t) => {
  const x = await local(t),
    { base } = await x.setup("a"),
    url = "/_lasso/link/a",
    req = x.signed(url)
  assert.equal(
    (
      await x.fetch(base + "_ws", {
        headers: { upgrade: "websocket", origin: "https://other.test" },
      })
    ).status,
    404,
  )
  assert.equal((await x.fetch(url, { headers: { upgrade: "websocket" } })).status, 401)
  const r = await x.fetch(url, req)
  assert.equal(r.status, 101)
  r.webSocket.accept()
  assert.equal((await x.fetch(url, req)).status, 401)
  r.webSocket.close()
})

test("unknown slugs stay empty, deletion erases only the selected R2 prefix", async (t) => {
  const x = await local(t)
  assert.equal((await x.fetch("/unknown/")).status, 404)
  assert.equal((await x.api("unknown", "signout")).status, 404)
  const a = await x.setup("one"),
    b = await x.setup("two")
  for (const slug of ["one", "two"]) assert.equal(await x.publish(slug), 2)
  const ws = await x.guest(a.base, await x.login("one")),
    token = (await ws.next("hello")).token
  assert.equal((await x.fetch(b.base + "_p/" + token + "/index.html")).status, 404)
  await x.api("one", "delete")
  assert.equal((await x.fetch(a.base)).status, 404)
  await x.setup("one")
  assert.equal(await x.publish("one"), 2)
  assert.equal(await x.publish("two"), 0)
})
test("public device cookies separate mine, verify signatures and require explicit shared writes", async (t) => {
  const x = await local(t),
    c = await x.setup("solo", { base: "https://solo.test/", visibility: "public" })
  await x.publish("solo")
  const cookie = (await x.fetch(c.base)).headers.get("set-cookie").split(";")[0]
  assert.ok(cookie.startsWith("__Host-"))
  const a = await x.guest(c.base, cookie),
    b = await x.guest(c.base, cookie + "x")
  await a.next("hello")
  await b.next("hello")
  assert.equal((await state(a, { op: "set", value: 1 })).ok, false)
  assert.ok((await state(a, { op: "set", scope: "mine", value: 2 })).ok)
  assert.equal((await state(b, { op: "get", scope: "mine" })).ok, false)
  const again = await x.guest(c.base, cookie)
  assert.equal((await state(again, { op: "get", scope: "mine" })).value, 2)
  await x.setup("solo", { ...c, anonymousWrite: true })
  assert.ok((await state(a, { op: "set", value: 3 })).ok)
})
test("link requests require JSON or form and same origin, and group IPv6 by /64", async (t) => {
  const x = await local(t),
    { base } = await x.setup("v6")
  const ask = async (origin, type, ip) => {
    const r = await x.fetch(base + "_auth/request", {
      method: "POST",
      headers: { origin, "content-type": type, "cf-connecting-ip": ip },
      body:
        type === "application/x-www-form-urlencoded"
          ? new URLSearchParams({ email })
          : JSON.stringify({ email }),
    })
    assert.equal(r.status, 202)
  }
  await ask("null", "application/json", "::1")
  await ask(x.origin, "text/plain", "::1")
  for (let n = 1; n <= 5; n++)
    await x.fetch(base + "_auth/request", {
      method: "POST",
      headers: {
        origin: x.origin,
        "content-type": "application/json",
        "cf-connecting-ip": `2001:db8::${n}`,
      },
      body: JSON.stringify({ email: `${n}@example.test` }),
    })
  await ask(x.origin, "application/json", "2001:0db8:0:0::f")
  await ask(x.origin, "application/x-www-form-urlencoded", "2001:db8:0:1::1")
  await until(() => x.mail.length)
  assert.equal(x.mail.length, 1)
})
const counts = (r) => r.results.map((s) => s.accepted)
async function clock(t) {
  const x = await local(t),
    { base } = await x.setup("clock"),
    start = Date.now()
  return async (ms, ...steps) =>
    (
      await x.fetch(base, {
        method: "POST",
        headers: { "test-store": "1" },
        body: JSON.stringify({ at: start + ms, steps }),
      })
    ).json()
}
test("sliding event and state windows survive device rotation", async (t) => {
  const run = await clock(t),
    events = { op: "event", count: 40 },
    read = { op: "get", count: 200 }
  assert.deepEqual(counts(await run(0, events, read)), [40, 200])
  assert.deepEqual(counts(await run(30000, events, read)), [20, 200])
  assert.deepEqual(counts(await run(59999, events, read)), [0, 200])
  const next = await run(60000, events, read)
  assert.deepEqual(counts(next), [40, 200])
  assert.equal(next.burst[0].count, 60)
  assert.deepEqual(
    counts(
      await run(61000, ...[1, 2, 3, 4].map((n) => ({ ...read, count: 300, viewer: "d." + n }))),
    ),
    [300, 300, 300, 300],
  )
})
test("viewer budgets, oldest device eviction, expiry, and shared tombstone acknowledgment", async (t) => {
  const run = await clock(t),
    guest = { viewer: email, distinct: true },
    device = { viewer: "d.first", distinct: true },
    shared = { scope: "shared", link: true, rev: 1000, distinct: true },
    day = 86400000
  let r = await run(0, { ...guest, count: 300 }, { ...device, count: 101 })
  assert.deepEqual(
    r.results.map((s) => s.accepted),
    [300, 100],
  )
  r = await run(
    61000,
    { ...guest, key: "next", count: 201 },
    { ...shared, count: 5000 },
    { ...shared, op: "delete", count: 2, rev: 7000 },
    { ...shared, key: "new", rev: 8000 },
  )
  assert.deepEqual(
    r.results.map((s) => s.accepted),
    [200, 5000, 2, 1],
  )
  assert.equal(r.snapshot, 4999)
  const full = "x".repeat(256 * 1024 - 3)
  r = await run(62000, { viewer: "d.large", value: full }, { viewer: "d.large", key: "second" })
  assert.deepEqual(
    r.results.map((s) => s.accepted),
    [1, 0],
  )
  for (let i = 0; i < 32; i++) await run(63000 + i, { viewer: "d.new" + i, value: full })
  r = await run(64000, { viewer: "d.large", op: "get" }, { viewer: "d.new31", op: "get" })
  assert.equal(r.results[0].rev, 0)
  assert.ok(r.results[1].rev > 0)
  r = await run(31 * day, { viewer: "d.new31", op: "get" }, { ...guest, op: "get" })
  assert.equal(r.results[0].rev, 0)
  assert.ok(r.results[1].rev > 0)
  assert.equal(r.snapshot, 4999)
})
test("edge deletes persist until acknowledged and then release the slot", async (t) => {
  const run = await clock(t),
    write = { scope: "shared", viewer: email },
    month = 31 * 86400000
  await run(0, write, { ...write, op: "delete" })
  assert.equal((await run(month, { op: "ack", rev: 1 })).snapshot, 1)
  assert.equal((await run(2 * month, { op: "ack", rev: 2 })).snapshot, 0)
  assert.equal((await run(3 * month)).snapshot, 0)
})
test("socket limits, missing publication, presence flips and depth guard", async (t) => {
  const x = await local(t),
    { base } = await x.setup("s"),
    cookie = await x.login("s")
  const empty = await x.guest(base, cookie)
  assert.equal((await empty.next("close")).code, 4002)
  await x.publish("s")
  const a = await x.guest(base, cookie)
  await a.next("hello")
  assert.equal((await a.next("presence")).connected, false)
  const link = await x.link("s")
  assert.equal((await a.next("presence")).connected, true)
  for (let n = 1; n < 8; n++) {
    const b = await x.guest(base, cookie)
    await b.next("hello")
  }
  const full = await x.guest(base, cookie)
  assert.equal((await full.next("close")).code, 4003)
  assert.ok(!a.queue.some((m) => m.type === "presence"))
  a.send({ type: "event", name: "pick", data: Array.from({ length: 60 }).reduce((v) => [v], 0) })
  emit(a, 123)
  assert.equal((await link.next("event")).data.n, 123)
})
test("manifest rules reject invalid shapes before staging and ranges stream non-documents", async (t) => {
  const x = await local(t),
    { base } = await x.setup("files", { visibility: "public" }),
    file = { path: "index.html", size: 1, sha256: sha("x") }
  for (const events of [
    null,
    [],
    { forward: [null] },
    { forward: [{ on: "click", selector: "*", name: "pick", pick: [1] }] },
    { fields: { pick: { label: 0 } } },
    { deliver: { pick: "never" } },
    { deliver: { "bad name": "hold" } },
  ])
    assert.equal((await x.api("files", "manifest", { files: [file], events })).status, 400)
  for (const files of [
    [null],
    [file, file],
    [file, { ...file, path: "%2e%2e/a" }],
    Array.from({ length: 501 }, (_, i) => ({ ...file, path: i ? String(i) : "index.html" })),
  ])
    assert.equal((await x.api("files", "manifest", { files })).status, 400)
  await x.publish("files")
  const ws = await x.guest(base, ""),
    hello = await ws.next("hello"),
    root = base + "_p/" + hello.token + "/"
  const get = (range) => x.fetch(root + "app.js", { headers: { range } })
  for (const range of ["bytes=0-1,3-5", "broken", "bytes=4-2", "bytes=-"]) {
    const response = await get(range)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), "void 0")
  }
  for (const path of ["app.js", "index.html"]) {
    const r = await x.fetch(root + path, { method: "HEAD" })
    assert.equal(r.status, 200)
    assert.equal(await r.text(), "")
  }
  const partial = await get("bytes=1-3")
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get("content-range"), "bytes 1-3/6")
  assert.equal(await partial.text(), "oid")
  assert.equal(await (await get("bytes=-1")).text(), "0")
  assert.equal((await get("bytes=9-")).status, 416)
  assert.equal(
    (await x.fetch(root + "index.html", { headers: { range: "bytes=1-3" } })).status,
    200,
  )
})
test("unknown shares, stateless browsing and early rejection do not allocate viewer rows", async (t) => {
  const x = await local(t),
    stats = async () => (await x.fetch("/read/", { headers: { "test-stats": "1" } })).json()
  await x.fetch("/read/")
  assert.deepEqual(await stats(), { active: false, slug: false })
  const path = "/_lasso/api/read/blob/" + sha("x"),
    request = x.signed(path, "x")
  request.headers["test-early"] = "1"
  assert.equal((await x.fetch(path, request)).status, 413)
  request.headers["x-lasso-signature"] = "0".repeat(64)
  assert.equal((await x.fetch(path, request)).status, 401)
  const { base } = await x.setup("read", { visibility: "public" })
  await x.publish("read")
  await x.fetch(base)
  const ws = await x.guest(base, "")
  await ws.next("hello")
  assert.deepEqual(await stats(), { active: true, sessions: 0, capabilities: 0, usage: 0 })
})
test("removing a guest forgets private data, and only 256 KiB is inlined", async (t) => {
  const x = await local(t),
    { base } = await x.setup("data")
  await x.publish("data")
  const a = await x.guest(base, await x.login("data")),
    hello = await a.next("hello")
  for (const key of ["ls:a", "ls:b"])
    assert.ok((await state(a, { scope: "mine", op: "set", key, value: "x".repeat(140000) })).ok)
  const doc = await (await x.fetch(base + "_p/" + hello.token + "/index.html")).text()
  const snapshot = JSON.parse(doc.match(/window\.__lassoStorage=(.*);\n/)[1])
  assert.equal(snapshot.entries.length, 1)
  assert.equal(snapshot.omitted.length, 1)
  await x.setup("data", { people: {} })
  await x.setup("data")
  const again = await x.guest(base, await x.login("data"))
  assert.deepEqual((await state(again, { scope: "mine", op: "keys" })).keys, [])
})
test("a full shared byte budget leaves mine available", async (t) => {
  const run = await clock(t),
    value = "a".repeat(256 * 1024 - 8)
  const r = await run(
    0,
    { scope: "shared", link: true, rev: 1, count: 41, distinct: true, value },
    { value },
  )
  assert.deepEqual(counts(r), [40, 1])
})
test("internal errors return only an opaque incident ID", async (t) => {
  const x = await local(t),
    { base } = await x.setup("error"),
    r = await x.fetch(base, { headers: { "test-failure": "1" } })
  assert.equal(r.status, 500)
  assert.match(await r.text(), /^\{"error":"[a-f0-9-]{12}"\}$/)
})
test("anonymous addresses share 16 slots per /64 and leave room for signed guests", async (t) => {
  const x = await local(t),
    { base } = await x.setup("capacity", {
      visibility: "public",
      people: { [email]: "view" },
      anonymousWrite: true,
    })
  await x.publish("capacity")
  const sockets = []
  for (let i = 0; i < 12; i++)
    for (let j = 0; j < 16; j++) {
      const s = await x.guest(base, "", `2001:db8:0:${i}::${j + 1}`)
      await s.next("hello")
      sockets.push(s)
    }
  const next = await x.guest(base, "", "2001:db8::f1")
  await next.next("hello")
  const open = async () => await (await x.fetch(base, { headers: { "test-sockets": "1" } })).json()
  assert.equal((await open()).filter((ip) => ip === "2001:db8:0:0").length, 16)
  const fresh = await x.guest(base, "", "192.0.2.99")
  await fresh.next("hello")
  assert.equal((await open()).length, 192)
  const guest = await x.guest(base, await x.login("capacity"))
  assert.equal((await guest.next("hello")).viewer.role, "guest")
  assert.equal((await state(guest, { op: "set", value: true })).ok, true)
})

test("mail follows the host across shared and dedicated domains", async (t) => {
  const x = await local(t)
  await x.setup("solo", { base: "https://solo.test/" })
  await x.setup("shared")
  await x.invite("solo")
  await x.invite("shared")
  assert.deepEqual(
    x.mail.map((m) => m.from),
    ["share@mail.solo.test", "share@mail.example.test"],
  )
})

test("returning browsers have two reserved sign-in requests and the proof grants no session", async (t) => {
  const x = await local(t),
    { base } = await x.setup("proof")
  await x.publish("proof")
  const url = await x.invite("proof"),
    r = await x.fetch(url, { method: "POST", headers: { origin: x.origin }, redirect: "manual" })
  const proof = r.headers
    .getSetCookie()
    .find((v) => v.includes("-return="))
    .split(";")[0]
  assert.equal((await (await x.guest(base, proof)).next("close")).code, 4001)
  for (const cookie of ["", "", "", "", proof + "x", proof, proof, proof])
    await x.fetch(base + "_auth/request", {
      method: "POST",
      headers: { cookie, origin: x.origin, "content-type": "application/json" },
      body: JSON.stringify({ email }),
    })
  await until(() => x.mail.length === 6)
})
test("validate access before allocating, escape confirmation text, reject access replay after delete", async (t) => {
  const x = await local(t),
    path = "/_lasso/api/guard/access",
    base = x.origin + "/guard/",
    to = "a$&@example.test"
  const config = {
    base,
    visibility: "people",
    title: "Hi\nthere",
    owner: "Test\u0001",
    people: { [to]: "view" },
  }
  assert.equal((await x.api("guard", "access", { ...config, title: "x".repeat(201) })).status, 400)
  assert.deepEqual(await (await x.fetch(base, { headers: { "test-stats": "1" } })).json(), {
    active: false,
    slug: false,
  })
  const signed = x.signed(path, JSON.stringify(config))
  assert.equal((await x.fetch(path, signed)).status, 204)
  const url = await x.invite("guard", to)
  assert.match(await (await x.fetch(url)).text(), /a\$&amp;@example.test/)
  assert.doesNotMatch(x.mail[0].subject, /\p{Cc}/u)
  const head = await x.fetch(base, { method: "HEAD" })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), "")
  assert.equal(head.headers.get("cross-origin-opener-policy"), "same-origin")
  assert.match(head.headers.get("cache-control"), /no-transform/)
  assert.match(head.headers.get("content-security-policy"), /frame-ancestors 'none'/)
  await x.api("guard", "delete")
  assert.equal((await x.fetch(path, signed)).status, 401)
})

test("a full anonymous address cannot spend another network’s storage or read allowance", async (t) => {
  const run = await clock(t),
    value = "v".repeat(256 * 1024 - 3)
  await run(0, { viewer: "d.keep", ip: "other", value })
  for (let i = 0; i < 10; i++) await run(i + 1, { viewer: "d.rotate" + i, value })
  const r = await run(
    50,
    { viewer: "d.keep", ip: "other", op: "get" },
    { viewer: "d.rotate0", op: "get" },
    { viewer: "d.over", key: "kk", value },
  )
  assert.ok(r.results[0].rev)
  assert.equal(r.results[1].rev, 0)
  assert.equal(r.results[2].accepted, 0)
  const writes = { scope: "shared", key: "same", count: 300 },
    read = { op: "get", count: 900 }
  assert.deepEqual(
    counts(
      await run(
        61000,
        { ...writes, viewer: "d.a" },
        { ...writes, viewer: "d.b" },
        { ...writes, viewer: "d.c" },
        { ...read, viewer: "d.a" },
        { ...read, viewer: "d.b" },
        { op: "get", viewer: "d.c" },
        { op: "get", viewer: "d.c", ip: "other" },
      ),
    ),
    [300, 300, 0, 900, 900, 0, 1],
  )
})
test("signed and anonymous writers each have a bounded share of the shared keys", async (t) => {
  const run = await clock(t)
  for (let n = 0; n < 4; n++) {
    const write = { scope: "shared", distinct: true, count: 300 }
    const r = await run(
      n * 61000,
      { ...write, viewer: email, key: "signed" + n },
      { ...write, viewer: "d." + n, key: "anon" + n },
    )
    assert.deepEqual(counts(r), n === 3 ? [100, 100] : [300, 300])
  }
  assert.deepEqual(counts(await run(300000, { scope: "shared", viewer: other })), [1])
})
test("stateless viewers cannot persist mine and large changes carry only the revision", async (t) => {
  const x = await local(t),
    { base } = await x.setup("large", { visibility: "public", anonymousWrite: true })
  await x.publish("large")
  const a = await x.guest(base, ""),
    b = await x.guest(base, "")
  await a.next("hello")
  await b.next("hello")
  assert.equal((await state(a, { scope: "mine", op: "set", value: 1 })).ok, false)
  const value = "x".repeat(20000)
  await state(a, { op: "set", value })
  const m = await b.next("state.change")
  assert.equal(m.load, true)
  assert.ok(!("value" in m))
  assert.equal((await state(b, { op: "get" })).value, value)
})

test("only live and previous blobs survive publication and an old blob can be uploaded again", async (t) => {
  const x = await local(t)
  await x.setup("history")
  const publish = (v) => x.publish("history", { "index.html": v, "same.txt": "same" })
  assert.equal(await publish("a"), 2)
  assert.equal(await publish("b"), 1)
  assert.equal(await publish("c"), 1)
  assert.equal(await publish("b"), 0)
  assert.equal(await publish("a"), 1)
})
test("viewer ids are HKDF keyed per share, device and guest purposes are independent, presence is coalesced", async (t) => {
  const x = await local(t),
    ids = []
  for (const slug of ["keyone", "keytwo"]) {
    const { base } = await x.setup(slug, { visibility: "public" })
    await x.publish(slug)
    const cookie = (await x.fetch(base)).headers.get("set-cookie").split(";")[0]
    const id = cookie.slice(cookie.indexOf("=") + 1, cookie.lastIndexOf("."))
    assert.ok(cookie.endsWith(x.mac("device", JSON.stringify([base, id]))))
    const forged =
      cookie.slice(0, cookie.lastIndexOf(".") + 1) + x.mac("session", JSON.stringify([base, id]))
    assert.equal(
      (await state(await x.guest(base, forged), { scope: "mine", op: "set", value: 1 })).ok,
      false,
    )
    const a = await x.guest(base, await x.login(slug)),
      b = await x.guest(base, cookie)
    const link = await x.link(slug)
    await state(a, { op: "set", value: 3 })
    const stamp = (await b.next("state.change")).by,
      object = await (await x.fetch(base, { headers: { "test-object": "1" } })).text()
    assert.equal(stamp, x.mac("viewer", JSON.stringify([object, email])))
    ids.push(stamp)
    await link.next("presence")
    await Promise.all(Array.from({ length: 3 }, () => x.guest(base, "")))
    await link.next("presence")
    await new Promise((r) => setTimeout(r, 140))
    assert.equal(link.queue.filter((v) => v.type === "presence").length, 0)
  }
  assert.notEqual(ids[0], ids[1])
})
test("a request within skew remains valid when the body finishes later", async (t) => {
  const x = await local(t)
  await x.setup("slow")
  const path = "/_lasso/api/slow/signout",
    init = x.signed(path, "{}")
  const replay = x.signed(path, "{}", Date.now() - 1000)
  assert.equal((await x.fetch(path, replay)).status, 204)
  replay.headers["test-slow"] = "1"
  assert.equal((await x.fetch(path, replay)).status, 401)
  init.headers["test-slow"] = "1"
  assert.equal((await x.fetch(path, init)).status, 204)
})

test("a new network cannot evict a recently active device at the global byte limit", async (t) => {
  const run = await clock(t),
    value = "x".repeat(256 * 1024 - 3)
  for (let n = 0; n < 32; n++)
    assert.equal(
      (await run(n, { viewer: "d." + n, ip: "network" + n, value })).results[0].accepted,
      1,
    )
  const fresh = { viewer: "d.fresh", ip: "fresh", value }
  assert.equal((await run(33, fresh)).results[0].accepted, 0)
  assert.equal((await run(7 * 86400000 + 34, fresh)).results[0].accepted, 1)
  const reads = await run(
    7 * 86400000 + 35,
    { viewer: "d.0", op: "get" },
    { viewer: "d.1", op: "get" },
  )
  assert.equal(reads.results[0].rev, 0)
  assert.ok(reads.results[1].rev)
})
test("the request ledger evicts the oldest address and an expired device cannot restore storage", async (t) => {
  const x = await local(t),
    { base } = await x.setup("bounded", { visibility: "public" })
  await x.publish("bounded")
  const stats = async (action) =>
    (await x.fetch(base, { headers: { "test-requests": action } })).json()
  const before = await stats("fill")
  await x.fetch(base + "_auth/request", {
    method: "POST",
    headers: { origin: x.origin, "content-type": "application/json" },
    body: JSON.stringify({ email: "absent@example.test" }),
  })
  const after = await stats("count")
  assert.equal(after.n, 1024)
  assert.ok(after.oldest > before.oldest)
  const cookie = (await x.fetch(base)).headers.get("set-cookie").split(";")[0],
    id = cookie.split("=")[1].split(".").slice(0, -1)
  id[1] = String(Date.now() + 86400000)
  const short = id.join("."),
    old = cookie.split("=")[0] + "=" + short + "." + x.mac("device", JSON.stringify([base, short]))
  const guest = await x.guest(base, old)
  assert.ok((await state(guest, { scope: "mine", op: "set", value: 42 })).ok)
  const renewed = (await x.fetch(base, { headers: { cookie: old } })).headers
    .get("set-cookie")
    .split(";")[0]
  assert.notEqual(renewed, old)
  assert.equal((await state(await x.guest(base, renewed), { scope: "mine", op: "get" })).value, 42)
  id[1] = "1"
  const raw = id.join(".")
  const expired =
    cookie.split("=")[0] + "=" + raw + "." + x.mac("device", JSON.stringify([base, raw]))
  assert.equal(
    (await state(await x.guest(base, expired), { scope: "mine", op: "set", value: 1 })).ok,
    false,
  )
})

test("large documents preserve the doctype, split UTF-8 and streamed tail", async (t) => {
  const x = await local(t),
    { base } = await x.setup("big")
  const start = "<!doctype html><html><head>",
    tail = "x".repeat(65535 - start.length) + "界" + "a".repeat(3 * 1024 * 1024)
  await x.publish("big", { "index.html": start + tail })
  const ws = await x.guest(base, await x.login("big")),
    hello = await ws.next("hello")
  const html = await (await x.fetch(base + "_p/" + hello.token + "/index.html")).text()
  assert.ok(html.startsWith(start + "<script>"))
  assert.ok(html.endsWith(tail))
})

test("a device socket loses access when visibility changes to People", async (t) => {
  const x = await local(t),
    { base } = await x.setup("flip", { visibility: "public" })
  await x.publish("flip")
  const device = await x.guest(base, (await x.fetch(base)).headers.get("set-cookie").split(";")[0])
  await device.next("hello")
  await x.setup("flip", { visibility: "people" })
  const link = await x.link("flip")
  link.send({ type: "send_page", data: "private" })
  await state(link, { op: "get" })
  assert.ok(!device.queue.some((m) => m.type === "message"))
})

test("malformed guest traffic exhausts the socket bucket before parsing", async (t) => {
  const x = await local(t),
    { base } = await x.setup("bucket")
  assert.deepEqual(await (await x.fetch(base, { headers: { "test-rejected": "1" } })).json(), {
    initial: 0,
    code: 1008,
    reply: { type: "state.result", id: "busy", ok: false, error: "State rate exceeded" },
  })
})

test("ten earlier requests block a listed email for the day with an identical response", async (t) => {
  const x = await local(t),
    { base } = await x.setup("daily", { people: { [email]: "view", [other]: "view" } })
  await x.fetch(base, { headers: { "test-requests": "daily", "test-email": email } })
  for (const address of [email, "unknown@example.test", other]) {
    const r = await x.fetch(base + "_auth/request", {
      method: "POST",
      headers: { origin: x.origin, "content-type": "application/json" },
      body: JSON.stringify({ email: address }),
    })
    assert.equal(r.status, 202)
    assert.equal(await r.text(), "")
  }
  await until(() => x.mail.length)
  assert.deepEqual(
    x.mail.map((m) => m.to),
    [other],
  )
})
test("shared hosts canonicalize any slug without checking existence", async (t) => {
  const x = await local(t)
  const r = await x.fetch("https://shared.test/unknown?q=1", { redirect: "manual" })
  assert.equal(r.status, 308)
  assert.equal(r.headers.get("location"), "https://shared.test/unknown/?q=1")
  assert.notEqual((await x.fetch("https://solo.test/unknown", { redirect: "manual" })).status, 308)
})
