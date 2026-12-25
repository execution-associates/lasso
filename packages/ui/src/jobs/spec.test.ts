import { describe, expect, it, test } from "vitest"
import type { JobView, RunSummary, StepRow } from "./client.ts"
import {
  byDay,
  uiFrom,
  uiLanguage,
  uiText,
  cardMatches,
  cardState,
  cardTab,
  changedFiles,
  dependenciesOf,
  fileLanguage,
  filePaths,
  freshName,
  keyOfShape,
  runStats,
  shapeColumns,
  sortCards,
  starters,
  topicOf,
} from "./spec.ts"

const now = Date.UTC(2026, 11, 19, 12, 0, 0)

const run = (patch: Partial<RunSummary> = {}): RunSummary => ({
  id: "r1",
  job_id: "j1",
  job: "backup",
  n: 1,
  revision: 1,
  trigger_kind: "manual",
  status: "succeeded",
  step: null,
  started_at: now - 60_000,
  ended_at: now - 30_000,
  error: null,
  forked_from: null,
  parent_id: null,
  ...patch,
})

const job = (patch: Partial<JobView> = {}): JobView => ({
  id: "j1",
  name: "backup",
  description: "",
  enabled: true,
  revision: 1,
  spec: { code: "" },
  owner_kind: "person",
  owner: "you",
  created_at: 0,
  updated_at: 0,
  triggers: [],
  recent: [],
  next_fire: null,
  ...patch,
})

const step = (
  key: string,
  from: number,
  to: number | null,
  patch: Partial<StepRow> = {},
): StepRow => ({
  step: key,
  attempt: 1,
  kind: "step",
  wake_at: null,
  status: to === null ? "running" : "succeeded",
  started_at: from,
  ended_at: to,
  output: null,
  exit_code: null,
  error: null,
  ...patch,
})

describe("a job's shape", () => {
  test("is one column a step without a run, and side by side where its run overlapped", () => {
    const shape = [
      { kind: "step", name: "dump" },
      { kind: "step", name: "compress" },
      { kind: "step", name: "checksum" },
      { kind: "bot", name: "stub" },
    ]
    expect(shapeColumns(shape, []).map((column) => column.map((one) => one.name))).toEqual([
      ["dump"],
      ["compress"],
      ["checksum"],
      ["stub"],
    ])
    const steps = [
      step("dump", 0, 100),
      step("compress", 110, 300),
      step("checksum", 120, 200),
      step("bot stub", 310, 320),
    ]
    const columns = shapeColumns(shape, steps)
    expect(columns.map((column) => column.map((one) => one.name))).toEqual([
      ["dump"],
      ["compress", "checksum"],
      ["stub"],
    ])
    expect(columns[1]![0]).toMatchObject({ status: "succeeded", took: 190 })
  })

  test("keys a call the way the SDK does, and counts a step's tries", () => {
    expect(keyOfShape({ kind: "waitFor", name: "go" })).toBe("waitFor go")
    expect(keyOfShape({ kind: "map", name: "resize" })).toBe("run resize")
    expect(keyOfShape({ kind: "sleep", name: "2h" })).toBe("sleep 2h")
    const [[node]] = shapeColumns(
      [{ kind: "step", name: "upload" }],
      [
        step("upload", 0, 10, { status: "failed" }),
        step("upload", 20, 30, { status: "failed", attempt: 2 }),
        step("upload", 40, 50, { attempt: 3 }),
      ],
    ) as never as [[{ tries: number; status: string }]]
    expect(node).toMatchObject({ tries: 3, status: "succeeded" })
  })

  test("draws what a run did that the script does not name, in the order it ran", () => {
    // bot(input.bot, …): no literal name for the shape, but the run had the step.
    const columns = shapeColumns(
      [{ kind: "step", name: "report" }],
      [step("bot stub", 0, 10, { status: "failed" }), step("report", 20, 30)],
    )
    expect(columns.map((column) => column.map((one) => `${one.kind}:${one.name}`))).toEqual([
      ["bot:stub"],
      ["step:report"],
    ])
    expect(shapeColumns([], [step("fetch", 0, 5)]).map((c) => c.map((one) => one.name))).toEqual([
      ["fetch"],
    ])
  })
})

describe("a card", () => {
  const at = () => "tomorrow 03:00"
  test("edges red on a failure, amber while waiting, and sorts those first", () => {
    const failed = job({
      name: "failed",
      recent: [run({ status: "failed", step: "upload", error: "AccessDenied\nmore" })],
    })
    const waiting = job({ name: "waiting", recent: [run({ status: "waiting", step: "approve" })] })
    const next = job({ name: "next", next_fire: now + 1000, recent: [run()] })
    const later = job({ name: "later", next_fire: now + 9e6, recent: [run()] })
    expect(cardState(failed, now, at)).toMatchObject({ edge: "bad", line: "upload: AccessDenied" })
    expect(cardState(waiting, now, at)).toMatchObject({ edge: "warn", line: "waiting at approve" })
    expect(cardState(next, now, at)).toMatchObject({ edge: null, line: "next tomorrow 03:00" })
    expect(sortCards([later, next, failed, waiting], now, at).map((one) => one.name)).toEqual([
      "waiting",
      "failed",
      "next",
      "later",
    ])
  })

  test("filters by search, state and trigger", () => {
    const hook = job({
      name: "pr-review",
      description: "Reviews PRs",
      triggers: [
        {
          id: "t",
          job_id: "j1",
          kind: "webhook",
          config: {},
          enabled: true,
          next_fire: null,
          last_fired: null,
        },
      ],
    })
    const plain = job({ name: "plain", enabled: false })
    const all = { state: "any", trigger: "any", text: "" } as const
    expect(cardMatches(hook, { ...all, text: "review" }, now)).toBe(true)
    expect(cardMatches(plain, { ...all, text: "review" }, now)).toBe(false)
    expect(cardMatches(hook, { ...all, trigger: "webhook" }, now)).toBe(true)
    expect(cardMatches(plain, { ...all, trigger: "hand" }, now)).toBe(true)
    expect(cardMatches(hook, { ...all, trigger: "hand" }, now)).toBe(false)
    expect(cardMatches(plain, { ...all, state: "off" }, now)).toBe(true)
  })
})

describe("the Runs tab", () => {
  test("counts the last day, its share ok, its middle duration and failures per hour", () => {
    const runs = [
      run({ id: "a", started_at: now - 1000, ended_at: now - 500 }),
      run({
        id: "b",
        status: "failed",
        started_at: now - 2 * 3600_000,
        ended_at: now - 2 * 3600_000 + 4000,
      }),
      run({ id: "c", status: "waiting", started_at: now - 3000, ended_at: null }),
      run({
        id: "d",
        status: "failed",
        started_at: now - 30 * 3600_000,
        ended_at: now - 30 * 3600_000 + 10,
      }),
    ]
    const stats = runStats(runs, now)
    expect(stats.total).toBe(3)
    expect(stats.ok).toBe(0.5)
    expect(stats.failed).toBe(1)
    expect(stats.failedBefore).toBe(1)
    expect(stats.p50).toBe(500)
    expect(stats.waiting).toBe(1)
    expect(stats.hours[23]).toMatchObject({ runs: 2, failed: 0 })
    expect(stats.hours[21]).toMatchObject({ runs: 1, ok: 0, failed: 1 })
  })

  test("groups runs by the day they started", () => {
    const today = new Date(now)
    today.setHours(12, 0, 0, 0)
    const noon = today.getTime()
    const groups = byDay(
      [run({ id: "a", started_at: noon }), run({ id: "b", started_at: noon - 86400_000 })],
      noon + 1000,
    )
    expect(groups.map((one) => [one.day, one.runs.length])).toEqual([
      ["Today", 1],
      ["Yesterday", 1],
    ])
  })

  test("reads a waitFor's topic from its key", () => {
    expect(topicOf("waitFor approve")).toBe("approve")
    expect(topicOf("waitFor approve#2")).toBe("approve")
    expect(topicOf("upload")).toBeNull()
  })
})

describe("a job's packages and starters", () => {
  test("lists those named and those only imported, as they installed", () => {
    const deps = dependenciesOf(
      job({
        spec: { code: "", dependencies: { zod: "^3.23" } },
        imports: ["zod", "@aws-sdk/client-s3"],
        build: { ok: true, at: 0, resolved: { zod: "3.23.8", "@aws-sdk/client-s3": "3.712.0" } },
      }),
    )
    expect(deps).toEqual([
      { name: "@aws-sdk/client-s3", wanted: null, resolved: "3.712.0" },
      { name: "zod", wanted: "^3.23", resolved: "3.23.8" },
    ])
  })

  test("every starter is a script on throne/jobs with a default export", () => {
    for (const one of Object.values(starters)) {
      expect(one.spec.code).toContain('from "throne/jobs"')
      expect(one.spec.code).toContain("export default job(")
    }
    expect(freshName("new-job", ["new-job", "new-job-2"])).toBe("new-job-3")
  })
})

describe("a job's UI in the Code tab", () => {
  const spec = {
    elements: { b: { props: {}, type: "Text" }, a: { type: "Stack", children: ["b"] } },
    root: "a",
  }
  it("prints a spec from its root down and reads it back", () => {
    const text = uiText({ spec })
    expect(Object.keys(JSON.parse(text).elements)).toEqual(["a", "b"])
    expect(text.indexOf('"type"')).toBeLessThan(text.indexOf('"props"'))
    expect(uiFrom(text)).toEqual({ ui: { spec: JSON.parse(text) } })
  })
  it("takes HTML as a document, empty as none, and says what is wrong", () => {
    expect(uiLanguage("  <!doctype html>")).toBe("html")
    expect(uiFrom("<p>hi</p>")).toEqual({ ui: { html: "<p>hi</p>" } })
    expect(uiFrom("  ")).toEqual({ ui: null })
    expect(uiFrom("{")).toHaveProperty("error")
    expect(uiFrom('{"root":"x","elements":{}}')).toEqual({ error: "UI: spec.root x is no element" })
  })
})

test("the Code tab lists main.ts, the files beside it, then each folder's", () => {
  const files = { "src/push.ts": "", "loop.ts": "", "lib/b.ts": "", "lib/a.ts": "" }
  expect(filePaths(files)).toEqual(["main.ts", "loop.ts", "lib/a.ts", "lib/b.ts", "src/push.ts"])
  expect(["a.ts", "a.mjs", "a.json", "a.md"].map(fileLanguage)).toEqual([
    "ts",
    "ts",
    "json",
    "text",
  ])
  expect(changedFiles({ "a.ts": "1", "b.ts": "2" }, { "a.ts": "1", "b.ts": "1" })).toEqual({
    "b.ts": "2",
  })
})

test("a card opens the job's own UI when it has one", () => {
  expect(cardTab(job())).toBe("overview")
  expect(cardTab(job({ spec: { code: "", ui: { html: "<p>" } } }))).toBe("ui")
})
