import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ownDb } from "@lasso/chat-server/pg"
import { backUp } from "../src/backups.ts"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test("a copy a day, the newest seven kept, and a copy opens as the database it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "backups-"))
  dirs.push(dir)
  const owned = await ownDb({ socketFolder: join(dir, "sock") })
  await owned.db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('kept')")
  const folder = join(dir, "backups")
  const day = 24 * 60 * 60 * 1000
  let now = Date.now()
  expect(await backUp(owned.pglite, folder, 7, now)).toBeString()
  // Within the day: nothing more.
  expect(await backUp(owned.pglite, folder, 7, now + day / 2)).toBeUndefined()
  for (let i = 0; i < 9; i++) {
    now += day + 1000
    expect(await backUp(owned.pglite, folder, 7, now)).toBeString()
  }
  const files = readdirSync(folder).sort()
  expect(files).toHaveLength(7)
  await owned.db.close()
  const copy = await ownDb({
    socketFolder: join(dir, "sock2"),
    load: new Blob([await Bun.file(join(folder, files.at(-1) as string)).arrayBuffer()]),
  })
  expect(await copy.db.get("SELECT v FROM t")).toEqual({ v: "kept" })
  await copy.db.close()
}, 60_000)
