import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stateDir } from "../src/store.ts"

let kept: string | undefined
beforeEach(() => {
  kept = process.env.LASSO_STATE_DIR
  delete process.env.LASSO_STATE_DIR
})
afterEach(() => {
  if (kept === undefined) delete process.env.LASSO_STATE_DIR
  else process.env.LASSO_STATE_DIR = kept
})

const home = () => mkdtempSync(join(tmpdir(), "lasso-state-dir-"))
const database = (dir: string) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "lasso.db"), "")
}

test("a new install keeps its state in ~/.lasso/state", () => {
  const h = home()
  expect(stateDir(h)).toBe(join(h, ".lasso/state"))
})

test("an install whose database is still in ~/.lasso/next keeps running on it", () => {
  const h = home()
  database(join(h, ".lasso/next"))
  expect(stateDir(h)).toBe(join(h, ".lasso/next"))
  // An empty new folder does not take over from a database that exists.
  mkdirSync(join(h, ".lasso/state"))
  expect(stateDir(h)).toBe(join(h, ".lasso/next"))
})

test("once the database is in ~/.lasso/state, that is the state", () => {
  const h = home()
  database(join(h, ".lasso/state"))
  // What deploy/host/migrate-names.sh leaves: the earlier name, a link.
  symlinkSync("state", join(h, ".lasso/next"))
  expect(stateDir(h)).toBe(join(h, ".lasso/state"))
})

test("LASSO_STATE_DIR wins", () => {
  const h = home()
  database(join(h, ".lasso/next"))
  process.env.LASSO_STATE_DIR = "/somewhere/else"
  expect(stateDir(h)).toBe("/somewhere/else")
})
