import { afterEach, expect, test } from "bun:test"
import { Schema } from "effect"
import { Store } from "@throne/chat-server"
import { PlanSnapshot, NeedsMe, Brief, Review } from "../../protocol/src/plan.ts"
import { memoryStore } from "../src/store.ts"
import { PlanStore } from "../src/plan.ts"
import { midnight } from "../src/plan-review.ts"
import { sendBriefs } from "../src/plan-schedule.ts"
import { setSettings } from "../src/server-settings.ts"
import { Chat } from "../src/chat.ts"
import { AgentAsks } from "../src/agent-asks.ts"
import { planActions } from "../src/api-plan.ts"
import { actionTools, runAction, serveAction } from "../src/actions.ts"
import { botTools } from "../src/bot-tools.ts"
import { gatewayContext } from "../src/gateway/http.ts"
const stores: PlanStore[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) await store.db.close()
})
async function fixture() {
  const store = new PlanStore(await memoryStore())
  stores.push(store)
  const area = await store.area({ name: "Agency", aliases: ["EXA"], lead: "lead" }, "owner")
  const project = await store.project(
    { name: "Portal", areaId: area.id, client: "Acme", lead: "clem", repos: ["web"] },
    "bot:lead",
  )
  return { store, area, project }
}
test("private tasks can explicitly belong to you", async () => {
  const { store } = await fixture()
  const personal = (await store.read()).snapshot.areas.find((a) => a.name === "Personal")!
  expect(await store.task({ text: "Call mom #personal @you" }, "owner")).toMatchObject({
    areaId: personal.id,
    owner: "you",
    yours: true,
  })
})
test("Plan follows Pacific calendar days and DST independently of the server", async () => {
  const { store } = await fixture()
  const plan = new PlanStore(store.db, () => Date.parse("2026-12-15T03:00Z"))
  const before = process.env.THRONE_PLAN_TIME_ZONE
  const zone = "America/Los_Angeles"
  try {
    await expect(
      setSettings(store.db, process.env, { THRONE_PLAN_TIME_ZONE: "Invalid/Zone" }),
    ).rejects.toThrow("IANA")
    await setSettings(store.db, process.env, { THRONE_PLAN_TIME_ZONE: zone })
    expect((await plan.read()).snapshot).toMatchObject({ today: "2026-12-14", timeZone: zone })
    expect(await plan.task({ text: "Ship today" }, "owner")).toMatchObject({
      due: "2026-12-14",
      overdue: false,
    })
    const added = await plan.rhythm({ name: "Walk", every: "daily" }, "owner")
    const { rhythm } = await plan.logHit({ rhythm: added.id }, "owner")
    expect(rhythm.days).toContainEqual(expect.objectContaining({ day: "2026-12-14", state: "hit" }))
    expect(midnight("2026-03-08")).toBe(Date.parse("2026-03-08T08:00Z"))
    expect(midnight("2026-03-09")).toBe(Date.parse("2026-03-09T07:00Z"))
    expect(midnight("2026-11-02") - midnight("2026-11-01")).toBe(25 * 3600000)
  } finally {
    if (before === undefined) delete process.env.THRONE_PLAN_TIME_ZONE
    else process.env.THRONE_PLAN_TIME_ZONE = before
  }
})
test("API, MCP, context, leadership and snapshots", async () => {
  const { store, area, project } = await fixture()
  const actions = planActions(store, () => "/src/web")
  const snapshot = Schema.decodeUnknownSync(PlanSnapshot)((await store.read()).snapshot)
  expect(snapshot.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  expect(actionTools(actions)).toHaveLength(25)
  expect(botTools(actions, "lead")).toHaveLength(23)
  const call = (name: string, args: Record<string, unknown>, principal: string) =>
    gatewayContext.run({ principal, user: "local-owner" }, () =>
      runAction(
        actions.find((a) => a.name === name)!,
        args,
      ),
    )
  await expect(call("update_area", { id: area.id, name: "Other" }, "bot:other")).rejects.toThrow(
    "lead",
  )
  await expect(call("my_brief", { bot: "lead" }, "bot:other")).rejects.toThrow("own brief")
  expect(await call("add_task", { text: "Ship today @me !" }, "agent:t7")).toMatchObject({
    projectId: project.id,
    createdBy: "agent:t7",
    me: true,
    starred: true,
    carriedBy: "clem",
  })
  expect(await call("add_task", { text: "File invoice" }, "bot:lead")).toMatchObject({
    areaId: area.id,
    carriedBy: "lead",
  })
  const url = new URL("http://localhost/api/plan/tasks?me=true")
  const res = await serveAction(new Request(url), url, ["plan", "tasks"], actions)
  expect(await res!.json()).toHaveLength(1)
  expect(
    Schema.decodeUnknownSync(PlanSnapshot)(await call("plan", {}, "bot:lead")).tasks,
  ).toHaveLength(2)
  expect(
    Schema.decodeUnknownSync(NeedsMe)(await call("needs_me", {}, "bot:lead")).onlyYou,
  ).toHaveLength(1)
})
test("dependencies clear once across briefs and repeat completion is idempotent", async () => {
  const { store, project } = await fixture()
  const a = await store.task(
    { text: "First", projectId: project.id, repeat: "every Friday" },
    "owner",
  )
  const b = await store.task({ text: "Second" }, "owner")
  const c = await store.task({ text: "Last #Acme", after: ["First", b.id] }, "owner")
  await expect(store.task({ id: a.id, after: [c.id] }, "owner")).rejects.toThrow("itself")
  await store.task({ id: "Second", status: "done" }, "owner")
  expect((await store.brief("clem")).unblocked).toHaveLength(0)
  await Promise.all([1, 2].map(() => store.task({ id: a.id, status: "done" }, "owner")))
  const brief = Schema.decodeUnknownSync(Brief)(await store.brief("clem"))
  expect(brief.unblocked.map((t) => t.id)).toEqual([c.id])
  expect(brief.carrying).toHaveLength(2)
  expect((await store.brief("clem")).unblocked).toHaveLength(0)
  expect((await store.get(a.id)).events).toContainEqual(
    expect.objectContaining({ field: "status", from: "todo", to: "done" }),
  )
  await expect(store.task({ id: a.id, status: "todo" }, "owner")).rejects.toThrow("open copy")
})
test("agent and chat asks bump revision and clear independently", async () => {
  const { store } = await fixture(),
    task = await store.task({ text: "Review" }, "owner")
  const before = await store.revision()
  const asks = new AgentAsks(store.db, {})
  const { ask } = await asks.create(
    { address: "t7", title: "Review" },
    { question: "Ready?", task: task.id },
  )
  let notifications = 0
  const chat = new Store(store.db, { dataDir: ".", taskAskChanged: () => notifications++ })
  const person = await chat.addPerson("Owner"),
    bot = await chat.addBot("clem")
  await chat.grant(person.id, bot.name, true)
  const pending = await chat.ask(bot.id, { question: "Ship?", task: task.id })
  expect(ask.task).toBe(task.id)
  expect((await chat.getAsk(person.id, pending.ask_id)).task).toBe(task.id)
  for (const actor of ["owner", "Duet", "bot:clem", "bot:t7"]) {
    const blocks = (await store.get(task.id, actor)).blocks
    expect(blocks).toHaveLength(2)
    expect(blocks).toContainEqual(
      expect.objectContaining({
        kind: "you",
        by: "clem",
        question: actor === "bot:t7" ? "" : "Ship?",
      }),
    )
    expect(blocks).toContainEqual(
      expect.objectContaining({
        kind: "you",
        by: "t7",
        question: actor.startsWith("bot:") ? "" : "Ready?",
      }),
    )
  }
  await asks.drop(ask.id)
  expect((await store.get(task.id)).blocks[0]).toMatchObject({ kind: "you", by: "clem" })
  await chat.askWithdraw(bot.id, { ask_id: pending.ask_id })
  expect((await store.get(task.id)).blocks).toHaveLength(0)
  expect(await store.revision()).toBe(before + 4)
  expect(notifications).toBe(2)
})
test("review, history, updates and atomic pruning", async () => {
  let now = new Date("2026-11-01T12:00:00").getTime()
  const store = new PlanStore(await memoryStore(), () => now)
  stores.push(store)
  const area = await store.area({ name: "Team", lead: "lead" }, "owner")
  const p = await store.project({ areaId: area.id, name: "Site", target: "2026-12-21" }, "owner")
  const m = await store.milestone({ projectId: p.id, name: "Beta" }, "owner")
  if (!("id" in m)) throw Error("expected milestone")
  const first = await store.task({ text: "First", projectId: p.id, due: "2026-11-03" }, "owner")
  now += 86400000
  const second = await store.task({ text: "Second", outside: { who: "Client" } }, "owner")
  now = new Date("2026-12-16T12:00:00").getTime()
  await store.task({ text: "Release", milestoneId: m.id, status: "done" }, "bot:lead")
  await expect(store.postUpdate(p.id, { text: "no" }, "bot:other")).rejects.toThrow("lead")
  const update = await store.postUpdate(
    p.id,
    { text: "Moved: Beta\nNext: GA\nIn the way: Budget" },
    "bot:lead",
  )
  expect(update).toMatchObject({ mark: "off_track", moved: "Beta", next: "GA", inTheWay: "Budget" })
  const review = Schema.decodeUnknownSync(Review)(await store.review())
  expect(review.delivered).toMatchObject({
    closed: 1,
    milestones: [m],
    byArea: [{ areaId: area.id, closed: 1 }],
  })
  expect(review.prune.map((t) => t.id)).toEqual([first.id, second.id])
  expect(review.slipped[0]?.id).toBe(first.id)
  expect(review.stalled[0]?.id).toBe(second.id)
  expect(review.toRoute).toEqual([])
  expect(review.nextWeek[0]?.day).toBe(p.target!)
  expect(review.updates).toEqual([update])
  await store.markReviewed()
  expect((await store.review()).updates).toEqual([])
  await expect(
    store.bulk([first.id, "missing"], { status: "cancelled" }, "owner"),
  ).rejects.toThrow()
  expect((await store.review()).prune).toHaveLength(2)
  await store.bulk([first.id, second.id], { keep: true }, "owner")
  expect((await store.review()).prune).toHaveLength(0)
  expect((await store.get(first.id)).keptAt).toBe(now)
  await store.bulk([first.id, second.id], { status: "cancelled" }, "owner")
  const { snapshot } = await store.read()
  expect(snapshot.projects[0]?.latestUpdate).toEqual(update)
  expect(snapshot.overdueWeeks.slice(-2)).toEqual([1, 0])
  expect(snapshot.areas.find((a) => a.id === area.id)?.closedWeeks.at(-1)).toBe(1)
  expect(snapshot.projects[0]?.pace.scope).toBe(1)
  expect(snapshot.totals.todo).toBe(0)
})
test("scheduled previews never consume slips, a worse mark is new once, and Friday updates clear", async () => {
  let now = new Date("2026-12-17T12:00:00").getTime()
  const store = new PlanStore(await memoryStore(), () => now)
  stores.push(store)
  const area = await store.area({ name: "Team", lead: "lead" }, "owner")
  const project = await store.project({ areaId: area.id, name: "Site" }, "owner")
  const task = await store.task({ text: "Late", projectId: project.id, due: "today" }, "owner")
  expect(await store.pendingBriefs()).toEqual([])
  now += 86400000
  expect(await store.pendingBriefs()).toEqual(["lead"])
  const b = await store.brief("lead")
  expect(b.updatesDue[0]?.projectId).toBe(project.id)
  expect(b.slipping[0]).toMatchObject({ id: task.id, new: true })
  expect((await store.brief("lead")).slipping[0]?.new).toBeUndefined()
  now += 7 * 86400000
  expect((await store.brief("lead")).slipping[0]).toMatchObject({ new: true, mark: "off_track" })
  await store.task({ id: task.id, status: "done" }, "bot:lead")
  await store.postUpdate(project.id, { moved: "Shipped" }, "bot:lead")
  expect(await store.pendingBriefs()).toEqual([])
})
test("bot day follows the actor and includes settled asks", async () => {
  const { store, project } = await fixture()
  const task = await store.task({ text: "Review", projectId: project.id }, "bot:clem")
  await store.task({ text: "Elsewhere" }, "bot:clem")
  await store.task({ id: task.id, status: "in_progress" }, "bot:clem")
  const chat = new Store(store.db, { dataDir: "." })
  const person = await chat.addPerson("Owner"),
    bot = await chat.addBot("clem")
  await chat.grant(person.id, bot.name, true)
  const ask = await chat.ask(bot.id, { question: "Ready?", task: task.id })
  await chat.askWithdraw(bot.id, { ask_id: ask.ask_id })
  await store.task({ id: task.id, status: "done" }, "bot:clem")
  const day = await store.botDay("clem", project.id)
  expect(day.added.map((t) => t.id)).toEqual([task.id])
  expect(day.closed[0]?.id).toBe(task.id)
  expect(day.started[0]?.id).toBe(task.id)
  expect(day.asks[0]?.id).toBe(ask.ask_id)
})
test("brief deliveries are quiet when empty or disabled and idempotent on replay", async () => {
  const at = new Date("2026-12-17T08:00:00").getTime()
  const plan = new PlanStore(await memoryStore(), () => at)
  stores.push(plan)
  const chat = new Chat({ db: plan.db, dataDir: ".", runnerTickMs: 0 })
  const person = await chat.adminPersonId(),
    bot = await chat.store.addBot("alex")
  await chat.store.grant(person, bot.name, true)
  const area = await plan.area({ name: "Team", lead: bot.name }, "owner")
  const messages = () => plan.db.all("SELECT text FROM chat_messages")
  await sendBriefs(plan, chat, at, false)
  expect(await messages()).toHaveLength(0)
  await plan.task({ text: "Ship", areaId: area.id, due: "2026-12-14" }, "owner")
  await sendBriefs(plan, chat, at, false)
  await sendBriefs(plan, chat, at, false)
  expect(await messages()).toEqual([{ text: expect.stringContaining("my_brief()") }])
  await setSettings(plan.db, {}, { THRONE_PLAN_BRIEFS: "0" })
  await sendBriefs(plan, chat, at + 86400000, false)
  expect(await messages()).toHaveLength(1)
  await setSettings(plan.db, {}, { THRONE_PLAN_BRIEFS: "1", THRONE_PLAN_UPDATE_TIME: "14:30" })
  await sendBriefs(plan, chat, new Date("2026-12-18T14:30:00").getTime(), true)
  expect(await messages()).toHaveLength(2)
  await setSettings(plan.db, {}, { THRONE_PLAN_BRIEF_TIME: "14:30" })
  const sameTime = new Date("2026-12-18T14:30:00").getTime()
  await sendBriefs(plan, chat, sameTime, false)
  await sendBriefs(plan, chat, sameTime, true)
  expect(await messages()).toHaveLength(3)
  await setSettings(plan.db, {}, { THRONE_PLAN_TIME_ZONE: "America/Los_Angeles" })
  await sendBriefs(plan, chat, Date.parse("2026-12-25T14:30Z"), true)
  expect(await messages()).toHaveLength(3)
  await sendBriefs(plan, chat, Date.parse("2026-12-25T22:30Z"), true)
  expect(await messages()).toHaveLength(4)
})
test("Plan publishes only committed revisions", async () => {
  const published: number[] = []
  const plan = new PlanStore(await memoryStore(), Date.now, (revision) => published.push(revision))
  stores.push(plan)
  await plan.task({ text: "One" }, "owner")
  await expect(
    plan.db.tx(async () => {
      await plan.task({ text: "Rollback" }, "owner")
      throw Error("rollback")
    }),
  ).rejects.toThrow("rollback")
  expect(published).toEqual([await plan.revision()])
})
test("client groups span areas, and moves preserve prior scope, overdue and closure counts", async () => {
  let now = new Date("2026-12-01T12:00:00").getTime()
  const plan = new PlanStore(await memoryStore(), () => now)
  stores.push(plan)
  const area = await plan.area({ name: "Team" }, "owner"),
    other = await plan.area({ name: "Team B" }, "owner")
  const first = await plan.project({ areaId: area.id, name: "A", client: "Co" }, "owner")
  const second = await plan.project({ areaId: other.id, name: "B", client: "Co" }, "owner")
  await plan.project({ areaId: area.id, name: "C" }, "owner")
  const t = await plan.task({ text: "Ship", due: "today", projectId: first.id }, "owner")
  now += 14 * 86400000
  await plan.task({ id: t.id, status: "done", due: null }, "owner")
  now += 60000
  await plan.task({ id: t.id, projectId: second.id }, "owner")
  const { snapshot } = await plan.read(undefined, "client")
  expect(snapshot.clients).toEqual([{ client: "Co", projectIds: [first.id, second.id] }])
  const pace = snapshot.projects[0]!.pace
  expect(pace.overdueWeeks.slice(-2)).toEqual([1, 0])
  expect(pace.closedWeeks.at(-1)).toBe(1)
  expect(pace.burnup.map((p) => p.scope)).toEqual([1, 1, 0])
  expect(snapshot.projects[1]?.pace.done).toBe(1)
})

test("due filters show open work by default and honor explicit closed statuses", async () => {
  const { store } = await fixture()
  for (const status of ["todo", "in_progress", "done", "cancelled"] as const) {
    await store.task({ text: "Dated", due: "today", status }, "owner")
    await store.task({ text: "Undated", status }, "owner")
  }
  expect(await store.list({})).toHaveLength(4)
  for (const due of ["today", "week", "none"] as const) {
    expect((await store.list({ due })).map((t) => t.status).toSorted()).toEqual([
      "in_progress",
      "todo",
    ])
    for (const status of ["done", "cancelled"] as const)
      expect((await store.list({ due, status })).map((t) => t.status)).toEqual([status])
  }
})

test("spoken confirmations include other years and in-person preparation, dependency history uses titles", async () => {
  const store = new PlanStore(await memoryStore(), () => new Date("2026-12-17T12:00:00").getTime())
  stores.push(store)
  const first = await store.task({ text: "Gather notes today" }, "owner")
  expect(first.said).not.toContain("2026")
  const second = await store.task({ text: "Sign dec 4 @me @eba", after: first.id }, "owner")
  expect(second.due).toBe("2027-12-04")
  expect(second.said).toContain("Saturday, Dec 4, 2027")
  expect(second.said).toMatch(/marked as yours.*eba gets it ready/i)
  await store.task({ id: second.id, after: [] }, "owner")
  const { history } = await store.get(second.id)
  expect(history.map((h) => h.text)).toContain("After Gather notes")
  expect(history.map((h) => h.text)).toContain("Cleared dependencies")
  expect(JSON.stringify(history)).not.toContain(first.id)
})

test("create projects and milestones by name or alias and refuse ambiguous parents", async () => {
  const { store, area, project } = await fixture()
  const actions = planActions(store)
  const call = (name: string, args: Record<string, unknown>) =>
    runAction(
      actions.find((a) => a.name === name)!,
      args,
    )
  expect(await call("add_project", { name: "Shop", client: "Acme", area: "exa" })).toMatchObject({
    areaId: area.id,
  })
  expect(await call("add_project", { name: "New", areaId: "Agency" })).toMatchObject({
    areaId: area.id,
  })
  expect(await call("add_milestone", { name: "Review", project: "EXA portal" })).toMatchObject({
    projectId: project.id,
  })
  expect(await call("add_milestone", { name: "Launch", projectId: "Portal" })).toMatchObject({
    projectId: project.id,
  })
  await expect(call("add_milestone", { name: "Beta", project: "Acme" })).rejects.toThrow(
    /Portal.*Shop|Shop.*Portal/,
  )
  await store.area({ name: "Other", aliases: ["exa"] }, "owner")
  await expect(call("add_project", { name: "New", area: "EXA" })).rejects.toThrow(
    /Other.*Agency|Agency.*Other/,
  )
})

test("updates preserve free prose and split only labelled lines", async () => {
  const { store, project } = await fixture()
  const text = "Shipped beta; waiting for approval.\nWe need a signature."
  expect(await store.postUpdate(project.id, { text }, "owner")).toMatchObject({
    moved: text,
    next: "",
    inTheWay: "",
  })
  expect(
    await store.postUpdate(
      project.id,
      {
        text: "Moved: Shipped; QA complete\r\nIn the way: Approval\r\n  Still waiting\r\nNEXT: Release",
      },
      "owner",
    ),
  ).toMatchObject({
    moved: "Shipped; QA complete",
    next: "Release",
    inTheWay: "Approval\n  Still waiting",
  })
})

test("history names places and says changes in words, never ids or raw values", async () => {
  const { store, area, project } = await fixture()
  const task = await store.task({ text: "Draft the brief", areaId: area.id }, "owner")
  await store.task(
    { id: task.id, projectId: project.id, starred: true, outside: { who: "Acme" } },
    "owner",
  )
  await store.task({ id: task.id, status: "in_progress", notes: "Long notes" }, "owner")
  const text = (await store.get(task.id)).history.map((h) => h.text)
  expect(text).toEqual(
    expect.arrayContaining([
      "Created as todo",
      "In Agency",
      "In Acme · Portal",
      "Starred",
      "Waiting on Acme",
      "Moved to in progress",
      "Edited the notes",
    ]),
  )
  expect(text.filter((line) => line.startsWith("Cleared"))).toEqual([])
  expect(JSON.stringify(text)).not.toContain(area.id)
  expect(JSON.stringify(text)).not.toContain(project.id)
})

test("bots need task access at both ends of a move and may read only their own day", async () => {
  const { store, area, project } = await fixture()
  const other = await store.area({ name: "Other", lead: "other" }, "owner")
  const task = await store.task({ text: "Check", projectId: project.id, owner: "named" }, "owner")
  const outside = await store.task({ text: "Elsewhere", areaId: other.id }, "owner")
  const actions = planActions(store)
  const call = (bot: string, name: string, args: Record<string, unknown>) =>
    gatewayContext.run({ user: "local-owner", principal: `bot:${bot}` }, () =>
      runAction(
        actions.find((a) => a.name === name)!,
        args,
      ),
    )
  for (const bot of ["named", "lead", "clem"])
    await call(bot, "update_task", { id: task.id, title: bot })
  await expect(
    call("other", "update_task", { id: task.id, areaId: other.id }),
  ).rejects.toMatchObject({ status: 403 })
  await expect(
    call("lead", "update_task", { id: task.id, areaId: other.id, owner: "lead" }),
  ).rejects.toMatchObject({ status: 403 })
  await expect(
    call("lead", "update_tasks", { ids: [task.id, outside.id], status: "done" }),
  ).rejects.toMatchObject({ status: 403 })
  expect((await store.get(task.id)).status).toBe("todo")
  await expect(
    call("other", "update_tasks", { ids: [outside.id], where: area.name }),
  ).rejects.toMatchObject({ status: 403 })
  await call("lead", "update_tasks", { ids: [task.id], areaId: area.id })
  expect((await store.get(task.id)).projectId).toBeNull()
  await store.task({ id: task.id, areaId: other.id }, "owner")
  expect(await call("other", "get_bot_day", { name: "other" })).toMatchObject({ bot: "other" })
  await expect(call("other", "get_bot_day", { name: "clem" })).rejects.toMatchObject({
    status: 403,
  })
})
test("after in prose stays in the title unless it finds an open task", async () => {
  const { store, area } = await fixture()
  const text = "Send recap after the client call"
  const first = await store.task({ text: `${text} #exa` }, "owner")
  expect(first).toMatchObject({ title: text, areaId: area.id, after: [] })
  await store.task({ id: first.id, status: "done" }, "owner")
  const parent = await store.task({ text: "The client call" }, "owner")
  expect(await store.task({ text }, "owner")).toMatchObject({
    title: "Send recap",
    after: [parent.id],
  })
  await store.task({ text: "The client call again" }, "owner")
  await expect(store.task({ text }, "owner")).rejects.toThrow("Which one?")
  await expect(store.task({ text: "Explicit", after: "missing" }, "owner")).rejects.toThrow(
    "No matching task",
  )
})

test("private areas are scoped before counts, pace, waits, history, reviews and bot days", async () => {
  const { store, project } = await fixture()
  const actions = planActions(store)
  const call = (name: string, args: Record<string, unknown> = {}, principal = "bot:clem") =>
    gatewayContext.run({ user: "local-owner", principal }, () =>
      runAction(
        actions.find((a) => a.name === name)!,
        args,
      ),
    )
  const personal = (await store.read()).snapshot.areas.find((a) => a.name === "Personal")!
  expect(personal).toMatchObject({ private: true, lead: "you", seenBy: [] })
  const secretProject = await store.project(
    { name: "Confidential", areaId: personal.id, client: "Secret Co" },
    "owner",
  )
  const secret = await store.task(
    { text: "Medical records", projectId: secretProject.id, due: "2020-01-01", notes: "Sensitive" },
    "owner",
  )
  expect(secret).toMatchObject({ carriedBy: "you", yours: true, me: false })
  expect((await store.review()).toRoute).toHaveLength(0)
  expect(
    Schema.decodeUnknownSync(NeedsMe)(await call("needs_me", {}, "owner")).onlyYou[0]?.id,
  ).toBe(secret.id)
  const child = await store.task(
    { text: "Follow up", projectId: project.id, after: secret.id, due: "today" },
    "owner",
  )
  const childView = await store.task({ id: child.id, starred: true }, "bot:clem")
  expect(childView.after).toEqual([])
  expect(childView.blocks).toEqual([
    { kind: "task", taskId: "", title: "a private task", status: "todo", private: true },
  ])
  await store.task({ id: child.id, after: [] }, "bot:clem")
  expect((await store.get(child.id)).after).toEqual([secret.id])
  const snapshot = Schema.decodeUnknownSync(PlanSnapshot)(await call("plan"))
  expect(snapshot.totals).toMatchObject({ todo: 1, blockedByTask: 1, overdue: 0 })
  expect(snapshot.overdueWeeks.every((n) => !n)).toBe(true)
  for (const [name, args] of [
    ["plan", {}],
    ["plan", { by: "client" }],
    ["get_task", { id: child.id }],
    ["list_tasks", {}],
    ["my_brief", {}],
    ["review", {}],
    ["needs_me", {}],
    ["slipping", {}],
    ["get_bot_day", { name: "clem" }],
  ] as const) {
    const reply = JSON.stringify(await call(name, args))
    for (const word of [
      secret.id,
      secret.title,
      secret.notes,
      secretProject.id,
      secretProject.name,
      personal.name,
      "Secret Co",
    ])
      expect(reply).not.toContain(word)
  }
  await expect(call("get_task", { id: secret.id })).rejects.toThrow("No matching")
  for (const id of [secret.id, secret.title])
    await expect(store.task({ id, title: "Edit" }, "bot:clem")).rejects.toThrow("No matching task")
  for (const input of [
    { text: "Test #personal" },
    { text: "Test", projectId: secretProject.id },
    { id: child.id, areaId: personal.id },
  ])
    await expect(store.task(input, "bot:clem")).rejects.toThrow(/Move.*seenBy/)
  await expect(store.bulk([secret.id], { status: "done" }, "bot:clem")).rejects.toThrow(
    "No matching task",
  )
  await expect(store.task({ text: "Test #personal @clem" }, "owner")).rejects.toThrow("seenBy")
  const chat = new Store(store.db, { dataDir: "." }),
    person = await chat.addPerson("Owner"),
    bot = await chat.addBot("clem")
  await chat.grant(person.id, bot.name, true)
  await expect(chat.ask(bot.id, { task: secret.id, question: "Ready?" })).rejects.toThrow("seenBy")
  await store.area({ id: personal.id, seenBy: ["clem"] }, "owner")
  await chat.ask(bot.id, { task: secret.id, question: "Ready?" })
  await store.task({ id: secret.id, owner: "clem" }, "owner")
  expect(await call("get_task", { id: secret.id })).toMatchObject({ title: secret.title })
  expect((await store.brief("clem")).carrying.some((t) => t.id === secret.id)).toBe(true)
  await store.area({ id: personal.id, seenBy: [] }, "owner")
  expect((await store.brief("clem")).carrying.some((t) => t.id === secret.id)).toBe(false)
  expect(JSON.stringify(await call("get_bot_day", { name: "clem" }))).not.toContain(secret.id)
  await store.task({ id: secret.id, title: "Private edit" }, "owner")
  expect(
    (
      await store.task(
        { id: secret.id, projectId: project.id, title: "Released", notes: "" },
        "owner",
      )
    ).said,
  ).toContain("including clem")
  const released = JSON.stringify(await call("get_task", { id: secret.id }))
  for (const word of ["Private edit", secret.notes, secret.title, personal.id, secretProject.id])
    expect(released).not.toContain(word)
})

test("Duet can append dated context and search it, including closed tasks", async () => {
  const { store } = await fixture(),
    actions = planActions(store)
  const call = (name: string, args: Record<string, unknown>) =>
    gatewayContext.run({ user: "local-owner", client: "Duet" }, () =>
      runAction(
        actions.find((a) => a.name === name)!,
        args,
      ),
    )
  expect(await call("add_task", { text: "Loose end" })).toMatchObject({
    areaId: null,
    said: "Added to Plan with no area yet.",
  })
  await call("add_task", { text: "Call Mom about Christmas", notes: "She prefers the 23rd" })
  expect(await call("list_tasks", { text: "mom  CHRISTMAS 23rd" })).toMatchObject([
    { title: "Call Mom about Christmas" },
  ])
  expect(await call("list_tasks", { text: "mom easter" })).toEqual([])
  await call("add_task", { text: "Renew license #personal", notes: "First" })
  await call("update_task", { id: "Renew license", note: "Paid on card", status: "done" })
  expect(await call("list_tasks", { text: "CARD", status: "done" })).toMatchObject([
    {
      title: "Renew license",
      notes: expect.stringMatching(/^First\n\d{4}-\d\d-\d\d · Paid on card$/),
    },
  ])
  const task = (await store.list({ text: "RENEW", status: "done" }))[0]!
  expect((await store.get(task.id)).history.every((h) => h.by === "Duet")).toBe(true)
})

test("legacy public areas default to shared and private project updates follow access", async () => {
  const { store, area, project } = await fixture()
  await store.db.run(`UPDATE plan_areas SET data=data-'private'-'seenBy' WHERE id=?`, area.id)
  expect((await store.read(undefined, undefined, "bot:clem")).snapshot.areas).toMatchObject([
    { private: false, seenBy: [] },
  ])
  await store.postUpdate(project.id, { text: "Private notes" }, "owner")
  const delegated = await store.task(
    { text: "Delegated", projectId: project.id, agent: "t7" },
    "owner",
  )
  await store.task({ text: "Separate", projectId: project.id }, "owner")
  await store.area({ id: area.id, private: true }, "owner")
  expect(await store.updates(project.id, "bot:clem")).toEqual([])
  expect((await store.read(undefined, undefined, "agent:t7")).views).toMatchObject([
    { id: delegated.id, areaId: null, projectId: null },
  ])
  expect((await store.read(undefined, undefined, "admin")).views).toHaveLength(2)
  await expect(store.postUpdate(project.id, { text: "Blocked" }, "bot:clem")).rejects.toThrow()
  await expect(store.area({ id: area.id, seenBy: ["lead"] }, "bot:lead")).rejects.toThrow()
  await store.area({ id: area.id, seenBy: ["clem"] }, "owner")
  expect(await store.updates(project.id, "bot:clem")).toMatchObject([{ moved: "Private notes" }])
})

test("Reminders ignores an archived area with the list name", async () => {
  const { store, area } = await fixture()
  await store.area({ id: area.id, archived: true }, "owner")
  await store.importReminders(
    [{ id: "1", title: "Invoice", list: "Agency", completed: false }],
    "owner",
  )
  const active = (await store.read()).snapshot.areas.find(
    (a) => a.name === "Agency" && !a.archived,
  )!
  expect(active.id).not.toBe(area.id)
  expect(await store.list({})).toMatchObject([{ areaId: active.id }])
})

test("Reminders matches active area aliases case-insensitively", async () => {
  const { store, area } = await fixture()
  await store.importReminders(
    [{ id: "1", title: "Invoice", list: "eXa", completed: false }],
    "owner",
  )
  expect(await store.list({})).toMatchObject([{ areaId: area.id }])
})

test("only filed tasks without a carrier need routing in totals and review", async () => {
  const { store } = await fixture()
  const area = await store.area({ name: "Events" }, "owner")
  await store.task({ text: "Unfiled" }, "owner")
  const filed = await store.task({ text: "Book venue", areaId: area.id }, "owner")
  expect((await store.read()).snapshot.totals.toRoute).toBe(1)
  expect((await store.review()).toRoute.map((t) => t.id)).toEqual([filed.id])
})

test("private area leads get access and only the owner can grant it", async () => {
  const { store, area } = await fixture()
  expect(await store.area({ id: area.id, private: true }, "owner")).toMatchObject({
    seenBy: ["lead"],
    said: expect.stringContaining("Added lead to seenBy"),
  })
  await expect(store.area({ id: area.id, lead: "other" }, "bot:lead")).rejects.toThrow("owner")
  const created = await store.area(
    { name: "Health", private: true, lead: "coach", seenBy: ["helper"] },
    "owner",
  )
  expect(created).toMatchObject({
    seenBy: ["helper", "coach"],
    said: expect.stringContaining("Added coach to seenBy"),
  })
  expect(await store.area({ id: created.id, lead: "helper" }, "owner")).toMatchObject({
    seenBy: ["helper", "coach"],
  })
  expect(await store.area({ id: created.id, lead: "new" }, "owner")).toMatchObject({
    seenBy: ["helper", "coach", "new"],
    said: expect.stringContaining("Added new to seenBy"),
  })
})

test("private project leads need prior area access", async () => {
  const { store, area, project } = await fixture()
  await store.area({ id: area.id, private: true }, "owner")
  await expect(
    store.project({ areaId: area.id, name: "New", lead: "other" }, "owner"),
  ).rejects.toThrow("Add other to seenBy on Agency")
  await expect(store.project({ id: project.id, lead: "other" }, "owner")).rejects.toThrow(
    "Add other to seenBy on Agency",
  )
  expect(await store.project({ id: project.id, lead: null }, "owner")).toMatchObject({ lead: null })
  expect(await store.project({ id: project.id, lead: "you" }, "owner")).toMatchObject({
    lead: "you",
  })
  expect(await store.project({ id: project.id, lead: "lead" }, "owner")).toMatchObject({
    lead: "lead",
  })
})

test("Plan rhythms share routes and tools, keep hits idempotent and do not count as tasks", async () => {
  const { store, area } = await fixture()
  const published: number[] = []
  let now = new Date("2026-12-14T12:00:00").getTime()
  const plan = new PlanStore(
    store.db,
    () => now,
    (n) => published.push(n),
  )
  const actions = planActions(plan)
  const call = (name: string, args: Record<string, unknown> = {}) =>
    gatewayContext.run({ user: "local-owner", client: "Duet" }, () =>
      runAction(
        actions.find((a) => a.name === name)!,
        args,
      ),
    )
  const before = (await plan.read()).snapshot
  const added = await plan.rhythm({ name: "Post", area: "EXA", every: "every day" }, "owner")
  expect(added).toMatchObject({ areaId: area.id, carriedBy: "lead", every: "every day" })
  expect((await plan.brief("lead")).rhythmsDue).toHaveLength(1)
  expect((await plan.botDay("lead")).rhythmsDue).toHaveLength(1)
  await expect(plan.logHit({ rhythm: "Post" }, "bot:clem")).rejects.toThrow("carry")
  await plan.logHit({ rhythm: added.id }, "bot:lead")
  expect((await plan.brief("lead")).rhythmsDue).toHaveLength(0)
  expect(
    await call("add_rhythm", { name: "Duolingo", area: "Personal", every: "daily" }),
  ).toMatchObject({ yours: true })
  expect(await call("needs_me")).toMatchObject({ rhythmsToday: [{ name: "Duolingo" }] })
  expect(await call("log_hit", { rhythm: "duolingo", note: "lesson" })).toMatchObject({
    said: "Duolingo: 1-day streak.",
    rhythm: { doneToday: true },
  })
  const revision = await plan.revision()
  await call("log_hit", { rhythm: "DUOLINGO", note: "duplicate" })
  expect(await plan.revision()).toBe(revision)
  expect(published).toHaveLength(4)
  expect(published.at(-1)).toBe(revision)
  expect(
    await store.db.all("SELECT data FROM plan_rhythm_hits ORDER BY data->>'by'"),
  ).toMatchObject([{ data: { by: "bot:lead" } }, { data: { by: "duet", note: "lesson" } }])
  expect(await call("needs_me")).toMatchObject({ rhythmsToday: [] })
  const url = new URL(`http://localhost/api/plan/rhythms/${added.id}/hits`)
  const response = await serveAction(
    new Request(url, { method: "POST", body: JSON.stringify({ undo: true }) }),
    url,
    ["plan", "rhythms", added.id, "hits"],
    actions,
  )
  expect(await response!.json()).toMatchObject({ rhythm: { dueToday: true, streak: 0 } })
  now = new Date("2026-12-17T12:00:00").getTime()
  const after = Schema.decodeUnknownSync(PlanSnapshot)((await plan.read()).snapshot)
  expect(after.areas.find((a) => a.id === area.id)?.health).toMatchObject({
    mark: "at_risk",
    reason: expect.stringContaining("Post: missed 3"),
  })
  expect(after.totals).toEqual(before.totals)
  expect(after.closedWeeks).toEqual(before.closedWeeks)
  expect(after.tasks).toEqual([])
  expect((await plan.review()).rhythms?.[0]?.name).toBe("Post")
  expect(await call("list_rhythms", { area: "EXA" })).toMatchObject([{ id: added.id }])
  await call("update_rhythm", { id: added.id, archived: true })
  expect(await call("list_rhythms", { area: area.id })).toEqual([])
})

test("a past day's hit is logged and taken back by day, and a future day is refused", async () => {
  const { store } = await fixture()
  const now = new Date("2026-12-17T12:00:00").getTime()
  const plan = new PlanStore(store.db, () => now)
  const added = await plan.rhythm({ name: "Duolingo", area: "EXA", every: "daily" }, "owner")
  const days = (got: { rhythm: { days: ReadonlyArray<{ day: string; state: string }> } }) =>
    Object.fromEntries(got.rhythm.days.map((one) => [one.day, one.state]))
  const kept = await plan.logHit({ rhythm: added.id, day: "2026-12-12" }, "owner")
  expect(days(kept)["2026-12-12"]).toBe("hit")
  expect(kept.rhythm.doneToday).toBe(false)
  const back = await plan.logHit({ rhythm: added.id, day: "2026-12-12", undo: true }, "owner")
  expect(days(back)["2026-12-12"]).not.toBe("hit")
  await expect(plan.logHit({ rhythm: added.id, day: "2026-12-18" }, "owner")).rejects.toThrow(
    "future",
  )
  await expect(
    plan.logHit({ rhythm: added.id, day: "2026-12-18", undo: true }, "owner"),
  ).rejects.toThrow("future")
})

test("private rhythms resolve only within caller visibility and revoke named owners atomically", async () => {
  const { store, area } = await fixture()
  const task = await store.task({ text: "First", areaId: area.id, owner: "coach" }, "owner")
  const rhythm = await store.rhythm(
    { name: "Walk", area: area.id, every: "daily", owner: "coach" },
    "owner",
  )
  const loose = await store.rhythm({ name: "Walk", owner: "coach", every: "daily" }, "owner")
  expect(loose.areaId).toBeNull()
  await expect(store.logHit({ rhythm: "walk" }, "owner")).rejects.toThrow(
    /Which rhythm.*Agency|Which rhythm.*No area/,
  )
  expect(await store.area({ id: area.id, private: true }, "owner")).toMatchObject({
    said: expect.stringContaining("1 task and 1 rhythm"),
  })
  expect((await store.get(task.id)).owner).toBeNull()
  expect((await store.listRhythms("Agency", "owner"))[0]?.owner).toBeNull()
  expect((await store.logHit({ rhythm: "walk" }, "bot:coach")).rhythm.id).toBe(loose.id)
  await expect(store.logHit({ rhythm: rhythm.id }, "bot:coach")).rejects.toThrow(
    "No matching rhythm",
  )
  await expect(store.rhythm({ id: rhythm.id, paused: true }, "bot:coach")).rejects.toThrow(
    "Unknown id",
  )
  await expect(
    store.rhythm({ name: "Hidden", area: area.id, every: "daily", owner: "coach" }, "bot:coach"),
  ).rejects.toThrow("No matching area")
  await store.area({ id: area.id, seenBy: ["coach"] }, "owner")
  await store.rhythm({ id: rhythm.id, owner: "coach" }, "owner")
  await store.task({ id: task.id, owner: "coach" }, "owner")
  expect(await store.area({ id: area.id, seenBy: [] }, "owner")).toMatchObject({
    said: expect.stringContaining("1 task and 1 rhythm"),
  })
  expect((await store.listRhythms(area.id, "owner"))[0]?.carriedBy).toBe("lead")
  expect((await store.get(task.id)).owner).toBeNull()
  const unfiled = await store.task({ text: "Loose end" }, "owner")
  const needs = planActions(store).find((a) => a.name === "needs_me")!
  expect(await runAction(needs, {})).toMatchObject({ toFile: [{ id: unfiled.id }] })
  await store.task({ id: unfiled.id, status: "done" }, "owner")
  expect(await runAction(needs, {})).toMatchObject({ toFile: [] })
})

test("rhythms wake the bots named on them, rest with an archived area, and his can be kept by a bot", async () => {
  const { store, area, project } = await fixture()
  const media = await store.area({ name: "Media", lead: "you" }, "owner")
  await store.rhythm({ name: "LinkedIn", area: media.id, every: "daily", owner: "poster" }, "owner")
  expect(await store.pendingBriefs()).toContain("poster")
  // His posting rhythm, kept by a bot's job: the bot logs it, and the hit says so.
  const mine = await store.rhythm({ name: "Tweet", area: media.id, every: "daily" }, "owner")
  expect(mine).toMatchObject({ yours: true })
  expect((await store.logHit({ rhythm: "tweet" }, "bot:poster")).rhythm.doneToday).toBe(true)
  expect(
    await store.db.all("SELECT data->>'by' AS by FROM plan_rhythm_hits WHERE rhythm_id=?", mine.id),
  ).toEqual([{ by: "bot:poster" }])
  await store.rhythm({ name: "Ads", area: media.id, every: "daily", owner: "clem" }, "owner")
  await expect(store.logHit({ rhythm: "ads" }, "bot:poster")).rejects.toThrow("carry")
  await expect(store.logHit({ rhythm: "tweet" }, "job:x")).rejects.toThrow("carry")
  // An archived area's rhythms are off every list.
  await store.area({ id: media.id, archived: true }, "owner")
  expect((await store.read()).snapshot.rhythms).toEqual([])
  expect((await store.review()).rhythms).toEqual([])
  expect(await store.pendingBriefs()).not.toContain("poster")
  expect((await store.brief("poster")).rhythmsDue).toEqual([])
  // A project lead that can no longer see the area loses it with the rest.
  expect(await store.area({ id: area.id, private: true }, "owner")).toMatchObject({
    said: expect.stringContaining("and the lead on 1 project"),
  })
  expect((await store.read()).snapshot.projects.find((p) => p.id === project.id)?.lead).toBeNull()
})
