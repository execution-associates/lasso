import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveTrusted } from "../src/trusted-folder.ts"

/** herdr-core's machine.exec, running the command here. */
const call = async <T>(_method: string, params: Record<string, unknown>) => {
  const ran = Bun.spawnSync(params.argv as Array<string>)
  return { code: ran.exitCode, stdout: ran.stdout.toString("base64") } as T
}

test("a launch trusts the folder its symlinked path resolves to", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "trust-")))
  try {
    mkdirSync(join(root, "real"))
    symlinkSync(join(root, "real"), join(root, "link"))
    const label = async (folder: string) => {
      const params = await resolveTrusted(call, { labels: { "throne.trusted": folder } })
      return (params.labels as Record<string, string>)["throne.trusted"]
    }
    expect(await label(join(root, "link"))).toBe(join(root, "real"))
    // One that cannot be resolved stays as written.
    expect(await label(join(root, "gone"))).toBe(join(root, "gone"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
