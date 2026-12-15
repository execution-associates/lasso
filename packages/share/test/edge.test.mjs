import test from "node:test"
import assert from "node:assert/strict"
import { local } from "./local.mjs"
test("publish, sign in and load the capability document", async (t) => {
  const x = await local(t),
    { base } = await x.setup("one")
  assert.equal(await x.publish("one"), 2)
  const cookie = await x.login("one"),
    ws = await x.guest(base, cookie),
    hello = await ws.next("hello")
  const doc = await x.fetch(base + "_p/" + hello.token + "/index.html")
  assert.equal(doc.status, 200)
  assert.ok((await doc.text()).includes("__lassoStorage"))
})
