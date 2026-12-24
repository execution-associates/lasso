import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stateDir } from "../src/store.ts"

let kept: string | undefined
beforeEach(() => {
  kept = process.env.THRONE_STATE_DIR
  delete process.env.THRONE_STATE_DIR
})
afterEach(() => {
  if (kept === undefined) delete process.env.THRONE_STATE_DIR
  else process.env.THRONE_STATE_DIR = kept
})

const home = () => mkdtempSync(join(tmpdir(), "throne-state-dir-"))
/** A database from before Postgres: SQLite's lasso.db, which the first start imports and leaves. */
const database = (dir: string) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "lasso.db"), "")
}
/** A state folder throne has run in: its keys, attachments and the rest (the database is a server's). */
const used = (dir: string) => {
  mkdirSync(join(dir, "attachments"), { recursive: true })
}

test("a new install keeps its state in ~/.throne/state", () => {
  const h = home()
  expect(stateDir(h)).toBe(join(h, ".throne/state"))
})

test("an install whose database is still in ~/.throne/next keeps running on it", () => {
  const h = home()
  database(join(h, ".throne/next"))
  expect(stateDir(h)).toBe(join(h, ".throne/next"))
  // An empty new folder does not take over from a database that exists.
  mkdirSync(join(h, ".throne/state"))
  expect(stateDir(h)).toBe(join(h, ".throne/next"))
})

test("once the database is in ~/.throne/state, that is the state", () => {
  const h = home()
  database(join(h, ".throne/state"))
  // What the rename from throne 9.0 to 9.2's names left: the earlier name, a link.
  symlinkSync("state", join(h, ".throne/next"))
  expect(stateDir(h)).toBe(join(h, ".throne/state"))
})

test("an install on ~/.throne/next keeps running there once lasso.db is gone", () => {
  const h = home()
  used(join(h, ".throne/next"))
  expect(stateDir(h)).toBe(join(h, ".throne/next"))
  mkdirSync(join(h, ".throne/state"))
  expect(stateDir(h)).toBe(join(h, ".throne/next"))
})

test("a ~/.throne/state throne has run in is the state, whatever ~/.throne/next holds", () => {
  const h = home()
  database(join(h, ".throne/next"))
  used(join(h, ".throne/state"))
  expect(stateDir(h)).toBe(join(h, ".throne/state"))
})

test("THRONE_STATE_DIR wins", () => {
  const h = home()
  database(join(h, ".throne/next"))
  process.env.THRONE_STATE_DIR = "/somewhere/else"
  expect(stateDir(h)).toBe("/somewhere/else")
})

test("a stray file in ~/.throne/state does not move an install off ~/.throne/next", () => {
  const h = home()
  used(join(h, ".throne/next"))
  mkdirSync(join(h, ".throne/state"), { recursive: true })
  writeFileSync(join(h, ".throne/state/stray.lock"), "")
  expect(stateDir(h)).toBe(join(h, ".throne/next"))
})
