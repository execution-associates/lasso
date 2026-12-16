import { expect, test, vi } from "bun:test"
import { Drafts } from "../src/drafts.ts"

const bridge = () => {
  const drafts = new Drafts()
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

test("a known editor between polls gets time to rejoin and answer a new read", async () => {
  const call = bridge()
  const text = "see /home/me/.lasso/uploads/dropped-files/shot.png here"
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
