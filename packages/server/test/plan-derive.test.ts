import { test, expect } from "bun:test"
import { capture, dateOf, locate, nextRepeat, dayMs, localDay, plus } from "../src/plan-capture.ts"
import { derive, needsMe, type PlanData } from "../src/plan-derive.ts"
import type { Task } from "../../protocol/src/plan.ts"
const now = Date.now(),
  today = localDay(now)
function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    areaId: "a",
    projectId: "p",
    milestoneId: null,
    notes: "",
    starred: false,
    me: false,
    owner: null,
    agent: null,
    after: [],
    outside: null,
    repeat: null,
    due: null,
    status: "todo",
    createdBy: "owner",
    createdAt: now - 50 * dayMs,
    touchedAt: now - 31 * dayMs,
    keptAt: null,
    closedAt: null,
    ...fields,
  }
}
function data(...tasks: Task[]): PlanData {
  return {
    tasks,
    revision: 0,
    asks: [],
    milestones: [],
    areas: [
      {
        id: "a",
        name: "Agency",
        private: false,
        seenBy: [],
        aliases: ["EXA"],
        lead: "aBot",
        repos: [],
        archived: false,
        createdAt: 0,
        position: 1,
      },
    ],
    projects: [
      {
        id: "p",
        areaId: "a",
        name: "Q4 close",
        client: "Acme",
        target: null,
        lead: "pBot",
        repos: [],
        state: "active",
        createdAt: 0,
        closedAt: null,
        note: "",
      },
    ],
  }
}
test("capture and match the deepest sure place", () => {
  const d = data()
  expect(capture("Reconcile hours #exa q4 fri ! @me @bot after invoice", "2026-12-16")).toEqual({
    title: "Reconcile hours",
    where: "exa q4",
    due: "2026-12-18",
    starred: true,
    owner: "bot",
    me: true,
    after: "invoice",
  })
  expect(locate(d, "exa q4").projectId).toBe("p")
  expect(locate(d, "EXA", "Prepare Q4 close").projectId).toBe("p")
  d.projects.push({ ...d.projects[0]!, id: "p2", name: "Q1 close" })
  expect(() => locate(d, "Acme")).toThrow(/Q4 close.*Q1 close/)
  // A title that names two projects' client is placed in the area alone, never refused.
  expect(locate(d, "EXA", "Send Acme the invoice")).toEqual({ areaId: "a", projectId: null })
  expect(locate(d, undefined, "Send Acme the invoice")).toEqual({ areaId: null, projectId: null })
  expect(dateOf("dec 4", "2026-12-17")).toBe("2027-12-04")
})
test("repeats advance weekdays, intervals and month ends", () => {
  expect(nextRepeat("every Friday", "2026-12-18")).toBe("2026-12-25")
  expect(nextRepeat("every 2 weeks", "2026-12-18")).toBe("2027-01-01")
  expect(nextRepeat("every 3 months", "2026-11-30")).toBe("2027-02-28")
  expect(nextRepeat("monthly on the 31st", "2028-02-01")).toBe("2028-02-29")
  expect(nextRepeat("monthly on the 1st", "2028-02-01")).toBe("2028-03-01")
})
test("routing, independent blocks and stale exceptions", () => {
  const d = data(
    task("parent"),
    task("child", {
      after: ["parent"],
      owner: "named",
      outside: { who: "client", since: now, nudgeOn: null },
    }),
    task("loose", { projectId: null }),
    task("later", { due: plus(today, 1) }),
    task("keep", { keptAt: now }),
    task("free", { projectId: null, areaId: null }),
  )
  d.asks.push({
    kind: "you",
    taskId: "child",
    askId: "ask",
    by: "bot",
    question: "Ready?",
    since: now,
  })
  const result = derive(d, now),
    lookup = (id: string) => result.views.find((t) => t.id === id)!
  expect(lookup("parent")).toMatchObject({ carriedBy: "pBot", stale: false, blocking: ["child"] })
  expect(lookup("child").blocks.map((b) => b.kind)).toEqual(["you", "outside", "task"])
  expect(lookup("child").carriedBy).toBe("named")
  expect(lookup("loose")).toMatchObject({ stale: true, carriedBy: "aBot" })
  expect(lookup("later").stale || lookup("keep").stale).toBe(false)
  expect(result.snapshot.totals).toMatchObject({
    toRoute: 1,
    blocked: 1,
    blockedOnYou: 1,
    blockedOutside: 1,
    blockedByTask: 1,
  })
  expect(needsMe(result).asks[0]?.task.id).toBe("child")
})
test("health prioritizes passed targets, then severe lateness, risk, quiet and on track", () => {
  const health = (d: PlanData) => derive(d, now).snapshot.projects[0]!.health
  const d = data(...[1, 7, 4, 15, 9, 2].map((n) => task(String(n), { due: plus(today, -n) })))
  expect(health(d)).toMatchObject({
    mark: "off_track",
    reason: expect.stringContaining("15d overdue"),
  })
  expect(needsMe(derive(d, now)).slipping.map((s) => s.id)).toEqual(["15", "9", "7", "4", "2"])
  d.projects[0] = { ...d.projects[0]!, target: plus(today, -1) }
  expect(health(d).reason).toContain("Target")
  expect(health(data(task("late", { due: plus(today, -7) }))).mark).toBe("at_risk")
  expect(health(data(task("quiet"))).mark).toBe("quiet")
  expect(health(data(task("fresh", { touchedAt: now }))).mark).toBe("on_track")
})
test("rolling pace, scope creep, projection thresholds and chains", () => {
  const at = new Date("2026-12-16T12:00:00").getTime()
  const d = data(
    ...Array.from({ length: 38 }, (_, i) =>
      task(String(i), {
        createdAt: at - (i < 30 ? 40 : 4) * dayMs,
        touchedAt: at,
        status: i < 24 ? "done" : "todo",
        closedAt: i < 10 ? at - 33 * dayMs : i < 24 ? at - 10 * dayMs : null,
        after: i > 24 ? [String(i - 1)] : [],
      }),
    ),
  )
  d.projects[0] = { ...d.projects[0]!, createdAt: at - 40 * dayMs, target: "2027-01-08" }
  const result = derive(d, at),
    p = result.snapshot.projects[0]!
  expect(p.pace).toMatchObject({
    scope: 38,
    done: 24,
    perWeek: 3.5,
    growthPerWeek: 2,
    onPaceFor: "2027-01-13",
    ifGrows: "2027-02-19",
    heldUpBy: { taskId: "24" },
  })
  expect(p.health).toEqual({ mark: "at_risk", reason: "on pace for Jan 13, 5d after its target" })
  expect(needsMe(result).slipping[0]?.id).toBe("p")
  expect(p.pace.closedWeeks).toEqual([0, 0, 0, 10, 0, 0, 14, 0])
  expect(p.pace.burnup.at(-1)).toMatchObject({ scope: 38, done: 24 })
  d.projects[0] = { ...d.projects[0]!, createdAt: at - 20 * dayMs }
  expect(derive(d, at).snapshot.projects[0]!.pace.projected).toBe(false)
  d.projects[0] = { ...d.projects[0]!, createdAt: at - 40 * dayMs }
  d.tasks.splice(10, 9)
  expect(derive(d, at).snapshot.projects[0]!.pace.onPaceFor).toBeNull()
})

test("a dated task inherits a late upstream dependency across projects", () => {
  const d = data(
    task("source", { projectId: null, due: plus(today, -2), touchedAt: now }),
    task("middle", { after: ["source"], touchedAt: now }),
    task("deliver", { after: ["middle"], due: plus(today, 4), touchedAt: now }),
  )
  const result = derive(d, now, { areaId: "a", projectId: "p" })
  expect(result.snapshot.projects[0]?.health).toMatchObject({
    mark: "at_risk",
    reason: expect.stringContaining("source"),
  })
  expect(result.snapshot.projects[0]?.pace.heldUpBy?.taskId).toBe("source")
  expect(result.slips[0]?.id).toBe("deliver")
})

test("pace at both thresholds projects, faster growth never converges", () => {
  const d = data(
    ...Array.from({ length: 6 }, (_, i) =>
      task(String(i), { createdAt: now - 20 * dayMs, status: "done", closedAt: now - dayMs }),
    ),
    task("one", { createdAt: now - 20 * dayMs }),
    task("two", { createdAt: now - 20 * dayMs, after: ["one"] }),
    task("three", { createdAt: now - 20 * dayMs }),
  )
  d.projects[0] = { ...d.projects[0]!, createdAt: now - 21 * dayMs }
  expect(derive(d, now).snapshot.projects[0]?.pace).toMatchObject({
    projected: true,
    perWeek: 1.5,
    growthPerWeek: 2.25,
    ifGrows: "never",
    heldUpBy: null,
  })
})
test("day words inside a title survive while marked and trailing dates are captured", () => {
  const day = "2026-12-16"
  expect(capture("Plan the sat launch", day)).toMatchObject({
    title: "Plan the sat launch",
    due: null,
  })
  expect(capture("Plan the sat launch fri", day)).toMatchObject({
    title: "Plan the sat launch",
    due: "2026-12-18",
  })
  expect(capture("Plan the launch @eva fri after deposit", day)).toMatchObject({
    title: "Plan the launch",
    due: "2026-12-18",
    owner: "eva",
  })
  expect(capture("Plan the launch ! fri after deposit", day)).toMatchObject({
    title: "Plan the launch",
    due: "2026-12-18",
    starred: true,
  })
})

test("Only you orders by due day and keeps your late tasks out of Now’s five slips", () => {
  const result = needsMe(
    derive(
      data(
        task("late", { owner: "you", due: plus(today, -1) }),
        task("starred", { me: true, due: today, starred: true }),
        task("bot", { due: plus(today, -2) }),
      ),
      now,
    ),
  )
  expect(result.onlyYou.map((t) => t.id)).toEqual(["late", "starred"])
  expect(result.slipping.map((s) => s.id)).toEqual(["bot"])
})
