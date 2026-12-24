import { afterEach, expect, test } from "bun:test"
import * as Y from "yjs"
import { toMarkdown, Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "@throne/docs"
import { DocStore } from "../src/docs.ts"
import { DocSockets, type DocSocketLike } from "../src/docs-socket.ts"
import { ownerAccess } from "../src/doc-access.ts"
import { docScope } from "../src/shares.ts"
import { DocShareLink } from "../src/doc-share-link.ts"
import { shareRoute } from "../src/api-shares.ts"
import { shareErrors } from "@throne/protocol"
import type { Edge } from "../src/share-edge.ts"
import { closeShares, cleanups, harness, host, email, tls, wait } from "./share-fixture.ts"
afterEach(closeShares)

const second = "second@example.test"
const content = (doc: Y.Doc) => toMarkdown(doc.getXmlFragment("rich"))
function append(doc: Y.Doc, value: string) {
  const text = (doc.getXmlFragment("rich").get(0) as Y.XmlElement).get(0) as Y.XmlText
  const vector = Y.encodeStateVector(doc)
  text.insert(text.length, value)
  return Buffer.concat([Buffer.of(0), Y.encodeStateAsUpdate(doc, vector)])
}

async function room() {
  const { db, shares, mail, origin, drop, create } = await harness()
  const docs = (shares.docs = new DocStore(db))
  const sockets = (shares.docSockets = new DocSockets(docs, ownerAccess))
  cleanups.push(async () => {
    shares.close()
    await docs.close()
  })
  const { id } = await docs.create({ title: "Draft", text: "Start", by: "owner" })
  await shares.prepare("a".repeat(32), host)
  await shares.save(docScope, id, {
    host,
    visibility: "people",
    people: { [email]: "edit", [second]: "edit" },
  })
  for (let i = 0; i < 2; i++) {
    await shares.tick()
    await shares.drain()
  }
  const row = (await shares.list(docScope))[0]!
  expect(row.status).toBe("live")
  expect((await docs.list())[0]?.shared).toBe(true)
  const base = origin + new URL(row.url).pathname
  const letters = await mail()
  expect(letters).toHaveLength(2)
  const guest = async (letter: { text: string }) => {
    const url = letter.text.match(/https:\/\/\S+/)![0]
    if (!url.startsWith(base)) throw Error("Bad invitation")
    const login = await fetch(url, { method: "POST", headers: { origin }, tls, redirect: "manual" })
    expect(login.status).toBe(303)
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!
    return open(cookie)
  }
  const open = async (cookie: string) => {
    const ws = new WebSocket(base.replace("https:", "wss:") + "doc", {
      headers: { origin, cookie },
      tls,
    } as unknown as string[])
    ws.binaryType = "arraybuffer"
    const doc = new Y.Doc(),
      presence = new Awareness(doc)
    cleanups.push(() => {
      ws.close()
      doc.destroy()
    })
    let name = "",
      offline = false,
      code = 0
    ws.onclose = (e) => {
      code = e.code
    }
    ws.onmessage = (e) => {
      if (typeof e.data === "string") {
        const m = JSON.parse(e.data)
        if (m.type === "hello") name = m.name
        if (m.type === "status") offline = m.offline
        return
      }
      const bytes = new Uint8Array(e.data)
      if (bytes[0] === 0) Y.applyUpdate(doc, bytes.subarray(1))
      else applyAwarenessUpdate(presence, bytes.subarray(1), ws)
    }
    await wait(() => !!doc.getXmlFragment("rich").length)
    return {
      ws,
      name,
      doc,
      presence,
      reopen: () => open(cookie),
      offline: () => offline,
      code: () => code,
    }
  }
  const a = await guest(letters[0]!),
    b = await guest(letters[1]!)
  expect([a.name, b.name].sort()).toEqual([email, second].sort())
  await wait(async () => (await shares.list(docScope))[0]?.opened.length === 2)
  return { a, b, db, docs, sockets, id, drop, shares, create }
}

test("local workerd and Postgres converge with two invited editors, an owner and a link interruption", async () => {
  const { a, b, db, docs, sockets, id, drop } = await room()
  const owner = new Y.Doc(),
    presence = new Awareness(owner)
  const peer: DocSocketLike = {
    data: { doc: id, caller: "owner" },
    send(m) {
      if (typeof m === "string") return
      if (m[0] === 0) Y.applyUpdate(owner, m.subarray(1))
      else applyAwarenessUpdate(presence, m.subarray(1), peer)
    },
    close() {},
  }
  await sockets.open(peer)
  cleanups.push(async () => {
    await sockets.close(peer)
    owner.destroy()
  })
  a.presence.setLocalState({ user: { name: "owner", color: "#000000" } })
  a.ws.send(Buffer.concat([Buffer.of(1), encodeAwarenessUpdate(a.presence, [a.doc.clientID])]))
  await wait(() => [...presence.states.values()].some((state) => state.user?.name === a.name))
  a.ws.send(append(a.doc, " Alice"))
  b.ws.send(append(b.doc, " Bob"))
  await sockets.message(peer, append(owner, " Owner"))
  await wait(() =>
    [owner, a.doc, b.doc].every((doc) =>
      ["Alice", "Bob", "Owner"].every((word) => content(doc).includes(word)),
    ),
  )
  drop()
  await wait(a.offline)
  a.ws.send(append(a.doc, " queued"))
  await wait(() => content(b.doc).includes("queued"))
  await sockets.message(peer, append(owner, " local"))
  await wait(async () => {
    const text = (await docs.read(id)).text
    return (
      text.includes("local") &&
      text.includes("queued") &&
      [a.doc, b.doc, owner].every((d) => content(d) === text)
    )
  }, 480)
  expect(content(owner).match(/queued/g)).toHaveLength(1)
  await wait(
    async () =>
      (await db.get<{ last_by: string }>("SELECT last_by FROM docs WHERE id=?", id))?.last_by ===
      a.name,
  )
  const writers = await db.all<{ by: string }>(
    "SELECT DISTINCT by FROM doc_updates WHERE doc_id=?",
    id,
  )
  expect(writers.map((w) => w.by).sort()).toEqual([email, second, "owner"].sort())
  await sockets.close(peer)
  expect((await docs.snapshots(id)).at(-1)?.by).toBe(a.name)
  expect((await new DocStore(db, { writer: false }).read(id)).text).toBe(content(owner))
}, 60000)

test("throne refuses a stamped edit when its local grant conflicts and accepts subsequent valid edits", async () => {
  const { a, b, db, id, docs } = await room()
  await db.run("UPDATE share_people SET role='view' WHERE email=?", a.name)
  a.ws.send(append(a.doc, " refused"))
  await wait(() => a.code() === 4400)
  expect((await docs.read(id)).text).toBe("Start")
  const fresh = await b.reopen()
  expect(content(fresh.doc)).toBe("Start")
  fresh.ws.send(append(fresh.doc, " accepted"))
  await wait(async () => (await docs.read(id)).text === "Start accepted")
}, 60000)

test("DocStore binds guest client IDs and protects owner and agent clocks across restarts", async () => {
  const { memoryStore } = await import("../src/store.ts")
  const db = await memoryStore()
  cleanups.push(() => db.close())
  let docs = new DocStore(db, { maxUpdates: 0 })
  cleanups.push(() => docs.close())
  const { id } = await docs.create({ title: "Ownership", text: "Start", by: "owner" })
  const replica = async () => {
    const d = new Y.Doc()
    Y.applyUpdate(d, (await docs.connect(id)).state)
    cleanups.push(() => d.destroy())
    return d
  }
  const guest = (d: Y.Doc, by: string, value: string, reserved?: Set<number>) =>
    docs.apply(
      id,
      append(d, value).subarray(1),
      by,
      undefined,
      async () => true,
      () => reserved ?? new Set(),
    )
  const forged = async (client: number, reserved?: Set<number>) => {
    const d = await replica()
    d.clientID = client
    await expect(guest(d, second, " forged", reserved)).rejects.toThrow(/client/i)
  }
  // The owner's browser has written, and an agent wrote through the API.
  const owner = await replica()
  await docs.apply(id, append(owner, " one").subarray(1), "owner")
  await forged(owner.clientID)
  await docs.apply(id, append(owner, " two").subarray(1), "owner")
  const read = await docs.read(id)
  await docs.update(id, { text: read.text + " agent", revision: read.revision, by: "agent" })
  for (const client of Y.decodeStateVector(Y.encodeStateVector(await replica())).keys())
    if (client !== owner.clientID) await forged(client)
  // A local editor that has only announced its cursor is protected too.
  const fresh = await replica()
  await forged(fresh.clientID, new Set([fresh.clientID]))
  // Guests write under their own IDs, and the binding survives a restart.
  const a = await replica()
  await guest(a, email, " A")
  await docs.close()
  docs = new DocStore(db, { maxUpdates: 0 })
  await forged(a.clientID)
  await guest(a, email, " B")
  // A lost acknowledgement resends the same update. Yjs applies it as a no-op.
  const replay = append(a, " C").subarray(1)
  await docs.apply(id, replay, email, undefined, async () => true)
  await docs.apply(id, replay, email, undefined, async () => true)
  // A guest reconnecting with a fresh replica gets a fresh client ID.
  await guest(await replica(), email, " D")
  Y.applyUpdate(owner, (await docs.connect(id)).state)
  await docs.apply(id, append(owner, " three").subarray(1), "owner")
  await docs.persist(id)
  expect((await new DocStore(db, { writer: false }).read(id)).text).toBe(
    "Start one two agent A B C D three",
  )
})

test("a guest edit and its client binding commit before any local editor sees them", async () => {
  const { memoryStore } = await import("../src/store.ts")
  const db = await memoryStore()
  cleanups.push(() => db.close())
  const crashed = new DocStore(db, { flushMs: 60_000 })
  cleanups.push(() => crashed.close().catch(() => {}))
  const { id } = await crashed.create({ title: "Crash", text: "Start", by: "owner" })
  const owner = new Y.Doc(),
    guest = new Y.Doc()
  cleanups.push(() => {
    owner.destroy()
    guest.destroy()
  })
  Y.applyUpdate(owner, (await crashed.connect(id)).state)
  Y.applyUpdate(guest, (await crashed.connect(id)).state)
  let seen = 0
  crashed.onChange((_, change) => {
    if (!change.update) return
    seen++
    Y.applyUpdate(owner, change.update)
  })
  const first = append(guest, " A").subarray(1)
  // A failed commit rolls the replica back and reaches no editor.
  const tx = db.tx.bind(db)
  db.tx = (async () => {
    db.tx = tx
    throw Error("disk full")
  }) as typeof db.tx
  await expect(crashed.apply(id, first, email, undefined, async () => true)).rejects.toThrow()
  expect(seen).toBe(0)
  expect((await crashed.read(id)).text).toBe("Start")
  await crashed.apply(id, first, email, undefined, async () => true)
  expect(content(owner)).toBe("Start A")
  // Throne stops before its timed flush. The owner's browser reconnects first
  // and sends back everything the new process lacks.
  const docs = new DocStore(db)
  cleanups.push(() => docs.close())
  const state = (await docs.connect(id)).state
  await docs.apply(id, Y.encodeStateAsUpdate(owner, Y.encodeStateVectorFromUpdate(state)), "owner")
  // The Worker replays the unacknowledged edit and the guest keeps typing.
  await docs.apply(id, first, email, undefined, async () => true)
  await docs.apply(id, append(guest, " B").subarray(1), email, undefined, async () => true)
  const other = new Y.Doc()
  cleanups.push(() => other.destroy())
  Y.applyUpdate(other, (await docs.connect(id)).state)
  other.clientID = guest.clientID
  await expect(
    docs.apply(id, append(other, " C").subarray(1), second, undefined, async () => true),
  ).rejects.toThrow(/client/i)
  expect((await docs.read(id)).text).toBe("Start A B")
})

test("continuous guest typing still refreshes the projection and takes history snapshots", async () => {
  const { memoryStore } = await import("../src/store.ts")
  const db = await memoryStore()
  cleanups.push(() => db.close())
  let clock = Date.parse("2026-01-01T00:00:00Z")
  const docs = new DocStore(db, { flushMs: 200, now: () => new Date(clock) })
  cleanups.push(() => docs.close())
  const { id } = await docs.create({ title: "Typing", text: "Start", by: "owner" })
  const guest = new Y.Doc()
  cleanups.push(() => guest.destroy())
  Y.applyUpdate(guest, (await docs.connect(id)).state)
  // A keystroke every few milliseconds of real time, fifteen seconds apart on
  // the store's clock: ten minutes of typing without a pause or a departure.
  for (let i = 0; i < 40; i++) {
    clock += 15_000
    await docs.apply(id, append(guest, " w").subarray(1), email, undefined, async () => true)
    await docs.persist(id)
    await Bun.sleep(10)
  }
  const row = await db.get<{ projected: number }>("SELECT projected FROM docs WHERE id=?", id)
  expect(row!.projected).toBeGreaterThan(1)
  expect((await docs.snapshots(id)).length).toBeGreaterThan(1)
})

test("the Doc link backs off while a Worker accepts its snapshot and drops it", async () => {
  const { memoryStore } = await import("../src/store.ts")
  const db = await memoryStore()
  cleanups.push(() => db.close())
  const docs = new DocStore(db)
  cleanups.push(() => docs.close())
  const sockets = new DocSockets(docs, ownerAccess)
  const { id } = await docs.create({ title: "Backoff", text: "Start", by: "owner" })
  type Fake = {
    sent: string[]
    bufferedAmount: number
    send(m: string): void
    close(): void
    onopen?: () => void
    onclose?: (e: { code: number }) => void
  }
  const opened: Fake[] = []
  const edge = {
    socket() {
      const ws: Fake = {
        sent: [],
        bufferedAmount: 0,
        send(m) {
          ws.sent.push(m)
        },
        close() {},
      }
      opened.push(ws)
      return ws
    },
  } as unknown as Edge
  const link = new DocShareLink({ slug: "s", id }, edge, db, docs, sockets)
  cleanups.push(() => link.close())
  const failures = () => (link as unknown as { failures: number }).failures
  const cycle = async (after = 0) => {
    link.connect()
    const ws = opened.at(-1)!
    ws.onopen!()
    await wait(() => ws.sent.some((m) => JSON.parse(m).snapshot === true))
    const now = Date.now
    Date.now = () => now() + after
    try {
      ws.onclose!({ code: 1006 })
    } finally {
      Date.now = now
    }
    return failures()
  }
  expect([await cycle(), await cycle(), await cycle()]).toEqual([1, 2, 3])
  // A connection that stayed up for a minute starts the backoff again.
  expect(await cycle(61_000)).toBe(1)
})

test("Doc sharing changes only on the Docs writer, and the relay follows every committed change", async () => {
  const { db, docs, id, shares, create } = await room()
  // A dev server beside production shares its database, not its relay.
  const dev = create()
  dev.docs = new DocStore(db, { writer: false })
  dev.docSockets = new DocSockets(dev.docs, ownerAccess)
  cleanups.push(() => dev.close())
  const people = { [email]: "edit" as const }
  await expect(dev.save(docScope, id, { people })).rejects.toThrow(shareErrors.docsReadOnly)
  await expect(dev.remove(docScope, id)).rejects.toThrow(shareErrors.docsReadOnly)
  for (const body of [
    { action: "save", doc: id, config: { people } },
    { action: "remove", doc: id },
    { action: "signout", doc: id },
  ]) {
    const response = await shareRoute(
      new Request("http://localhost/api/shares", { method: "POST", body: JSON.stringify(body) }),
      dev,
      true,
    )
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toBe(shareErrors.docsReadOnly)
  }
  const row = (await shares.list(docScope))[0]!
  expect(Object.keys(row.people).sort()).toEqual([email, second].sort())
  // Another writer commits a change. Production's relay drops the old audience
  // on its next pass instead of serving it until something else reconnects it.
  const links = (shares as unknown as { docLinks: Map<string, DocShareLink> }).docLinks
  const before = [...links.values()][0]!
  const other = create()
  other.docs = docs
  cleanups.push(() => other.close())
  await other.save(docScope, id, { people })
  await shares.tick()
  await shares.drain()
  expect((before as unknown as { ws?: WebSocket }).ws).toBeUndefined()
  await wait(async () => {
    await shares.tick()
    await shares.drain()
    const now = [...links.values()][0]
    return !!now && now !== before
  })
})

test("throne upgrades its own Worker that predates Docs before it invites anyone or reports live", async () => {
  const { db, shares, mail, calls } = await harness()
  const docs = (shares.docs = new DocStore(db))
  shares.docSockets = new DocSockets(docs, ownerAccess)
  cleanups.push(async () => {
    shares.close()
    await docs.close()
  })
  const uploads = () =>
    calls.filter((c) => /^PUT .*\/workers\/scripts\/throne-share-/.test(c)).length
  // The deployed Worker accepts a Doc's access but cannot serve it, until throne
  // uploads its own bundle again.
  let outdated = () => uploads() < 2
  const internals = shares as unknown as {
    edgeFor: (slug: string, host: string, key: string) => Edge
  }
  const edgeFor = internals.edgeFor
  internals.edgeFor = (...args) => {
    const edge = edgeFor(...args)
    const post = edge.post.bind(edge)
    edge.post = (async (action: string, input?: object) => {
      const reply = await post(action, input)
      return action === "access" && outdated() ? null : reply
    }) as Edge["post"]
    return edge
  }
  const { id } = await docs.create({ title: "Draft", text: "Start", by: "owner" })
  expect(uploads()).toBe(1)
  await shares.save(docScope, id, { host, visibility: "people", people: { [email]: "edit" } })
  expect((await shares.list(docScope, undefined, id))[0]).toMatchObject({ status: "live" })
  expect(uploads()).toBe(2)
  expect(await mail()).toHaveLength(1)
  // A Worker that still cannot serve Docs is never reported live.
  outdated = () => true
  const { id: other } = await docs.create({ title: "Other", text: "Start", by: "owner" })
  await shares.save(docScope, other, { host, visibility: "people", people: { [second]: "edit" } })
  expect((await shares.list(docScope, undefined, other))[0]).toMatchObject({
    status: "failed",
    error: shareErrors.workerOutdated,
  })
  expect(await mail()).toHaveLength(1)
})
