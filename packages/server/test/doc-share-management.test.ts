import { afterEach, expect, test } from "bun:test"
import { shareRoute } from "../src/api-shares.ts"
import { sharedPage } from "../src/api-settings.ts"
import { DocStore } from "../src/docs.ts"
import { docScope } from "../src/shares.ts"
import { shareErrors } from "@throne/protocol"
import { closeShares, cleanups, email, harness } from "./share-fixture.ts"
afterEach(closeShares)

async function setup() {
  const h = await harness()
  const docs = new DocStore(h.db)
  cleanups.push(() => docs.close())
  const { id: doc } = await docs.create({ title: "Notes", by: "owner", text: "Private draft" })
  h.shares.identity = () => undefined
  h.shares.owners = async () => new Set<string>()
  const act = (name: string, options: object = {}) =>
    h.tools.find((t) => t.name === name)!.run({ terminal: "t1", doc, ...options } as never)
  const tick = async () => {
    await h.shares.tick()
    await h.shares.drain()
  }
  const request = (body?: object) =>
    shareRoute(
      new Request(
        "http://localhost/api/shares" + (body ? "" : `?doc=${doc}`),
        body ? { method: "POST", body: JSON.stringify({ doc, ...body }) } : {},
      ),
      h.shares,
      false,
    )
  return { ...h, docs, doc, act, tick, request }
}

test("Doc sharing always asks, survives the requesting agent and never publishes a Page", async () => {
  const { db, shares, asks, mail, act, tick, doc, request, id } = await setup()
  await expect(act("share", { page: id })).rejects.toThrow("one Page or Doc")
  const { ask_id } = (await act("share", {
    visibility: "people",
    people: { [email]: "edit" },
  })) as { ask_id: string }
  const ask = await asks.get(ask_id)
  expect(ask.why).toContain(`live Doc “Notes” (${doc})`)
  expect(ask.why).toContain(`${email} can edit`)
  expect(ask.why).not.toContain("Private draft")
  expect(await shares.all()).toEqual([])
  expect(await mail()).toHaveLength(0)
  await asks.answer(ask_id, { choice: "approve" })
  await tick()
  expect(await mail()).toHaveLength(1)
  expect(await sharedPage(db, docScope, doc)).toBeUndefined()
  expect(await shares.all()).toMatchObject([{ doc, agentGone: false, status: "live" }])
  await db.run("UPDATE share_people SET opened=1 WHERE email=?", email)
  const listed = await act("list_shares")
  expect(JSON.stringify(listed)).not.toContain(email)
  expect(listed).toMatchObject([
    { doc, people: 1, opened: 1, viewers: 0, url: expect.stringMatching(/^https:/) },
  ])
  expect(await (await request()).json()).toMatchObject({
    canShare: true,
    shares: [{ doc, visibility: "people", people: { [email]: "edit" }, opened: [email] }],
  })
  const change = (await act("share", { people: { [email]: "view" } })) as { ask_id: string }
  expect(change.ask_id).toBeString()
  expect(await act("list_shares")).toMatchObject([{ people: 1 }])
  expect(await (await request()).json()).toMatchObject({
    shares: [{ people: { [email]: "edit" } }],
  })
  await act("unshare")
  await shares.drain()
  await asks.answer(change.ask_id, { choice: "approve" })
  await tick()
  expect(await shares.all()).toEqual([])
})

test("Doc management limits public access, scopes responses and cleans up deleted Docs", async () => {
  const { request, docs, doc, shares, tick } = await setup()
  const save = await request({
    action: "save",
    revision: null,
    config: {
      visibility: "public",
      anonymousWrite: true,
      pushAnonymous: true,
      people: { [email]: "edit" },
    },
  })
  expect(await save.json()).toMatchObject([
    {
      doc,
      status: "live",
      visibility: "public",
      anonymousWrite: false,
      pushAnonymous: false,
      people: { [email]: "view" },
    },
  ])
  const { id } = await docs.create({ title: "Other", by: "owner" })
  await shares.save(docScope, id, { visibility: "private" })
  expect(await (await request()).json()).toMatchObject({ shares: [{ doc }] })
  expect(
    (await request({ action: "save", revision: null, config: { visibility: "private" } })).status,
  ).toBe(400)
  expect((await request({ action: "signout" })).ok).toBeTrue()
  await docs.update(doc, { title: "Revised notes", by: "owner" })
  await tick()
  await tick()
  expect((await shares.all()).find((r) => r.doc === doc)?.title).toBe("Revised notes")
  await docs.remove(doc)
  await tick()
  await shares.drain()
  expect(await shares.all()).toMatchObject([{ doc: id }])
  expect((await request({ action: "save", config: { visibility: "public" } })).status).toBe(400)
})

test("a deleted Doc leaves no share failures, even when a late approval settles", async () => {
  const { db, docs, asks, act, tick, doc } = await setup()
  const failures = () => db.all("SELECT * FROM share_failures WHERE page_id=?", doc)
  await db.run(
    "INSERT INTO share_failures VALUES(?,?,?)",
    docScope,
    doc,
    "Sharing was not changed. " + shareErrors.edge,
  )
  const { ask_id } = (await act("share", {
    visibility: "people",
    people: { [email]: "edit" },
  })) as { ask_id: string }
  await docs.remove(doc)
  expect(await failures()).toEqual([])
  await asks.answer(ask_id, { choice: "approve" })
  await tick()
  expect(await db.all("SELECT * FROM share_requests WHERE page_id=?", doc)).toEqual([])
  expect(await failures()).toEqual([])
})
