import { describe, expect, it } from "vitest"
import { blocked, done, lassos, terminal, working } from "./fleet.fixtures.ts"
import {
  asking,
  finished,
  look,
  nextNeedingYou,
  peeks,
  questionOf,
  queue,
  quiet,
  startedByLasso,
} from "./fleet.ts"
import { projectChoices, projectLabel } from "./projects.ts"

const addresses = (terminals: ReadonlyArray<{ readonly address: string }>) =>
  terminals.map((one) => one.address)

describe("the Now queue", () => {
  it("puts questions before finished work, each oldest first", () => {
    const fleet = [
      done("d2", 40),
      blocked("b2", 30),
      working("w1"),
      done("d1", 10),
      blocked("b1", 20),
    ]
    expect(addresses(queue(fleet, {}))).toEqual(["b1", "b2", "d1", "d2"])
  })

  it("counts a blocked terminal, and a finished or failed one until it is seen", () => {
    const failed = terminal("e1", { status: { state: "error", kind: null, msg: null }, turn: 3 })
    const fleet = [blocked("b1", 1), done("d1", 2), failed, working("w1"), terminal("q1")]
    expect(addresses(asking(fleet))).toEqual(["b1"])
    expect(addresses(finished(fleet, {}))).toEqual(["e1", "d1"])
    expect(addresses(finished(fleet, { d1: 1, e1: 3 }))).toEqual([])
    expect(addresses(quiet(fleet, {}))).toEqual(["q1"])
    expect(addresses(quiet(fleet, { d1: 1 }))).toEqual(["d1", "q1"])
  })

  it("asks again when a seen terminal finishes another turn", () => {
    const seen = look([done("d1", 2)], {}, "d1")
    expect(seen).toEqual({ d1: 1 })
    expect(addresses(finished([done("d1", 9, { turn: 2 })], seen))).toEqual(["d1"])
  })

  it("leaves out terminals that are not live", () => {
    const gone = { ...blocked("b1", 1), live: false }
    expect(queue([gone, { ...done("d1", 2), live: false }], {})).toEqual([])
  })

  it("leaves `seen` alone for a terminal the fleet does not have", () => {
    expect(look([], { a: 1 }, "b")).toEqual({ a: 1 })
  })
})

describe("the next terminal that needs you", () => {
  const fleet = [done("d1", 1), blocked("b1", 5), working("w1")]

  it("is a blocked one first, then a finished one", () => {
    expect(nextNeedingYou(fleet, {}, null)?.address).toBe("b1")
    expect(nextNeedingYou(fleet, {}, "b1")?.address).toBe("d1")
  })

  it("is none when only the one on stage needs you", () => {
    expect(nextNeedingYou(fleet, { d1: 1 }, "b1")).toBeUndefined()
  })
})

describe("peeks", () => {
  it("are the other terminals that need you or work, most urgent first, four at most", () => {
    const fleet = [
      working("w1"),
      working("w2"),
      working("w3"),
      done("d1", 3),
      blocked("b1", 2),
      terminal("q1"),
      working("stage"),
    ]
    expect(addresses(peeks(fleet, {}, "stage"))).toEqual(["b1", "d1", "w1", "w2"])
  })
})

describe("a question", () => {
  it("is read from a blocked terminal's status", () => {
    expect(questionOf(blocked("b1", 1, "answer: Tea or coffee? (Tea · Coffee)"))).toEqual({
      text: "Tea or coffee?",
      options: ["Tea", "Coffee"],
    })
    expect(questionOf(blocked("b1", 1))).toBeUndefined()
  })
})

describe("closing", () => {
  it("is for terminals lasso started", () => {
    expect(startedByLasso(terminal("a", { labels: lassos }))).toBe(true)
    expect(startedByLasso(terminal("a", { labels: { where: "stephan / foo" } }))).toBe(false)
  })
})

describe("the project picker", () => {
  const projects = [
    { name: "exa/lasso", path: "/p/exa/lasso" },
    { name: "lasso-browser", path: "/p/lasso-browser" },
    { name: "parley", path: "/p/exa/parley" },
  ]

  it("filters by name or path, names that start with the text first", () => {
    expect(projectChoices(projects, "LASSO").map((one) => one.name)).toEqual([
      "lasso-browser",
      "exa/lasso",
    ])
    expect(projectChoices(projects, "").length).toBe(3)
  })

  it("offers a typed absolute path that is not a project already", () => {
    expect(projectChoices(projects, "/tmp/scratch/")[0]).toEqual({
      name: "/tmp/scratch",
      path: "/tmp/scratch",
    })
    expect(projectChoices(projects, "/p/exa/parley").map((one) => one.name)).toEqual(["parley"])
  })

  it("names a chosen folder by its project", () => {
    expect(projectLabel(projects, "/p/exa/parley")).toBe("parley")
    expect(projectLabel(projects, "/elsewhere")).toBe("/elsewhere")
  })
})
