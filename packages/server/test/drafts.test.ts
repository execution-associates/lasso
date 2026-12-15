import { expect, test } from "bun:test"
import { Drafts } from "../src/drafts.ts"

const bridge = (drafts = new Drafts()) => {
  return (path: string, body = {}, terminal = "t1", local = true, ready = true) => {
    const request = new Request(`http://localhost/api/draft/${path}`, {
      method: "POST",
      headers: { "x-lasso-terminal": terminal },
      body: JSON.stringify(body),
    })
    return drafts.serve(request, `/api/draft/${path}`, local, () => ready)
  }
}

test("only the matching local editor can take and answer a draft request", async () => {
  const call = bridge()
  expect((await call("mine", {}, "t1", false)).status).toBe(403)
  expect((await call("mine", {}, "host/t1")).status).toBe(400)
  const editor = call("mine")
  expect((await call("mine")).status).toBe(409)
  const read = call("t1")
  const { id } = (await (await editor).json()) as { id: string }
  const response = { id, text: "a\nb", cursor: 1, status: "ok" }
  expect((await call("mine/result", response, "t2")).status).toBe(409)
  expect((await call("mine/result", { ...response, id: "stale" })).status).toBe(409)
  expect((await call("mine/result", response)).status).toBe(200)
  expect(await (await read).json()).toEqual({ text: "a\nb", cursor: 1, status: "ok" })
  expect((await call("mine/result", response)).status).toBe(409)
})

test("a conditional clear can wait for the next poll, never overriding a concurrent edit", async () => {
  const call = bridge()
  const change = { expected: "initial", text: "", cursor: 0 }
  const clear = call("t1", change)
  const concurrent = call("t1", { ...change, text: "other" })
  const editor = call("mine")
  expect(await (await concurrent).json()).toMatchObject({ status: "conflict" })
  const job = (await (await editor).json()) as { id: string }
  expect(job).toMatchObject(change)
  const newer = { text: "initial plus", cursor: 12, status: "conflict" }
  await call("mine/result", { id: job.id, ...newer })
  expect(await (await clear).json()).toEqual(newer)
  expect(await (await call("t1", change, "t1", true, false)).json()).toMatchObject({
    status: "unavailable",
  })
})

test("only a clear through Chat prepares fillForSend", async () => {
  const activity: boolean[] = []
  const drafts = new Drafts((_, typing) => activity.push(typing))
  const call = bridge(drafts)
  const answer = async (text: string) => {
    const job = (await (await call("mine")).json()) as { id: string }
    await call("mine/result", { id: job.id, status: "ok", text, cursor: text.length })
  }
  const read = drafts.read("t1")
  await answer("draft")
  expect(await read).toMatchObject({ text: "draft" })
  const change = { expected: "draft", text: "", cursor: 0 }
  const clear = drafts.write("t1", change)
  await answer("")
  expect(await clear).toMatchObject({ status: "ok" })
  expect(await drafts.fillForSend("t1", "chat")).toBeUndefined()
  const chat = call("t1", change)
  await answer("")
  await chat
  const fill = drafts.fillForSend("t1", "chat")
  await answer("chat")
  expect(await fill).toMatchObject({ status: "ok", text: "chat" })
  expect(activity).toEqual([false])
})
