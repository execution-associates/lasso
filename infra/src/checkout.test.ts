import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { isbCommand, root } from "./checkout.ts"
import { BUN_VERSION } from "./stage.ts"

test("in a sandbox, exec's command gets the pinned toolchain and isb's flags stay", () => {
  expect(isbCommand(["up", "-d"], "/co", false)).toEqual(["isb", "up", "-d"])
  const run = '. "$0" && exec "$@"'
  const script = "/home/dev/throne/scripts/toolchain.sh"
  expect(isbCommand(["exec", "-t", "dev", "--", "bun", "install"], "/co", false)).toEqual([
    "isb",
    "exec",
    "-t",
    "dev",
    "--",
    "bash",
    "-c",
    run,
    script,
    "bun",
    "install",
  ])
})

test("in a cloud session, exec's command runs here, never in a login shell", () => {
  expect(isbCommand(["up", "-d"], "/co", true)).toBeUndefined()
  const run = '. "$0" && exec "$@"'
  expect(isbCommand(["exec", "dev", "--", "bash", "-lc", "a b"], "/co", true)).toEqual([
    "bash",
    "-c",
    run,
    "/co/scripts/toolchain.sh",
    "bash",
    "-c",
    "a b",
  ])
  expect(() => isbCommand(["ps"], "/co", true)).toThrow("no isb")
})

test("the host's pinned bun is package.json's", () => {
  const { packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  expect(packageManager).toBe(`bun@${BUN_VERSION}`)
})
