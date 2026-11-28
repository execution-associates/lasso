import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type FetchExport, syncSkills } from "../src/skillsync.ts"

const b64 = (text: string) => Buffer.from(text).toString("base64")
const skill = (
  name: string,
  body: string,
  extra: Array<{ path: string; content_base64: string }> = [],
) => ({
  name,
  files: [{ path: "SKILL.md", content_base64: b64(body) }, ...extra],
})
const exists = (path: string) => Bun.file(path).exists()

test("granted skills are written, a revoked one is removed, the person's own is left alone", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-skills-"))
  const dir = join(folder, ".claude", "skills")
  await mkdir(join(dir, "mine"), { recursive: true })
  await writeFile(join(dir, "mine", "SKILL.md"), "the person's own")

  let current = {
    digest: "d1",
    skills: [
      skill("review", "review v1", [{ path: "refs/a.md", content_base64: b64("a") }]),
      skill("mine", "gate's version"),
      skill("pdf", "pdf"),
    ],
  }
  const asked: Array<string | null> = []
  const fetchExport: FetchExport = async (_agent, ifNoneMatch) => {
    asked.push(ifNoneMatch)
    return ifNoneMatch === current.digest ? { unchanged: true, digest: current.digest } : current
  }

  const first = await syncSkills(folder, "jess", fetchExport)
  expect(first).toMatchObject({ changed: true, written: ["review", "pdf"], skipped: ["mine"] })
  expect(await readFile(join(dir, "review", "refs", "a.md"), "utf8")).toBe("a")
  expect(await readFile(join(dir, "mine", "SKILL.md"), "utf8")).toBe("the person's own")

  expect((await syncSkills(folder, "jess", fetchExport)).changed).toBe(false)
  expect(asked).toEqual([null, "d1"])

  current = { digest: "d2", skills: [skill("review", "review v2")] }
  const third = await syncSkills(folder, "jess", fetchExport)
  expect(third).toMatchObject({ written: ["review"], removed: ["pdf"] })
  expect(await readFile(join(dir, "review", "SKILL.md"), "utf8")).toBe("review v2")
  expect(await exists(join(dir, "review", "refs", "a.md"))).toBe(false)
  expect(await exists(join(dir, "pdf", "SKILL.md"))).toBe(false)
  expect(await exists(join(dir, "mine", "SKILL.md"))).toBe(true)
})

test("a file that would leave its skill, a bad name and a skill with an error are not written", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-skills-"))
  const result = await syncSkills(folder, "jess", async () => ({
    digest: "d",
    skills: [
      skill("ok", "ok", [
        { path: "../../escaped.txt", content_base64: b64("x") },
        { path: "/etc/absolute", content_base64: b64("x") },
      ]),
      skill("../climb", "bad"),
      { name: "broken", error: "too large" },
    ],
  }))
  expect(result.written).toEqual(["ok"])
  expect(result.skipped).toEqual(["../climb", "broken"])
  expect(await exists(join(folder, ".claude", "escaped.txt"))).toBe(false)
  expect(await exists(join(folder, "escaped.txt"))).toBe(false)
  expect(await exists(join(folder, ".claude", "skills", "ok", "SKILL.md"))).toBe(true)
})

test("an agent gate does not know changes nothing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-skills-"))
  expect((await syncSkills(folder, "nobody", async () => undefined)).changed).toBe(false)
  expect(await exists(join(folder, ".claude"))).toBe(false)
})
