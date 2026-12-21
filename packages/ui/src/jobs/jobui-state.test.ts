import { describe, expect, it } from "vitest"
import { applyOps, getAt, perform, setAt, type Effects } from "./jobui-state.ts"

const effects = (over: Partial<Effects> = {}): Effects => ({
  run: async () => ({ id: "run_1" }),
  send: async () => undefined,
  confirm: () => true,
  ...over,
})

describe("a job UI's state", () => {
  it("sets and removes by JSON pointer, sharing the rest", () => {
    const state = { form: { name: "Ada" }, list: ["a", "b"] }
    const next = setAt(state, "/form/name", "Grace") as typeof state
    expect(next.form.name).toBe("Grace")
    expect(next.list).toBe(state.list)
    expect(getAt(setAt(state, "/list/-", "c"), "/list")).toEqual(["a", "b", "c"])
    expect(getAt(setAt(state, "/list/0", undefined), "/list")).toEqual(["b"])
    expect(getAt(setAt({}, "/rows/0/n", 1), "/rows")).toEqual([{ n: 1 }])
    expect(setAt(state, "/__proto__/x", 1)).toBe(state)
  })

  it("never lets a spec write lasso's paths", () => {
    expect(
      applyOps({}, [
        { path: "/output/x", value: 1 },
        { path: "/form", value: 2 },
      ]),
    ).toEqual({
      form: 2,
    })
  })
})

describe("a job UI's actions", () => {
  it("does state actions in order, then onSuccess", async () => {
    const got = await perform(
      [
        {
          action: "pushState",
          params: { statePath: "/todos", value: "x", clearStatePath: "/draft" },
        },
        {
          action: "run",
          params: { input: { a: 1 } },
          onSuccess: { set: { "/done": true, "/count": { $state: "/todos/0" } } },
        },
      ],
      { draft: "x" },
      effects(),
    )
    expect(got.error).toBeNull()
    expect(got.started).toEqual({ id: "run_1" })
    expect(got.refresh).toBe(true)
    expect(applyOps({ draft: "x" }, got.ops)).toEqual({
      todos: ["x"],
      draft: "",
      done: true,
      count: "x",
    })
  })

  it("stops at a refused confirm, and at the first failure unless onError takes it", async () => {
    const asked = await perform(
      [{ action: "run", confirm: { title: "Sure?", message: "" } }],
      {},
      effects({ confirm: () => false, run: async () => expect.fail("ran") }),
    )
    expect(asked.error).toBeNull()
    const failed = await perform(
      [{ action: "run" }, { action: "setState", params: { statePath: "/x", value: 1 } }],
      {},
      effects({ run: async () => Promise.reject(new Error("no")) }),
    )
    expect(failed.error).toBe("no")
    expect(failed.ops).toEqual([])
    const handled = await perform(
      [{ action: "run", onError: { set: { "/failed": true } } }],
      {},
      effects({ run: async () => Promise.reject(new Error("no")) }),
    )
    expect(handled.error).toBeNull()
    expect(handled.ops).toEqual([{ path: "/failed", value: true }])
  })

  it("sends an event to the newest waiting run", async () => {
    const sent: Array<string> = []
    const got = await perform(
      [{ action: "send_event", params: { topic: "approve", value: true } }],
      {
        runs: [
          { id: "a", status: "running" },
          { id: "b", status: "waiting" },
        ],
      },
      effects({ send: async (run, topic) => void sent.push(`${run}:${topic}`) }),
    )
    expect(got.error).toBeNull()
    expect(sent).toEqual(["b:approve"])
  })
})
