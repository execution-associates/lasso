import { expect, test } from "bun:test"
import { FORMER_NAME } from "@throne/protocol"
import { memoryDb, migrate } from "@throne/chat-server/pg"
import { migrateChat } from "@throne/chat-server/db"
import { migrateThrone, steps } from "../src/schema.ts"

test("open notices of throne's, under either name, become alerts; settled and others' asks stay", async () => {
  const at = steps.findIndex((one) => one.includes("ADD COLUMN alert"))
  const db = await memoryDb(async (fresh) => {
    await migrateChat(fresh)
    await migrate(fresh, "schema_migrations", steps.slice(0, at))
  })
  try {
    for (const [id, title, key, state] of [
      ["a", "Throne", "push-waiting:duet:Claude", "open"],
      ["b", `L${FORMER_NAME.slice(1)}`, "job-move:1", "open"],
      ["c", "Throne", "push-failed:duet:Claude", "answered"],
      ["d", "claude.ai", "push-failed:x", "open"],
    ] as const)
      await db.run(
        "INSERT INTO agent_asks(id,terminal,title,question,dedupe_key,state,created_ms,updated_ms) VALUES (?,'',?,'q',?,?,1,1)",
        id,
        title,
        key,
        state,
      )
    await migrateThrone(db)
    expect(await db.all("SELECT id FROM agent_asks WHERE alert = 1 ORDER BY id")).toEqual([
      { id: "a" },
      { id: "b" },
    ])
  } finally {
    await db.close()
  }
})
