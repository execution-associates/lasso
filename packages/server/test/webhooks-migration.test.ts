import { expect, test } from "bun:test"
import { memoryDb, migrate } from "@throne/chat-server/pg"
import { migrateChat } from "@throne/chat-server/db"
import { migrateThrone, steps } from "../src/schema.ts"

test("a job's push source becomes a closed webhook, with its route, its log and what waits on it", async () => {
  const at = steps.findIndex((one) => one.includes("ADD COLUMN waiting_since"))
  const db = await memoryDb(async (fresh) => {
    await migrateChat(fresh)
    await migrate(fresh, "schema_migrations", steps.slice(0, at))
  })
  try {
    for (const [id, name, kind, auth] of [
      ["src_a", "triage", "job", null],
      ["src_b", "Deploys", "webhook", "github"],
      ["src_c", "Incidents", "event", null],
    ] as const)
      await db.run(
        "INSERT INTO push_sources(id,name,kind,owner,auth,created) VALUES (?,?,?,'you',?,1)",
        id,
        name,
        kind,
        auth,
      )
    await db.run(
      `INSERT INTO push_routes(id,source,name,target,filter,outcome,mode,content,created)
         VALUES ('rte_a','src_a','triage','{"kind":"duet","channel":"Claude"}','[]','deliver','shadow','inline',1)`,
    )
    for (const state of ["waiting", "delivered"])
      await db.run(
        "INSERT INTO push_deliveries(route,state,outcome,due,created) VALUES ('rte_a',?,'deliver',9,7)",
        state,
      )
    for (const [kind, source] of [
      ["push", "push:triage"],
      ["push", "push:gone"],
      ["push", "webhook:trg_1"],
      ["message", "push:triage"],
    ])
      await db.run(
        `INSERT INTO log_entries(at,kind,source,external_id,from_who,to_who,title,body,state)
           VALUES (1,?,?,?,'','','','','full')`,
        kind,
        source,
        kind,
      )
    await migrateThrone(db)
    expect(await db.all("SELECT id,kind,auth FROM push_sources ORDER BY id")).toEqual([
      { id: "src_a", kind: "webhook", auth: null },
      { id: "src_b", kind: "webhook", auth: "github" },
      { id: "src_c", kind: "event", auth: null },
    ])
    expect(await db.all("SELECT mode,instructions FROM push_routes")).toEqual([
      { mode: "shadow", instructions: null },
    ])
    expect(await db.all("SELECT state,waiting_since FROM push_deliveries ORDER BY id")).toEqual([
      { state: "waiting", waiting_since: 7 },
      { state: "delivered", waiting_since: null },
    ])
    expect(
      (await db.all<{ source: string }>("SELECT source FROM log_entries ORDER BY id")).map(
        (one) => one.source,
      ),
    ).toEqual(["webhook:src_a", "push:gone", "webhook:trg_1", "push:triage"])
  } finally {
    await db.close()
  }
})
