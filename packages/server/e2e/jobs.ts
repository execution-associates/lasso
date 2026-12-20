import assert from "node:assert/strict"
import type { System } from "./system.ts"

interface Run {
  id: string
  status: string
}

const code = `import { job } from "lasso/jobs"

export default job({
  async run() {
    console.log("2026-12-19T04:39:58Z indoor=72.08F")
    console.error("TypeError: failed to fetch")
    console.log("\\x1b[32mpassed\\x1b[0m")
  },
})
`

export async function run(s: System) {
  const { base, page } = s
  const description = "Prints a thermostat reading.\nShows errors and ANSI colours."
  await s.tool("create_job", { name: "coloured log", code, description })
  await page.goto(`${base}/jobs/coloured%20log`)
  await page.waitForSelector(".job-description p")
  assert.equal(
    await page.$eval(".job-description p", (p) => (p as HTMLElement).innerText),
    description,
  )
  await page.click(".job-description a")
  const field = 'textarea[aria-label="Description"]'
  await page.waitForSelector(field)
  assert.equal(await page.$eval(field, (area) => (area as HTMLTextAreaElement).value), description)
  const { run } = await s.tool<{ run: Run }>("run_job", { job: "coloured log" })
  const ended = await s.until(async () => {
    const got = (await s.tool<{ run: Run }>("get_run", { run: run.id })).run
    return got.status === "succeeded" || got.status === "failed" ? got : undefined
  }, "the run to end")
  assert.equal(ended.status, "succeeded")
  await page.goto(`${base}/runs/${run.id}`)
  const log = ".run-log .run-pre"
  await page.waitForSelector(`${log} span`)
  const shown = await page.$eval(log, (pre) => ({
    text: (pre as HTMLElement).innerText,
    spans: [...pre.querySelectorAll("span")].map((span) => [span.textContent, span.className]),
  }))
  // The log reads as printed, its escapes cut out, and its parts are coloured.
  assert.match(shown.text, /indoor=72\.08F\n/)
  assert.ok(!shown.text.includes("\x1b"))
  const kind = (text: string) => shown.spans.find(([one]) => one === text)?.[1] ?? ""
  assert.match(kind("2026-12-19T04:39:58Z"), /text-ansi-dim/)
  assert.match(kind("indoor"), /text-ansi-blue/)
  assert.match(kind("72.08F"), /text-ansi-yellow/)
  assert.match(kind("TypeError"), /text-ansi-red/)
  assert.match(kind("passed"), /text-ansi-green/)
}
