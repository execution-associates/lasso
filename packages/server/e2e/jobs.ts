import assert from "node:assert/strict"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { System } from "./system.ts"

interface Run {
  id: string
  n: number
  status: string
  trigger_kind: string
  started_at: number
  ended_at: number | null
  forked_from: string | null
  attempt: number
  retry_at: number | null
}

// A step a restart cuts off: its first try writes the script's process group
// and sleeps, so the test can signal that group as systemd's control-group
// stop does, together with lasso. Its second try (after the restart) answers.
const cutOff = `import { job } from "lasso/jobs"
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"

export default job({
  async run({ input, step }) {
    const dir = (input as { dir: string }).dir
    await step("before", () => {
      appendFileSync(dir + "/before", "x")
      return "kept"
    })
    const tries = await step("cut", async () => {
      appendFileSync(dir + "/cut", "x")
      const n = readFileSync(dir + "/cut", "utf8").length
      if (n === 1) {
        const stat = readFileSync("/proc/self/stat", "utf8")
        writeFileSync(dir + "/pgid", stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]!)
        await Bun.sleep(120_000)
      }
      return n
    })
    return { tries }
  },
})
`

// Fails its first two runs, then succeeds: settings.retries runs it again.
const flaky = `import { job } from "lasso/jobs"
import { appendFileSync, readFileSync } from "node:fs"

export default job({
  async run({ input }) {
    const dir = (input as { dir: string }).dir
    appendFileSync(dir + "/tries", "x")
    const n = readFileSync(dir + "/tries", "utf8").length
    if (n < 3) throw new Error("try " + n + " fails")
    return { n }
  },
})
`

const code = `import { job } from "lasso/jobs"

export default job({
  async run({ step }) {
    await step("window", { description: "Read the indoor temperature from the upstairs thermostat and record its timestamp" }, () => 72.08)
    await Promise.all([
      step("indoor", () => Bun.sleep(150)),
      step("outdoor", () => Bun.sleep(150)),
    ])
    await Promise.all([
      step("daily mean", () => Bun.sleep(150)),
      step("weekly mean", () => Bun.sleep(150)),
    ])
    await step("report", { description: "Publish the readings" }, () => true)
    console.log("2026-12-19T04:39:58Z indoor=72.08F")
    console.error("TypeError: failed to fetch")
    console.log("\\x1b[32mpassed\\x1b[0m")
  },
})
`

export async function run(s: System) {
  const { base, page } = s
  const description = "Prints a thermostat reading.\nShows errors and ANSI colours."
  // A legacy connector writes through the same listener as modern clients.
  const client = new Client({ name: "jobs-connector", version: "1" })
  const bundle = `// @bun\n${code}`
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base)))
    assert.ok((await client.listTools()).tools.some((tool) => tool.name === "create_job"))
    const created = await client.callTool({
      name: "create_job",
      arguments: { name: "coloured log", code: bundle, description },
    })
    assert.ok(!created.isError, JSON.stringify(created.content))
  } finally {
    await client.close()
  }
  // The rejected edit must leave the previous revision runnable below.
  await assert.rejects(
    s.tool("update_job", {
      job: "coloured log",
      code: `${bundle}\nexport const workflow = [{id:"read",description:"Read"}] as const`,
    }),
    /plain JavaScript/,
  )
  const saved = await s.tool<{ job: { revision: number; spec: { code: string } } }>("get_job", {
    job: "coloured log",
  })
  assert.equal(saved.job.revision, 1)
  assert.equal(saved.job.spec.code, bundle)
  await page.goto(`${base}/jobs/coloured%20log`)
  await page.waitForSelector(".job-description p")
  assert.equal(
    await page.$eval(".job-description p", (p) => (p as HTMLElement).innerText),
    description,
  )
  await page.waitForFunction(
    () => document.querySelectorAll(".job-shape .react-flow__edge-path").length === 5,
  )
  // It opens with the whole graph in view.
  await page.waitForSelector(".job-shape[data-ready]")
  await page.waitForFunction(() => {
    const room = document.querySelector(".job-shape .react-flow")!.getBoundingClientRect()
    return [...document.querySelectorAll(".job-node")].every((node) => {
      const box = node.getBoundingClientRect()
      return box.top >= room.top && box.bottom <= room.bottom && box.left >= room.left
    })
  })
  const positions = () =>
    page.$$eval(".job-node", (nodes) =>
      nodes.map((node) => {
        const { x, y, bottom, width } = node.getBoundingClientRect()
        return { x, y, bottom, width, text: (node as HTMLElement).innerText }
      }),
    )
  const script = await positions()
  assert.match(script[0]!.text, /record its timestamp/)
  assert.doesNotMatch(script[0]!.text, /window/)
  assert.ok(script.every((node, i) => !i || node.y > script[i - 1]!.bottom))
  await page.click(".job-shape .react-flow__controls-zoomout")
  await page.waitForFunction(
    (width) => document.querySelector(".job-node")!.getBoundingClientRect().width < width,
    {},
    script[0]!.width,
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
  await page.goto(`${base}/jobs/coloured%20log`)
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.job-node[data-status="succeeded"]').length === 6 &&
      document.querySelectorAll(".job-shape .react-flow__edge-path").length === 8,
  )
  const ran = await positions()
  assert.equal(ran[1]!.y, ran[2]!.y)
  assert.ok(ran[1]!.x + ran[1]!.width < ran[2]!.x)
  assert.ok(ran[0]!.bottom < ran[1]!.y && ran[2]!.bottom < ran[3]!.y)
  assert.equal(ran[3]!.y, ran[4]!.y)
  assert.ok(ran[4]!.bottom < ran[5]!.y)
  assert.match(ran[5]!.text, /Publish the readings.*succeeded · \d+ms/s)
  const recorded = await s.tool<{ steps: Array<{ step: string }> }>("get_run", { run: run.id })
  assert.ok(recorded.steps.some((step) => step.step === "window"))
  const captures = join(import.meta.dir, "../../../.dev/e2e")
  await page.screenshot({ path: `${captures}/job-shape.png` })
  const viewport = page.viewport()!
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }])
  await page.waitForFunction(() => matchMedia("(prefers-color-scheme: dark)").matches)
  assert.equal(await page.$(".job-shape .react-flow__attribution"), null)
  assert.equal(
    await page.$eval(
      ".job-shape .react-flow",
      (canvas) => getComputedStyle(canvas).backgroundColor,
    ),
    "rgba(0, 0, 0, 0)",
  )
  await page.setViewport({ width: 390, height: 844 })
  await page.waitForFunction(() => {
    const panel = document.querySelector(".job-shape")!.getBoundingClientRect()
    return (
      panel.width <= 390 &&
      [...document.querySelectorAll(".job-node")].every((node) => {
        const box = node.getBoundingClientRect()
        return (
          box.left >= panel.left && box.right <= panel.right && node.scrollWidth <= node.clientWidth
        )
      })
    )
  })
  await page.screenshot({ path: `${captures}/job-shape-mobile.png` })
  await page.setViewport(viewport)
  await page.emulateMediaFeatures([])
  await page.goto(`${base}/runs/${run.id}`)
  await page.waitForFunction(() =>
    document.querySelector(".run-timeline")?.textContent?.includes("Publish the readings"),
  )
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

  const loop = `import { job, type Workflow } from "lasso/jobs"
    export const workflow = [
      {id:"window", description:"Read pending notes", next:{"Ready":"send","Empty":"record"}},
      {id:"send", description:"Deliver a batch", next:{"More":"window","Done":"record"}},
      {id:"record", description:"Record delivery totals", step:"window"}
    ] satisfies Workflow
    export default job({ async run({ step }) {
      const notes = ["one", "two"]
      let sent = 0
      while (notes.length) { notes.shift(); sent++ }
      return step("window", () => sent)
    } })`
  await s.tool("create_job", { name: "batch", code: loop })
  await page.goto(`${base}/jobs/batch`)
  await page.waitForFunction(
    () => document.querySelectorAll(".job-shape .react-flow__edge-path").length === 4,
  )
  const { run: batch } = await s.tool<{ run: Run }>("run_job", { job: "batch" })
  const result = await s.until(async () => {
    const data = await s.tool<{ run: Run; steps: Array<{ step: string }>; output: number }>(
      "get_run",
      { run: batch.id },
    )
    return data.run.status === "succeeded" ? data : undefined
  }, "batch completion")
  assert.equal(result.output, 2)
  assert.deepEqual(
    result.steps.map((row) => row.step),
    ["window"],
  )
  await page.reload()
  await page.waitForSelector('.job-node[data-status="succeeded"]')
  await page.waitForFunction(() =>
    document.querySelector(".job-shape")?.textContent?.includes("More"),
  )
  const stages = await positions()
  assert.deepEqual(
    stages.slice(0, 2).map(({ text }) => text),
    ["Read pending notes", "Deliver a batch"],
  )
  assert.match(stages[2]!.text, /Record delivery totals.*succeeded/s)
  await page.screenshot({ path: `${captures}/job-workflow.png` })
  await page.setViewport({ width: 390, height: 844 })
  await page.waitForFunction(
    () => document.querySelector(".job-node")!.getBoundingClientRect().width < 300,
  )
  await page.screenshot({ path: `${captures}/job-workflow-mobile.png` })
  await page.setViewport(viewport)

  await restartKeepsRuns(s)
}

/**
 * A restart never fails a run: a part whose script is signalled with lasso
 * runs again when lasso starts, and a failed run's retry (settings.retries)
 * is kept through the restart and started after it.
 */
async function restartKeepsRuns(s: System) {
  const { base, page } = s
  const getRun = async (id: string) =>
    await s.tool<{ run: Run; output: unknown }>("get_run", { run: id })
  const cutDir = join(s.home, "cut")
  const flakyDir = join(s.home, "flaky")
  await mkdir(cutDir, { recursive: true })
  await mkdir(flakyDir, { recursive: true })
  await s.tool("create_job", { name: "cut off", code: cutOff })
  await s.tool("create_job", {
    name: "flaky",
    code: flaky,
    settings: { retries: 2, retry_backoff_seconds: 3 },
  })
  const { run: cut } = await s.tool<{ run: Run }>("run_job", {
    job: "cut off",
    input: { dir: cutDir },
  })
  const pgid = await s.until(
    async () => Number(await readFile(join(cutDir, "pgid"), "utf8").catch(() => "")) || undefined,
    "the cut-off step to start",
  )
  const { run: first } = await s.tool<{ run: Run }>("run_job", {
    job: "flaky",
    input: { dir: flakyDir },
  })
  const failed = await s.until(async () => {
    const got = (await getRun(first.id)).run
    // Its retry is planned just after it is marked failed.
    return got.status === "failed" && got.retry_at !== null ? got : undefined
  }, "the flaky job's first run to fail, its retry due")
  assert.equal(failed.attempt, 1)
  assert.ok(failed.retry_at !== null, "a failed run with retries left is due to run again")
  // systemd's default stop: the script's group and lasso signalled at once.
  const stopping = Date.now()
  process.kill(-pgid, "SIGTERM")
  await s.restart()

  const resumed = await s.until(async () => {
    const got = await getRun(cut.id)
    return got.run.ended_at === null ? undefined : got
  }, "the cut-off run to end after the restart")
  assert.equal(resumed.run.status, "succeeded")
  assert.deepEqual(resumed.output, { tries: 2 })
  // The step that finished before the restart was answered, not run again.
  assert.equal(await readFile(join(cutDir, "before"), "utf8"), "x")

  const chain = await s.until(async () => {
    const runs = (await s.tool<{ runs: Run[] }>("list_runs", { job: "flaky" })).runs
    return runs.some((one) => one.status === "succeeded") ? runs : undefined
  }, "the flaky job to succeed on its third try")
  const [third, second, firstAgain] = chain
  assert.equal(chain.length, 3)
  assert.deepEqual(
    [firstAgain!.status, second!.status, third!.status],
    ["failed", "failed", "succeeded"],
  )
  assert.deepEqual([firstAgain!.attempt, second!.attempt, third!.attempt], [1, 2, 3])
  assert.equal(second!.trigger_kind, "retry")
  assert.equal(second!.forked_from, first.id)
  assert.equal(third!.forked_from, second!.id)
  assert.equal(firstAgain!.retry_at, null)
  assert.equal(third!.retry_at, null)
  // Due while lasso was stopping: the retry was kept, and started after it.
  assert.ok(second!.started_at > stopping, "the first retry started after the restart")

  await page.goto(`${base}/runs/${third!.id}`)
  await page.waitForFunction(() => document.body.innerText.includes("try 3 of 3"))
  await page.goto(`${base}/jobs/flaky`)
  await page.waitForFunction(() =>
    document.body.innerText.includes("2 retries, the first after 3s"),
  )
  // "Don't retry" on a failed run due to run again drops its retry for good.
  const doomedDir = join(s.home, "doomed")
  await mkdir(doomedDir, { recursive: true })
  await s.tool("create_job", {
    name: "doomed",
    code: flaky,
    settings: { retries: 3, retry_backoff_seconds: 6 },
  })
  const { run: doomed } = await s.tool<{ run: Run }>("run_job", {
    job: "doomed",
    input: { dir: doomedDir },
  })
  await s.until(async () => {
    const got = (await getRun(doomed.id)).run
    return got.status === "failed" && got.retry_at !== null
  }, "the doomed run to fail, its retry due")
  await page.goto(`${base}/runs/${doomed.id}`)
  await page.waitForFunction(() => document.body.innerText.includes("runs again by itself"))
  await page.click(".run-drop-retry")
  await s.until(
    async () => (await getRun(doomed.id)).run.retry_at === null,
    "the retry to be dropped",
  )
  // Past when it was due: the workflow woke, found it dropped, started nothing.
  await Bun.sleep(8000)
  const after = (await s.tool<{ runs: Run[] }>("list_runs", { job: "doomed" })).runs
  assert.equal(after.length, 1)

  await jobUi(s)
}

const greeter = `import { job } from "lasso/jobs"

export default job({
  async run({ input }) {
    const { name } = (input ?? {}) as { name?: string }
    return { greeting: "Hello " + (name ?? "nobody") }
  },
})
`

// A job's own UI: a json-render spec, made over MCP, drawn in its UI tab, its
// form's state the run's input and the run's output back in the tab; then an
// HTML document in its sandboxed frame, running the job through window.lasso.job.
async function jobUi(s: System) {
  const { base, page } = s
  const captures = join(import.meta.dir, "../../../.dev/e2e")
  await page.setViewport({ width: 1280, height: 900 })
  const spec = {
    root: "main",
    state: { form: { name: "Ada" } },
    elements: {
      main: { type: "Stack", props: {}, children: ["name", "go", "greeting"] },
      name: { type: "Input", props: { label: "Name", value: { $bindState: "/form/name" } } },
      go: {
        type: "Button",
        props: { label: "Greet" },
        on: { press: { action: "run", params: { input: { $state: "/form" } } } },
      },
      greeting: {
        type: "Stat",
        props: { label: "Greeting", value: { $state: "/output/greeting" } },
        visible: { $state: "/output" },
      },
    },
  }
  await assert.rejects(
    s.tool("create_job", {
      name: "greeter",
      code: greeter,
      ui: {
        spec: { ...spec, elements: { ...spec.elements, main: { type: "Carousel", props: {} } } },
      },
    }),
    /Carousel.*is no component/,
  )
  await s.tool("create_job", { name: "greeter", code: greeter, ui: { spec } })
  await page.goto(`${base}/jobs/greeter/ui`)
  const field = 'input[aria-label="Name"]'
  await page.waitForSelector(field)
  await page.click(field, { count: 3 })
  await page.type(field, "Grace")
  await page.click(".job-ui-button")
  const { runs } = await s.until(async () => {
    const got = await s.tool<{ runs: Run[] }>("list_runs", { job: "greeter" })
    return got.runs[0]?.status === "succeeded" ? got : undefined
  }, "the UI's run")
  const ran = await s.tool<{ input: unknown }>("get_run", { run: runs[0]!.id })
  assert.deepEqual(ran.input, { name: "Grace" })
  await page.waitForFunction(
    () => document.querySelector(".job-ui-stat")?.textContent?.includes("Hello Grace"),
    { timeout: 15_000 },
  )
  await page.screenshot({ path: `${captures}/job-ui.png` })
  // An hour's bar says what ran in it.
  await page.goto(`${base}/jobs/greeter/runs`)
  await page.waitForSelector(".runs-hour:last-child button")
  await page.hover(".runs-hour:last-child button")
  await page.waitForFunction(() =>
    document
      .querySelector(".runs-hour:last-child .runs-hour-tip")
      ?.textContent?.includes("1 run · 1 ok"),
  )
  // The Code tab has the UI beside the script, in its own editor.
  await page.goto(`${base}/jobs/greeter/code`)
  await page.waitForSelector(".code-files button")
  await page.$$eval(".code-files button", (buttons) =>
    (buttons as HTMLElement[]).find((one) => one.textContent === "UI")!.click(),
  )
  await page.waitForFunction(() =>
    document.querySelector(".job-ui-editor .cm-content")?.textContent?.includes('"Greet"'),
  )

  const html = `<!doctype html><title>Greeter</title>
<button id="go">Greet from HTML</button><output id="out"></output>
<script>
  lasso.job.on((data) => { document.getElementById("out").textContent = data.output?.greeting ?? "" })
  document.getElementById("go").onclick = () => lasso.job.run({ name: "HTML" })
</script>`
  await s.tool("update_job", { job: "greeter", ui: { html } })
  await page.goto(`${base}/jobs/greeter/ui`)
  const frame = await s.until(async () => {
    const one = page.frames().find((f) => f.url().includes("/api/jobs/greeter/ui"))
    return one && (await one.$("#go")) ? one : undefined
  }, "the UI's frame")
  // Sandboxed: an opaque origin, so lasso's API is out of its reach.
  assert.equal(await frame.evaluate(() => window.origin), "null")
  // An opaque origin carries no session: lasso's API refuses the frame.
  assert.equal(
    await frame.evaluate(() =>
      fetch("/api/jobs").then(
        (response) => (response.ok ? "read" : "refused"),
        () => "refused",
      ),
    ),
    "refused",
  )
  await frame.waitForFunction(() => document.getElementById("out")?.textContent === "Hello Grace")
  await frame.click("#go")
  await s.until(async () => {
    const got = await s.tool<{ runs: Run[] }>("list_runs", { job: "greeter" })
    return got.runs.length === 2 && got.runs[0]!.status === "succeeded" ? got : undefined
  }, "the frame's run")
  await frame.waitForFunction(() => document.getElementById("out")?.textContent === "Hello HTML", {
    timeout: 15_000,
  })
  const removed = await s.tool<{ job: { spec: { ui?: unknown } } }>("update_job", {
    job: "greeter",
    ui: null,
  })
  assert.equal(removed.job.spec.ui, undefined)
  // Run now asks for the input, and the run's way back is the tab it left.
  await page.goto(`${base}/jobs/greeter/runs`)
  await page.waitForSelector(".job-run-now")
  await page.click(".job-run-now")
  const input = ".job-run-dialog textarea"
  await page.waitForSelector(input)
  await page.type(input, '{"name": "Ada"}')
  await page.click(".job-run-submit")
  await page.waitForSelector(".run-page")
  const asked = await s.until(async () => {
    const got = await s.tool<{ runs: Run[] }>("list_runs", { job: "greeter" })
    return got.runs.length === 3 ? got.runs[0] : undefined
  }, "the asked-for run")
  assert.deepEqual((await s.tool<{ input: unknown }>("get_run", { run: asked.id })).input, {
    name: "Ada",
  })
  const way = '.run-page a[href="/jobs/greeter/runs"]'
  await page.waitForSelector(way)
  await page.click(way)
  await page.waitForSelector(".job-page")
  assert.equal(new URL(page.url()).pathname, "/jobs/greeter/runs")
}
