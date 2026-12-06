import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Terminal } from "@lasso/protocol"
import { pageLabel, servePage, servePageAnswer } from "../src/page-pane.ts"

const call = async <T>(): Promise<T> => {
  throw new Error("this machine's files are read from disk")
}
const terminal = (labels: Record<string, string>) => ({ address: "t9", labels }) as Terminal
const get = (one: Terminal | undefined, headers: Record<string, string> = {}, method = "GET") =>
  servePage(new Request("http://lasso/api/terminals/t9/page", { method, headers }), one, call)

test("a page pane's file is served as a sandboxed document with an ETag", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lasso-page-"))
  const path = join(dir, "page.html")
  writeFileSync(path, "<h1>hello</h1><script>parent.fetch('/api/fleet')</script>")
  const answer = await get(terminal({ [pageLabel]: path }))
  expect(answer.status).toBe(200)
  expect(answer.headers.get("content-type")).toContain("text/html")
  const policy = answer.headers.get("content-security-policy") ?? ""
  expect(policy).toContain("sandbox allow-scripts")
  // Never the page's own origin, lasso's: it would read lasso's cookies and API.
  expect(policy).not.toContain("allow-same-origin")
  expect(await answer.text()).toContain("<h1>hello</h1>")
  const tag = answer.headers.get("etag") ?? ""
  expect(tag).not.toBe("")
  expect((await get(terminal({ [pageLabel]: path }), { "if-none-match": tag })).status).toBe(304)
  expect((await get(terminal({ [pageLabel]: path }), {}, "HEAD")).headers.get("etag")).toBe(tag)
})

test("only a page pane's own file: no label, no terminal, no file is a 404", async () => {
  expect((await get(terminal({}))).status).toBe(404)
  expect((await get(undefined)).status).toBe(404)
  expect((await get(terminal({ [pageLabel]: "/nowhere/page.html" }))).status).toBe(404)
  expect((await get(terminal({ [pageLabel]: "/x" }), {}, "POST")).status).toBe(405)
})

test("a page's answer is one line beside the page, like a pane form's", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lasso-page-"))
  const path = join(dir, "page.html")
  writeFileSync(path, "<form></form>")
  const post = (body: string, one: Terminal | undefined = terminal({ [pageLabel]: path })) =>
    servePageAnswer(
      new Request("http://lasso/api/terminals/t9/page/answers", { method: "POST", body }),
      one,
      call,
      () => new Date("2026-12-06T00:00:00Z"),
    )
  expect((await post(JSON.stringify({ form: "pick", values: { color: "red" } }))).status).toBe(200)
  expect((await post(JSON.stringify({ values: { n: 2 } }))).status).toBe(200)
  expect((await post("not json")).status).toBe(400)
  expect((await post(JSON.stringify({ form: "x", values: [1] }))).status).toBe(400)
  expect((await post(JSON.stringify({ values: {} }), terminal({}))).status).toBe(404)
  const lines = readFileSync(join(dir, "answers.jsonl"), "utf8").trim().split("\n")
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    { form: "pick", values: { color: "red" }, at: "2026-12-06T00:00:00.000Z" },
    { form: "page", values: { n: 2 }, at: "2026-12-06T00:00:00.000Z" },
  ])
})
