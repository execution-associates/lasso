import { afterEach, expect, test } from "bun:test"
import * as Y from "yjs"
import { toMarkdown, Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "@lasso/docs"
import { DocStore } from "../src/docs.ts"
import { DocSockets, type DocSocketLike } from "../src/docs-socket.ts"
import { ownerAccess } from "../src/doc-access.ts"
import { docScope } from "../src/shares.ts"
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
  const { db, shares, mail, origin, drop } = await harness()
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
  return { a, b, db, docs, sockets, id, drop }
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

test("lasso refuses a stamped edit when its local grant conflicts and accepts subsequent valid edits", async () => {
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
