import { describe, expect, it } from "vitest"
import { ago, parkedNotice, projectOfParked } from "./parked.ts"

const minute = 60_000

describe("parked agents", () => {
  it("says how long ago in the largest unit that fits", () => {
    expect(ago(1000 * minute, 1000 * minute - 20_000)).toBe("just now")
    expect(ago(1000 * minute, 995 * minute)).toBe("5 min ago")
    expect(ago(1000 * minute, 820 * minute)).toBe("3 h ago")
    expect(ago(10_000 * minute, 10_000 * minute - 49 * 60 * minute)).toBe("2 d ago")
    // A clock a little behind the server's never reads as the future.
    expect(ago(1000, 5000)).toBe("just now")
  })

  it("names the project by its label, else by its folder", () => {
    const parked = {
      id: 1,
      title: "tidy",
      cwd: "/work/app/",
      machine: null,
      labels: {},
      summary: null,
      parkedMs: 0,
    }
    expect(projectOfParked(parked)).toBe("app")
    expect(projectOfParked({ ...parked, labels: { "lasso.project": "demo" } })).toBe("demo")
    expect(projectOfParked({ ...parked, cwd: "/home/you" })).toBe("~")
    expect(projectOfParked({ ...parked, machine: "box" })).toBe("app · box")
  })

  it("says how many were parked, and why any were not", () => {
    expect(parkedNotice(1, 0, null)).toBe("Marked 1 agent done.")
    expect(parkedNotice(3, 0, null)).toBe("Marked 3 agents done.")
    expect(parkedNotice(2, 1, "it is working")).toBe(
      "Marked 2 agents done. 1 could not be marked done: it is working",
    )
    expect(parkedNotice(0, 2, null)).toBe("Marked nothing done. 2 could not be marked done.")
  })
})
