import { describe, expect, test } from "vitest"
import {
  addStep,
  draftsOf,
  inputOf,
  joinAbove,
  leaveGroup,
  moveStep,
  removeStep,
  specOf,
  triggerLine,
  type JobSpec,
} from "./spec.ts"

const spec: JobSpec = {
  one_at_a_time: true,
  timeout_seconds: 1800,
  steps: [
    { kind: "shell", name: "dump", command: "pg_dump", secrets: ["DB_URL"], retries: 2 },
    {
      kind: "parallel",
      name: "checks",
      steps: [
        { kind: "shell", name: "lint", command: "echo lint" },
        { kind: "shell", name: "unit", command: "echo unit" },
      ],
    },
    {
      kind: "http",
      name: "ping",
      url: "https://example.com",
      headers: { "X-One": "1" },
      secret_header: { header: "Authorization", secret: "TOKEN", template: "Bearer {secret}" },
    },
    { kind: "bot", name: "tell", bot: "stub", message: "done" },
  ],
}

const settings = { oneAtATime: true, timeout: "1800" }

describe("drafts", () => {
  test("a spec goes to drafts and back unchanged", () => {
    const drafts = draftsOf(spec)
    expect(drafts.map((one) => `${one.name}:${one.group}`)).toEqual([
      "dump:",
      "lint:checks",
      "unit:checks",
      "ping:",
      "tell:",
    ])
    expect(specOf(drafts, settings)).toEqual({ spec })
  })

  test("a new step takes a name no step has", () => {
    const drafts = addStep(addStep([], "shell", "a"), "shell", "b")
    expect(drafts.map((one) => one.name)).toEqual(["shell", "shell-2"])
  })

  test("joining the step above makes a group, and leaving it undoes it", () => {
    const drafts = addStep(addStep(addStep([], "shell", "a"), "shell", "b"), "bot", "c")
    const joined = joinAbove(drafts, "b")
    expect(joined.map((one) => one.group)).toEqual(["parallel", "parallel", ""])
    const third = joinAbove(joined, "c")
    expect(third.map((one) => one.group)).toEqual(["parallel", "parallel", "parallel"])
    const left = leaveGroup(third, "a")
    expect(left.map((one) => `${one.key}:${one.group}`)).toEqual(["b:parallel", "c:parallel", "a:"])
    // A group of one is no group.
    expect(leaveGroup(joined, "a").map((one) => one.group)).toEqual(["", "", ""])
    expect(removeStep(joined, "a").map((one) => one.group)).toEqual(["", ""])
  })

  test("a step moved away from its group leaves it", () => {
    const drafts = joinAbove(
      addStep(addStep(addStep([], "shell", "a"), "shell", "b"), "bot", "c"),
      "b",
    )
    const moved = moveStep(drafts, "b", 1)
    expect(moved.map((one) => `${one.key}:${one.group}`)).toEqual(["a:", "c:", "b:"])
    expect(moveStep(drafts, "a", -1)).toBe(drafts)
  })

  test("what is missing or not a number is said, by step", () => {
    const drafts = addStep([], "shell", "a")
    expect(specOf(drafts, settings)).toEqual({ error: "shell: Command is needed" })
    const typed = drafts.map((one) => ({ ...one, fields: { command: "ls", retries: "two" } }))
    expect(specOf(typed, settings)).toEqual({ error: "shell: Retries is a number" })
    expect(specOf([], settings)).toEqual({ error: "A job needs a step." })
    expect(
      specOf(
        drafts.map((one) => ({ ...one, fields: { command: "ls" } })),
        { oneAtATime: false, timeout: "" },
      ),
    ).toEqual({
      spec: { steps: [{ kind: "shell", name: "shell", command: "ls" }] },
    })
  })
})

describe("words", () => {
  test("a trigger says what fires it", () => {
    expect(triggerLine({ kind: "webhook", config: {} })).toBe("Webhook")
    expect(triggerLine({ kind: "schedule", config: { every_seconds: 300 } })).toBe("Every 5m 00s")
    expect(
      triggerLine({ kind: "event", config: { event: "agent_idle", match: { repo: "isb" } } }),
    ).toBe("When an agent finishes (repo isb)")
  })

  test("a run's input is JSON or nothing", () => {
    expect(inputOf("")).toEqual({})
    expect(inputOf('{"a":1}')).toEqual({ input: { a: 1 } })
    expect(inputOf("{a")).toEqual({ error: "The input is not JSON." })
  })
})
