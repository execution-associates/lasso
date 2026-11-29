import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { migrate, SCHEMA_VERSION } from "../src/db.ts"

test("a database made under the parley_ names keeps its data and steps under chat_ names", () => {
  const db = new Database(":memory:", { strict: true })
  db.exec("PRAGMA foreign_keys = ON")
  // The schema as it was first made, under its former prefix.
  migrate(db, SCHEMA_VERSION, "parley_")
  db.query("INSERT INTO parley_people (id, name, created_at) VALUES ('u_1', 'Ann', 'now')").run()
  db.query("INSERT INTO parley_bots (id, name, created_at) VALUES ('b_1', 'jess', 'now')").run()
  db.query(
    "INSERT INTO parley_grants (person_id, bot_id, owner, created_at) VALUES ('u_1', 'b_1', 1, 'now')",
  ).run()

  migrate(db)
  migrate(db)

  const names = db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((one) => one.name)
  expect(names.filter((name) => name.startsWith("parley_"))).toEqual([])
  expect(names).toContain("chat_people")
  expect(names).toContain("chat_threads_main")
  expect(db.query("SELECT name FROM chat_people").get()).toEqual({ name: "Ann" })
  expect(db.query("SELECT MAX(version) AS v FROM chat_schema_migrations").get()).toEqual({
    v: SCHEMA_VERSION,
  })
  // References follow the rename: a bot's removal still takes its grants.
  db.query("DELETE FROM chat_bots WHERE id = 'b_1'").run()
  expect(db.query("SELECT COUNT(*) AS n FROM chat_grants").get()).toEqual({ n: 0 })
})
