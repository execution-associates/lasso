import { afterEach, expect, test } from "bun:test"
import { Schema } from "effect"
import { Store } from "@lasso/chat-server"
import { PlanSnapshot, NeedsMe, Brief, Review } from "../../protocol/src/plan.ts"
import { memoryStore } from "../src/store.ts"
import { PlanStore } from "../src/plan.ts"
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
test("API, MCP, context, leadership and snapshots", async () => {
  const { store, area, project } = await fixture()
  const actions = planActions(store, () => "/src/web")
  const snapshot = Schema.decodeUnknownSync(PlanSnapshot)((await store.read()).snapshot)
  expect(snapshot.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  expect(actionTools(actions)).toHaveLength(20)
  expect(botTools(actions, "lead")).toHaveLength(19)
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
  expect((await store.get(task.id)).blocks).toHaveLength(2)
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
  expect(review.toRoute[0]?.id).toBe(second.id)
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
  expect(snapshot.areas[0]?.closedWeeks.at(-1)).toBe(1)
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
  await setSettings(plan.db, {}, { LASSO_PLAN_BRIEFS: "0" })
  await sendBriefs(plan, chat, at + 86400000, false)
  expect(await messages()).toHaveLength(1)
  await setSettings(plan.db, {}, { LASSO_PLAN_BRIEFS: "1", LASSO_PLAN_UPDATE_TIME: "14:30" })
  await sendBriefs(plan, chat, new Date("2026-12-18T14:30:00").getTime(), true)
  expect(await messages()).toHaveLength(2)
  await setSettings(plan.db, {}, { LASSO_PLAN_BRIEF_TIME: "14:30" })
  const sameTime = new Date("2026-12-18T14:30:00").getTime()
  await sendBriefs(plan, chat, sameTime, false)
  await sendBriefs(plan, chat, sameTime, true)
  expect(await messages()).toHaveLength(3)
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
