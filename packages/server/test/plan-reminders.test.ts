import { expect, test } from "bun:test"
import { ActionError, actionTools, runAction, serveAction } from "../src/actions.ts"
import { planActions } from "../src/api-plan.ts"
import { botTools } from "../src/bot-tools.ts"
import { gatewayContext } from "../src/gateway/http.ts"
import { PlanStore } from "../src/plan.ts"
import { memoryStore } from "../src/store.ts"

test("Reminders HTTP and MCP import once, preserve edits on undo, and expire after a week", async () => {
  let now = Date.now()
  const db = await memoryStore(),
    store = new PlanStore(db, () => now)
  try {
    const calls: string[] = []
    const lists = ["Reminders", "Personal", "Inbox", "KSA", "Agency"].map((name, i) => ({
      id: String(i),
      name,
    }))
    const actions = planActions(store, undefined, {
      async callTool(_caller, id, tool, params) {
        expect(id).toBe("apple-reminders")
        calls.push(tool)
        if (tool === "list_lists") return { structuredContent: { lists } }
        expect(tool).toBe("list_reminders")
        const args = params.arguments as { list: string }
        expect(args).toMatchObject({ status: "open", limit: 1000 })
        expect(args.list).not.toBe("0")
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                total: 2,
                reminders: [
                  {
                    id: args.list,
                    title: `Check @here #personal fri ! ${args.list}`,
                    notes: "Details",
                    flagged: args.list === "1",
                    priority: args.list === "3" ? "high" : "low",
                    due: "2026-12-18T17:00:00-08:00",
                    completed: false,
                  },
                  { id: "done", title: "Closed", completed: true },
                ],
              }),
            },
          ],
        }
      },
    })
    const tool = actionTools(actions).find((t) => t.name === "import_reminders")!
    expect(botTools(actions, "clem").some((t) => t.name === tool.name)).toBe(false)
    await expect(
      gatewayContext.run({ user: "local-owner", principal: "bot:clem" }, () => tool.run({})),
    ).rejects.toThrow("owner")
    expect(calls).toHaveLength(0)
    const area = await store.area({ name: "Agency", lead: "clem" }, "owner")
    const unrelated = await store.task({ text: "Other" }, "owner")
    const url = new URL("http://localhost/api/plan/import-reminders")
    const response = await serveAction(
      new Request(url, { method: "POST", body: "{}" }),
      url,
      ["plan", "import-reminders"],
      actions,
    )
    const card = (await response!.json()) as { runId: string; taskIds: string[] }
    expect(card).toMatchObject({
      added: 4,
      lists: 4,
      counts: { Personal: 1, "No area": 1, KSA: 1, Agency: 1 },
      newAreas: ["KSA"],
      undoUntil: now + 7 * 86400000,
    })
    expect(calls).toHaveLength(5)
    const tasks = await Promise.all(card.taskIds.map((id) => store.get(id)))
    expect(tasks[0]).toMatchObject({
      title: "Check @here #personal fri ! 1",
      owner: null,
      starred: true,
      notes: "Details\nDue at 17:00",
      due: "2026-12-18",
      carriedBy: "you",
      where: "Personal",
    })
    expect(tasks[1]).toMatchObject({ areaId: null, starred: false })
    expect(tasks[2]).toMatchObject({ where: "KSA", carriedBy: "you", starred: true })
    expect(tasks[3]).toMatchObject({ areaId: area.id, carriedBy: "clem" })
    await store.task({ id: tasks[0]!.id, note: "Edited" }, "owner")
    expect(JSON.parse(await tool.run({}))).toMatchObject({ added: 0, runId: null })
    expect(JSON.parse(await tool.run({ undo: card.runId }))).toEqual({ removed: 3, kept: 1 })
    expect((await store.list({})).map((t) => t.id).toSorted()).toEqual(
      [tasks[0]!.id, unrelated.id].toSorted(),
    )
    expect((await store.read()).snapshot.areas.some((a) => a.name === "KSA")).toBe(false)
    const next = JSON.parse(await tool.run({}))
    expect(next.added).toBe(3)
    now += 7 * 86400000
    await expect(tool.run({ undo: next.runId })).rejects.toThrow("expired")
    expect(await store.list({})).toHaveLength(5)
  } finally {
    await db.close()
  }
})

test("a partial Reminders response or invalid due date leaves the entire plan untouched", async () => {
  const db = await memoryStore(),
    store = new PlanStore(db)
  try {
    const actions = planActions(store, undefined, {
      async callTool(_caller, _id, tool) {
        return {
          structuredContent:
            tool === "list_lists"
              ? { lists: [{ id: "1", name: "KSA" }] }
              : { reminders: [], total: 1 },
        }
      },
    })
    const tool = actionTools(actions).find((t) => t.name === "import_reminders")!
    await expect(tool.run({})).rejects.toThrow("only part")
    const first = { list: "KSA", id: "1", title: "A", completed: false }
    await expect(
      store.importReminders([first, { ...first, id: "2", due: "not a date" }], "owner"),
    ).rejects.toThrow("day")
    expect((await store.read()).snapshot.areas.map((a) => a.name)).toEqual(["Personal"])
    expect(await store.list({})).toEqual([])
  } finally {
    await db.close()
  }
})

test("an import without the Reminders connector fails cleanly and imports nothing", async () => {
  const db = await memoryStore(),
    store = new PlanStore(db)
  try {
    const actions = planActions(store, undefined, {
      async callTool() {
        throw new ActionError("unknown gateway server", 404)
      },
    })
    const run = (args: Record<string, unknown>) =>
      gatewayContext.run({ user: "local-owner" }, () =>
        runAction(
          actions.find((a) => a.name === "import_reminders")!,
          args,
        ),
      )
    await expect(run({})).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining("not connected"),
    })
    await expect(run({ undo: "nope" })).rejects.toMatchObject({ status: 410 })
    expect(await store.list({})).toEqual([])
  } finally {
    await db.close()
  }
})
