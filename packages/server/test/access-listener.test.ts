import { describe, expect, test } from "bun:test"
import { AccessListener, accessListenerWant } from "../src/access-listener.ts"

const fake = () => {
  const opened: Array<number> = []
  const stopped: Array<number> = []
  const taken = new Set<number>()
  const listener = new AccessListener((_hostname, port) => {
    if (taken.has(port)) throw new Error(`Failed to start server. Is port ${port} in use?`)
    opened.push(port)
    return { stop: () => stopped.push(port) }
  })
  return { listener, opened, stopped, taken }
}
const at = (port: number) => ({ hostname: "127.0.0.1", port })

describe("the Access listener", () => {
  test("opens once Access is set up, moves with its port, and closes when the port goes", () => {
    const { listener, opened, stopped } = fake()
    expect(listener.reconcile({ at: at(8096), from: "settings", configured: false })).toMatchObject(
      {
        listening: false,
        problem: "Waiting for the Access team and an application audience.",
      },
    )
    expect(opened).toEqual([])
    expect(listener.reconcile({ at: at(8096), from: "settings", configured: true })).toEqual({
      address: "127.0.0.1:8096",
      listening: true,
      from: "settings",
      problem: null,
    })
    // The same again changes nothing.
    listener.reconcile({ at: at(8096), from: "settings", configured: true })
    expect(opened).toEqual([8096])
    listener.reconcile({ at: at(8097), from: "settings", configured: true })
    expect(stopped).toEqual([8096])
    expect(opened).toEqual([8096, 8097])
    expect(listener.reconcile({ at: undefined, from: null, configured: true })).toMatchObject({
      listening: false,
      problem: null,
    })
    expect(stopped).toEqual([8096, 8097])
  })

  test("closes when Access stops being set up", () => {
    const { listener, stopped } = fake()
    listener.reconcile({ at: at(8096), from: "settings", configured: true })
    listener.reconcile({ at: at(8096), from: "settings", configured: false })
    expect(stopped).toEqual([8096])
    expect(listener.status().listening).toBe(false)
  })

  test("says when its port is taken, and opens on a later try once it is free", () => {
    const { listener, taken } = fake()
    taken.add(8096)
    expect(listener.reconcile({ at: at(8096), from: "settings", configured: true })).toMatchObject({
      listening: false,
      problem: "Port 8096 is in use by another program.",
    })
    taken.delete(8096)
    expect(listener.reconcile({ at: at(8096), from: "settings", configured: true }).listening).toBe(
      true,
    )
  })
})

describe("where it listens", () => {
  test("the environment wins over the setting", () => {
    expect(
      accessListenerWant(
        { THRONE_LISTEN_ACCESS: "127.0.0.1:9000", THRONE_ACCESS_PORT: "8096" },
        true,
        true,
      ),
    ).toEqual({ at: at(9000), from: "environment", configured: true })
    expect(accessListenerWant({ THRONE_ACCESS_PORT: "8096" }, true, true)).toEqual({
      at: at(8096),
      from: "settings",
      configured: true,
    })
  })

  test("a dev server never opens one from the shared settings", () => {
    expect(accessListenerWant({ THRONE_ACCESS_PORT: "8096" }, true, false).at).toBeUndefined()
  })

  test("loopback only", () => {
    expect(() => accessListenerWant({ THRONE_LISTEN_ACCESS: "0.0.0.0:8096" }, true, true)).toThrow(
      "loopback only",
    )
  })
})
