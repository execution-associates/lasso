import { expect, test, vi } from "bun:test"
import { Drafts } from "../src/drafts.ts"

const bridge = (drafts = new Drafts()) => {
  return (path: string, body = {}, terminal = "t1", local = true, ready = true) => {
    const request = new Request(`http://localhost/api/draft/${path}`, {
      method: "POST",
      headers: { "x-throne-terminal": terminal },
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

test("a known editor between polls gets time to rejoin and answer a new read", async () => {
  const call = bridge()
  const text = "see /home/me/.throne/uploads/dropped-files/shot.png here"
  const response = { text, cursor: 4, status: "ok" }
  vi.useFakeTimers()
  try {
    for (const delay of [300, 1000]) {
      const read = call("t1")
      // Another read sees the pending request, so its discovery clock has started.
      expect(await (await call("t1")).json()).toMatchObject({ status: "conflict" })
      vi.advanceTimersByTime(delay)
      const job = await Promise.race([call("mine"), read])
      const { id } = (await job.json()) as { id?: string }
      expect(id).toBeString()
      // Once found, even the first editor has time to answer.
      vi.advanceTimersByTime(1000)
      expect((await call("mine/result", { id, ...response })).status).toBe(200)
      expect(await (await read).json()).toEqual(response)
    }
  } finally {
    vi.useRealTimers()
  }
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

test("delivery waits for a late editor poll without arming Chat", async () => {
  const drafts = new Drafts()
  const call = bridge(drafts)
  for (const text of ["", "fill", "saved"]) {
    const job = text
      ? drafts.write("t1", { expected: "", text, cursor: text.length }, { delivery: true })
      : drafts.read("t1", { delivery: true })
    await Bun.sleep(480)
    const poll = (await (await call("mine")).json()) as { id: string }
    await call("mine/result", { id: poll.id, text, cursor: text.length, status: "ok" })
    expect(await job).toMatchObject({ status: "ok", text })
  }
  expect(await drafts.fillForSend("t1", "chat")).toBeUndefined()
})

test("Chat takes a pending delivery slot without inheriting a conflict", async () => {
  const drafts = new Drafts()
  const call = bridge(drafts)
  const delivery = drafts.read("t1", { delivery: true })
  const chat = call("t1")
  expect(await delivery).toEqual({ status: "unavailable", text: "", cursor: 0 })
  expect(await (await chat).json()).toEqual({ status: "unavailable", text: "", cursor: 0 })
  const pending = drafts.write("t1", { expected: "", text: "fill", cursor: 4 }, { delivery: true })
  const previous = (await (await call("mine")).json()) as { id: string }
  const write = call("t1", { expected: "", text: "chat", cursor: 4 })
  expect(await pending).toEqual({ status: "unavailable", text: "", cursor: 0 })
  expect(
    (await call("mine/result", { id: previous.id, status: "ok", text: "fill", cursor: 4 })).status,
  ).toBe(409)
  const next = (await (await call("mine")).json()) as { id: string }
  expect(next).toMatchObject({ text: "chat" })
  await call("mine/result", { id: next.id, status: "ok", text: "chat", cursor: 4 })
  expect(await (await write).json()).toMatchObject({ status: "ok", text: "chat" })
})

test("only a remote terminal or an unseen local bridge after the reconnect grace can fall back", async () => {
  let now = 0
  const fresh = new Drafts(undefined, () => now)
  const old = new Drafts(undefined, () => now)
  const call = bridge(old)
  const local = { delivery: true }
  expect((await fresh.read("host/t1", local)).noBridge).toBe(true)
  const read = old.read("t1", local)
  const job = (await (await call("mine")).json()) as { id: string }
  await call("mine/result", { id: job.id, status: "unavailable", text: "", cursor: 0 })
  expect((await read).noBridge).toBeUndefined()
  now = 60000
  const recentlyStarted = new Drafts(undefined, () => now)
  const [unseen, known, grace] = await Promise.all([
    old.read("t2", local),
    old.read("t1", local),
    recentlyStarted.read("t1", local),
  ])
  expect(unseen.noBridge).toBe(true)
  expect(known.noBridge).toBeUndefined()
  expect(grace.noBridge).toBeUndefined()
}, 10000)
