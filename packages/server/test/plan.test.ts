import { afterEach, expect, test } from "bun:test"
import { Schema } from "effect"
import { Store } from "@lasso/chat-server"
import { PlanSnapshot, NeedsMe, Brief } from "../../protocol/src/plan.ts"
import { memoryStore } from "../src/store.ts"
import { PlanStore } from "../src/plan.ts"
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
  expect(actionTools(actions)).toHaveLength(14)
  expect(botTools(actions, "lead")).toHaveLength(14)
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
  const chat = new Store(store.db, { dataDir: "." })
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
})
