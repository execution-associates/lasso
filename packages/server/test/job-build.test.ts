// A job's folder as throne installs it: npm has packages named like Node's own
// modules, and none of them may be fetched for a script that means the module.
import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildRevision, dependenciesOf } from "../src/jobs/build.ts"

const root = mkdtempSync(join(tmpdir(), "throne-build-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const code = `import { readFileSync } from "fs"
import path from "path"
import { createHash } from "node:crypto"
import { job } from "throne/jobs"
export default job({ run: () => [readFileSync, path, createHash].length })
`

test("a script's built-in modules are not installed from npm", async () => {
  const dir = join(root, "r1")
  const built = await buildRevision(dir, { code })
  expect(built).toMatchObject({ ok: true, resolved: {} })
  expect(existsSync(join(dir, "node_modules", "fs"))).toBe(false)
  expect(existsSync(join(dir, "node_modules", "path"))).toBe(false)
  // And it builds again from the lock it wrote.
  expect(await buildRevision(dir, { code }, built.lock)).toMatchObject({ ok: true })
})

test("a revision locked with such packages keeps them, so its lock still matches", () => {
  expect(dependenciesOf({ code }, `"dependencies": { "fs": "latest", "path": "latest" }`)).toEqual({
    fs: "latest",
    path: "latest",
  })
  expect(dependenciesOf({ code })).toEqual({})
})
