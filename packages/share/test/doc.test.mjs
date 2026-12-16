import test from "node:test"
import assert from "node:assert/strict"
import * as Y from "yjs"
import * as encoding from "lib0/encoding"
import * as decoding from "lib0/decoding"
import { local, email, until } from "./local.mjs"

const other = "other@example.test",
  reader = "reader@example.test"
const people = { [email]: "edit", [other]: "edit", [reader]: "view" }
const frame = (payload, tag = 0) => Buffer.concat([Buffer.from([tag]), payload])
const snapshot = (doc) => ({
  type: "doc",
  snapshot: true,
  data: frame(Y.encodeStateAsUpdate(doc)).toString("base64"),
})
function seed() {
  const doc = new Y.Doc(),
    p = new Y.XmlElement("paragraph"),
    text = new Y.XmlText()
  doc.getXmlFragment("rich").push([p])
  p.push([text])
  text.insert(0, "start")
  return doc
}
function insert(doc, value) {
  const vector = Y.encodeStateVector(doc)
  doc.getXmlFragment("rich").get(0).get(0).insert(0, value)
  return frame(Y.encodeStateAsUpdate(doc, vector))
}
function cursor() {
  const e = encoding.createEncoder()
  for (const n of [1, 123, 999]) encoding.writeVarUint(e, n)
  encoding.writeVarString(
    e,
    JSON.stringify({ user: { name: "Owner", color: "#000000" }, email: reader, cursor: null }),
  )
  return frame(encoding.toUint8Array(e), 1)
}
async function room(t) {
  const x = await local(t)
  const config = await x.setup("doc", { kind: "doc", people })
  const { base } = config
  const link = await x.link("doc"),
    doc = seed()
  link.send(snapshot(doc))
  const connect = async (cookie = "") => {
    const res = await x.fetch(base + "doc", {
      headers: { upgrade: "websocket", cookie, origin: x.origin },
    })
    assert.equal(res.status, 101)
    const ws = res.webSocket,
      queue = []
    ws.addEventListener("message", ({ data }) => {
      if (typeof data === "string") queue.push(JSON.parse(data))
      else {
        const bytes = Buffer.from(data)
        queue.push({ type: bytes[0] === 1 ? "cursor" : "update", bytes: bytes.subarray(1) })
      }
    })
    ws.addEventListener("close", (e) => queue.push({ type: "close", code: e.code }))
    ws.accept()
    const next = (type, match = () => true) =>
      until(() => {
        const i = queue.findIndex((m) => m.type === type && match(m))
        return i < 0 ? null : queue.splice(i, 1)[0]
      })
    return { next, queue, send: (data) => ws.send(data) }
  }
  const guest = async (cookie, level = "edit") => {
    const peer = await connect(cookie)
    assert.equal((await peer.next("hello")).level, level)
    const replica = new Y.Doc()
    replica.getXmlFragment("rich")
    Y.applyUpdate(replica, (await peer.next("update")).bytes)
    return { ...peer, replica }
  }
  return { x, link, doc, base, config, guest, connect }
}

test("Doc edits and cursors cross sessions with edge identities, never wire identities", async (t) => {
  const { x, link, doc, guest } = await room(t)
  const a = await guest(await x.login("doc")),
    b = await guest(await x.login("doc", other))
  a.send(insert(a.replica, "A"))
  await a.next("received")
  const m = await link.next("doc")
  assert.equal(m.email, email)
  assert.equal(m.level, "edit")
  Y.applyUpdate(doc, Buffer.from(m.data, "base64").subarray(1))
  link.send({ type: "docAck", id: m.id, ok: true })
  Y.applyUpdate(b.replica, (await b.next("update")).bytes)
  b.send(insert(b.replica, "B"))
  Y.applyUpdate(a.replica, (await a.next("update")).bytes)
  assert.equal(a.replica.getXmlFragment("rich").toString(), "<paragraph>BAstart</paragraph>")
  const next = await link.next("doc")
  assert.equal(next.email, other)
  link.send({ type: "docAck", id: next.id, ok: true })
  for (const [sender, receiver, author] of [
    [a, b, email],
    [b, a, other],
  ]) {
    sender.send(cursor())
    const packet = await link.next("doc")
    const { bytes } = await receiver.next("cursor")
    assert.equal(packet.email, author)
    assert.equal(packet.data, frame(bytes, 1).toString("base64"))
    const d = decoding.createDecoder(bytes)
    assert.equal(decoding.readVarUint(d), 1)
    assert.equal(decoding.readVarUint(d), packet.peer)
    assert.equal(decoding.readVarUint(d), 1)
    const state = JSON.parse(decoding.readVarString(d))
    assert.equal(state.user.name, author)
    assert.equal(state.email, undefined)
  }
  a.send(JSON.stringify({ type: "doc", email: other, data: next.data }))
  assert.equal((await a.next("close")).code, 4400)
})

test("Doc role changes, removal and global signout close active sessions immediately", async (t) => {
  const { x, guest, config, connect } = await room(t)
  const cookie = await x.login("doc")
  const sockets = async () =>
    (await (await x.fetch(config.base, { headers: { "test-sockets": "1" } })).json()).length
  await guest(cookie)
  await guest(await x.login("doc", other))
  const v = await guest(await x.login("doc", reader), "view")
  v.send(insert(v.replica, "no"))
  assert.equal((await v.next("close")).code, 4403)
  // Read workerd's live set directly. Miniflare may defer a close initiated
  // from an HTTP request until the client next writes to that socket.
  assert.equal(await sockets(), 2)
  assert.equal(
    (await x.api("doc", "access", { ...config, people: { [email]: "view" } })).status,
    204,
  )
  assert.equal(await sockets(), 0)
  await guest(cookie, "view")
  assert.equal(await sockets(), 1)
  await x.api("doc", "signout")
  assert.equal(await sockets(), 0)
  assert.equal((await (await connect(cookie)).next("close")).code, 4403)
})

test("Doc route isolates the signed editor from sandboxed Pages and anonymous viewers", async (t) => {
  const { x, base, guest, config } = await room(t)
  const cookie = await x.login("doc")
  assert.match(await (await x.fetch(base)).text(), /Email address/)
  const res = await x.fetch(base, { headers: { cookie } })
  assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/)
  assert.doesNotMatch(await res.text(), /Email address/)
  for (const [path, origin] of [
    ["doc", "null"],
    ["_ws", x.origin],
    ["doc", "https://else.test"],
  ])
    assert.equal(
      (await x.fetch(base + path, { headers: { origin, cookie, upgrade: "websocket" } })).status,
      404,
    )
  assert.equal((await x.api("doc", "access", { ...config, kind: "page" })).status, 409)
  assert.equal(
    (await x.api("doc", "access", { ...config, visibility: "public", anonymousWrite: true }))
      .status,
    400,
  )
  await x.api("doc", "access", { ...config, visibility: "public" })
  const publicGuest = await guest("", "view")
  publicGuest.send(insert(publicGuest.replica, "no"))
  assert.equal((await publicGuest.next("close")).code, 4403)
})

test("Doc invalid frames isolate the sender and leave the authoritative replica usable", async (t) => {
  const { x, guest, link } = await room(t)
  const cookie = await x.login("doc"),
    b = await guest(await x.login("doc", other))
  for (const invalid of [
    Buffer.from([0, 255]),
    Buffer.alloc(4 * 1024 * 1024 + 2),
    frame(Buffer.alloc(16385), 1),
    null,
  ]) {
    const a = await guest(cookie)
    a.send(invalid ?? insert(a.replica, "bad\0input"))
    assert.equal((await a.next("close")).code, 4400)
  }
  b.send(insert(b.replica, "good"))
  assert.equal((await link.next("doc")).email, other)
  const fresh = await guest(cookie)
  assert.equal(fresh.replica.getXmlFragment("rich").toString(), "<paragraph>goodstart</paragraph>")
})

test("Doc offline queue fans out edits, pauses at capacity and replays until durable ack", async (t) => {
  const { x, link, guest, doc } = await room(t)
  const a = await guest(await x.login("doc")),
    b = await guest(await x.login("doc", other))
  link.close()
  await a.next("status", (s) => s.offline)
  a.send(insert(a.replica, "a"))
  Y.applyUpdate(b.replica, (await b.next("update")).bytes)
  b.send(insert(b.replica, "b"))
  Y.applyUpdate(a.replica, (await a.next("update")).bytes)
  for (let n = 2; n < 256; n++) a.send(insert(a.replica, "x"))
  await b.next("status", (s) => s.paused && s.offline)
  a.send(insert(a.replica, "crossed pause"))
  assert.equal((await a.next("close")).code, 1013)
  const resume = await x.link("doc")
  resume.send(snapshot(doc))
  await b.next("status", (s) => s.paused && !s.offline)
  const first = await resume.next("doc")
  Y.applyUpdate(doc, Buffer.from(first.data, "base64").subarray(1))
  resume.close()
  const again = await x.link("doc")
  again.send(snapshot(doc))
  await b.next("status", (s) => s.paused && !s.offline)
  b.queue.splice(0)
  const retry = await again.next("doc")
  assert.equal(retry.id, first.id)
  again.send({ type: "docAck", id: first.id, ok: true })
  await b.next("status", (s) => !s.paused && !s.offline)
  assert.equal((await again.next("doc")).email, other)
})

test("Doc negative acknowledgement discards rejected state and reloads from lasso", async (t) => {
  const { x, link, guest, doc } = await room(t)
  const cookie = await x.login("doc"),
    a = await guest(cookie)
  a.send(insert(a.replica, "refused"))
  const m = await link.next("doc")
  link.send({ type: "docAck", id: m.id, ok: false })
  link.send(snapshot(doc))
  assert.equal((await a.next("close")).code, 4400)
  const fresh = await guest(cookie)
  assert.equal(fresh.replica.getXmlFragment("rich").toString(), "<paragraph>start</paragraph>")
})

test("Doc room reconstruction retains queued edits and attribution from SQLite", async (t) => {
  const { x, guest, link, doc, base } = await room(t)
  const a = await guest(await x.login("doc"))
  link.close()
  await a.next("status", (s) => s.offline)
  a.send(insert(a.replica, "saved"))
  await a.next("received")
  const reload = async () =>
    assert.equal((await x.fetch(base, { headers: { "test-reload-room": "1" } })).status, 204)
  await reload()
  const b = await guest(await x.login("doc", other))
  assert.equal(b.replica.getXmlFragment("rich").toString(), "<paragraph>savedstart</paragraph>")
  const again = await x.link("doc")
  again.send(snapshot(doc))
  const edit = await again.next("doc")
  assert.equal(edit.email, email)
  again.send({ type: "docAck", id: edit.id, ok: true })
  b.send(insert(b.replica, "second"))
  assert.equal((await again.next("doc")).email, other)
  await reload()
  const v = await guest(await x.login("doc", reader), "view")
  assert.equal(
    v.replica.getXmlFragment("rich").toString(),
    "<paragraph>secondsavedstart</paragraph>",
  )
})
