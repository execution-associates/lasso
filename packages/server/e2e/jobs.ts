import assert from "node:assert/strict"
import { createHmac, randomBytes } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { chooseMenu, type System } from "./system.ts"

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
// stop does, together with throne. Its second try (after the restart) answers.
const cutOff = `import { job } from "throne/jobs"
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"

export default job({
  async run({ input, step, map }) {
    const dir = (input as { dir: string }).dir
    await step("before", () => {
      appendFileSync(dir + "/before", "x")
      return "kept"
    })
    // Side by side under the same names, the last written first to finish.
    const waits = await step("list", () => [120, 60, 5])
    const branches = await map(waits, async (ms, i) => {
      const loaded = await step("load", () => Bun.sleep(ms).then(() => i))
      return await step("save", () => loaded * 10)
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
    return { tries, branches }
  },
})
`

// Fails its first two runs, then succeeds: settings.retries runs it again.
const flaky = `import { job } from "throne/jobs"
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

const code = `import { job } from "throne/jobs"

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
  // The sidebar's New… menu starts a job.
  await page.goto(`${base}/jobs`)
  await chooseMenu(page, ".rail-foot .new-menu", "New job")
  await page.waitForFunction(() => location.pathname === "/jobs/new")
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

  const loop = `import { job, type Workflow } from "throne/jobs"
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
 * A restart never fails a run: a part whose script is signalled with throne
 * runs again when throne starts, and a failed run's retry (settings.retries)
 * is kept through the restart and started after it.
 */
async function restartKeepsRuns(s: System) {
  const { base, page } = s
  const getRun = async (id: string) =>
    await s.tool<{ run: Run; output: unknown }>("get_run", { run: id })
  // A service, with a page of its own and data to keep.
  const greet = `import { existsSync, readFileSync, writeFileSync } from "node:fs"
const kept = process.env.STATE_DIR + "/starts"
writeFileSync(kept, (existsSync(kept) ? readFileSync(kept, "utf8") : "") + "x")
export default { fetch: () => Response.json({ pid: process.pid, starts: readFileSync(kept, "utf8") }) }
`
  type Up = { job: { service: { state: string; port: number } } }
  const up = (
    await s.tool<Up>("create_job", { name: "greet", code: greet, service: { port: "auto" } })
  ).job.service
  assert.equal(up.state, "healthy")
  const greeted = async () =>
    (await (await fetch(`http://127.0.0.1:${up.port}/healthz`)).json()) as {
      pid: number
      starts: string
    }
  const before = await greeted()
  await page.goto(`${base}/jobs`)
  await page.waitForFunction(() => document.querySelector('a[aria-label^="greet: up "]') !== null)
  await page.goto(`${base}/jobs/greet`)
  await page.waitForSelector(".job-restart")
  await page.click(".job-restart")
  const pressed = await s.until(async () => {
    const now = await greeted().catch(() => undefined)
    return now && now.pid !== before.pid ? now : undefined
  }, "the service to restart from its page")
  assert.equal(pressed.starts, "xx")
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
  // systemd's default stop: the script's group and throne signalled at once.
  const stopping = Date.now()
  process.kill(-pgid, "SIGTERM")
  await s.restart()

  const again = await s.until(async () => {
    const now = await greeted().catch(() => undefined)
    return now && now.pid !== pressed.pid ? now : undefined
  }, "the service to be back after the restart, at its port")
  assert.equal(again.starts, "xxx")
  assert.throws(() => process.kill(pressed.pid, 0), "the one before the restart is gone")

  const resumed = await s.until(async () => {
    const got = await getRun(cut.id)
    return got.run.ended_at === null ? undefined : got
  }, "the cut-off run to end after the restart")
  assert.equal(resumed.run.status, "succeeded")
  assert.deepEqual(resumed.output, { tries: 2, branches: [0, 10, 20] })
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
  // Due while throne was stopping: the retry was kept, and started after it.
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

const greeter = `import { job } from "throne/jobs"

export default job({
  async run({ input }) {
    const { name } = (input ?? {}) as { name?: string }
    return { greeting: "Hello " + (name ?? "nobody") }
  },
})
`

// A job's own UI: a json-render spec, made over MCP, drawn in its UI tab, its
// form's state the run's input and the run's output back in the tab; then an
// HTML document in its sandboxed frame, running the job through window.throne.job.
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
  await s.tool("create_job", {
    name: "greeter",
    code: greeter,
    files: { "lib/words.ts": 'export const words = ["Hello"]\n', "notes.md": "# Greeter\n" },
    ui: { spec },
  })
  // A job with a UI opens on it from its card.
  await page.goto(`${base}/jobs`)
  await page.waitForSelector('.job-card[aria-label^="greeter:"]')
  await page.click('.job-card[aria-label^="greeter:"]')
  await page.waitForFunction(() => location.pathname === "/jobs/greeter/ui")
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
  const tip = ".runs-hour:last-child .runs-hour-tip"
  await page.waitForSelector(tip, { hidden: true })
  await page.hover(".runs-hour:last-child button")
  await page.waitForSelector(tip, { visible: true })
  assert.match(await page.$eval(tip, (el) => el.textContent ?? ""), /1 run · 1 ok/)
  // The Code tab has the UI beside the script, in its own editor.
  await page.goto(`${base}/jobs/greeter/code`)
  await page.waitForSelector(".code-files button")
  await page.$$eval(".code-files button", (buttons) =>
    (buttons as HTMLElement[]).find((one) => one.textContent === "UI")!.click(),
  )
  await page.waitForFunction(() =>
    document.querySelector(".job-ui-editor .cm-content")?.textContent?.includes('"Greet"'),
  )
  // And each file beside main.ts, which a save changes alone.
  const openFile = (path: string) =>
    page.$$eval(
      ".code-files button",
      (buttons, title) => (buttons as HTMLElement[]).find((one) => one.title === title)!.click(),
      path,
    )
  assert.deepEqual(
    await page.$$eval(".code-files button", (buttons) => buttons.map((one) => one.textContent)),
    ["main.ts", "notes.md", "lib/words.ts", "UI"],
  )
  await openFile("lib/words.ts")
  const words = '.job-editor .cm-content[aria-label="lib/words.ts"]'
  await page.waitForFunction(
    (selector) => document.querySelector(selector)?.textContent?.includes('["Hello"]'),
    {},
    words,
  )
  await page.screenshot({ path: `${captures}/job-files.png` })
  await page.click(words)
  await page.keyboard.type("// said first\n")
  // An edit waits in the draft while another file is open, even one left at
  // once: typed and switched away from before the page does anything else.
  await page.evaluate(async () => {
    document.execCommand("insertText", false, "// and last")
    await Promise.resolve()
    ;[...document.querySelectorAll<HTMLElement>(".code-files button")]
      .find((one) => one.title === "notes.md")!
      .click()
  })
  await page.waitForSelector('.job-editor .cm-content[aria-label="notes.md"]')
  await page.click(".code-save")
  const saved = await s.until(async () => {
    const { job } = await s.tool<{
      job: { spec: { code: string; files: Record<string, string> } }
    }>("get_job", { job: "greeter" })
    return job.spec.files["lib/words.ts"]?.includes("// said first") ? job.spec : undefined
  }, "the saved file")
  assert.match(saved.files["lib/words.ts"]!, /\/\/ and last/)
  assert.equal(saved.code, greeter)
  assert.equal(saved.files["notes.md"], "# Greeter\n")

  const html = `<!doctype html><title>Greeter</title>
<button id="go">Greet from HTML</button><output id="out"></output>
<script>
  throne.job.on((data) => { document.getElementById("out").textContent = data.output?.greeting ?? "" })
  document.getElementById("go").onclick = () => throne.job.run({ name: "HTML" })
</script>`
  await s.tool("update_job", { job: "greeter", ui: { html } })
  await page.goto(`${base}/jobs/greeter/ui`)
  const frame = await s.until(async () => {
    const one = page.frames().find((f) => f.url().includes("/api/jobs/greeter/ui"))
    return one && (await one.$("#go")) ? one : undefined
  }, "the UI's frame")
  // Sandboxed: an opaque origin, so throne's API is out of its reach.
  assert.equal(await frame.evaluate(() => window.origin), "null")
  // An opaque origin carries no session: throne's API refuses the frame.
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

  await webhooks(s)
}

interface Made {
  trigger: { id: string; auth: string }
  webhook: { path: string; key: string; auth: string }
}

// A job's webhooks, as their callers send to them over HTTP: a bearer key, a
// Standard Webhooks signature and GitHub's each start a run and answer
// 202 {run_id}; a bad or stale signature is refused, a replay too, an
// oversize body and a flood. Then the trigger's card: its kind picked and a
// test sent through the server, its run listed under it.
async function webhooks(s: System) {
  const { base, page } = s
  const captures = join(import.meta.dir, "../../../.dev/e2e")
  await s.tool("create_job", { name: "hooked", code: greeter })
  const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
    fetch(new URL(path, base), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    })
  const started = async (answer: Response, input: unknown) => {
    const text = await answer.text()
    assert.equal(answer.status, 202, text)
    const { run_id } = JSON.parse(text) as { run_id: string }
    assert.match(run_id, /^run_/)
    const ran = await s.tool<{ run: Run & { trigger_id: string }; input: unknown }>("get_run", {
      run: run_id,
    })
    assert.equal(ran.run.trigger_kind, "webhook")
    assert.deepEqual(ran.input, input)
    return ran.run
  }
  const refused = async (answer: Response, status: number, why: RegExp) => {
    const text = await answer.text()
    assert.equal(answer.status, status, text)
    assert.match(text, why)
  }

  // Bearer: today's key.
  const bearer = await s.tool<Made>("add_trigger", { job: "hooked", kind: "webhook" })
  assert.equal(bearer.webhook.auth, "bearer")
  const path = bearer.webhook.path
  const byKey = await started(
    await post(path, JSON.stringify({ name: "Key" }), {
      authorization: `Bearer ${bearer.webhook.key}`,
    }),
    { name: "Key" },
  )
  assert.equal(byKey.trigger_id, bearer.trigger.id)
  await refused(await post(path, "{}", { authorization: "Bearer jwh_wrong" }), 401, /Bearer/)
  await refused(await post(path, "{}"), 401, /Bearer/)
  await refused(await post("/hooks/jobs/trg_0000000000000000", "{}"), 404, /no such webhook/)
  // Over 1 MiB, by its length or, sent in chunks with none, as it is read.
  const big = "x".repeat((1 << 20) + 1)
  await refused(
    await post(path, big, { authorization: `Bearer ${bearer.webhook.key}` }),
    413,
    /at most/,
  )
  const chunks = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 20; i++) controller.enqueue(new Uint8Array(64 * 1024).fill(120))
      controller.close()
    },
  })
  await refused(
    await post(path, chunks, { authorization: `Bearer ${bearer.webhook.key}` }),
    413,
    /at most/,
  )

  // Standard Webhooks: the same trigger given the kind gets a whsec_ secret; its bearer key stops.
  const standard = await s.tool<Made>("update_trigger", {
    trigger: bearer.trigger.id,
    auth: "standard",
  })
  assert.equal(standard.trigger.auth, "standard")
  assert.match(standard.webhook.key, /^whsec_[A-Za-z0-9+/]+=*$/)
  await refused(
    await post(path, "{}", { authorization: `Bearer ${bearer.webhook.key}` }),
    401,
    /webhook-id/,
  )
  const secret = Buffer.from(standard.webhook.key.slice(6), "base64")
  const signed = (body: string, id: string, at = Math.floor(Date.now() / 1000), key = secret) => ({
    "webhook-id": id,
    "webhook-timestamp": String(at),
    "webhook-signature": `v1,${createHmac("sha256", randomBytes(32)).update("x").digest("base64")} v1,${createHmac("sha256", key).update(`${id}.${at}.${body}`).digest("base64")}`,
  })
  const event = JSON.stringify({ name: "Standard" })
  await started(await post(path, event, signed(event, "msg_e2e_1")), { name: "Standard" })
  await refused(await post(path, event, signed(event, "msg_e2e_1")), 409, /replay/)
  await refused(
    await post(path, event, signed(event, "msg_e2e_2", undefined, randomBytes(32))),
    401,
    /signature/,
  )
  await refused(
    await post(path, event, signed(event, "msg_e2e_3", Math.floor(Date.now() / 1000) - 600)),
    401,
    /five minutes/,
  )
  // The body is signed: another body under the same headers is refused.
  await refused(
    await post(path, '{"name":"Mallory"}', signed(event, "msg_e2e_4")),
    401,
    /signature/,
  )

  // GitHub: X-Hub-Signature-256 over the body, X-GitHub-Delivery once.
  const github = await s.tool<Made>("add_trigger", {
    job: "hooked",
    kind: "webhook",
    auth: "github",
  })
  assert.equal(github.trigger.auth, "github")
  const hub = (body: string, delivery: string, key = github.webhook.key) => ({
    "x-github-event": "push",
    "x-github-delivery": delivery,
    "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(body).digest("hex")}`,
  })
  const push = JSON.stringify({ name: "GitHub", ref: "refs/heads/main" })
  await started(await post(github.webhook.path, push, hub(push, "d-1")), {
    name: "GitHub",
    ref: "refs/heads/main",
  })
  await refused(await post(github.webhook.path, push, hub(push, "d-1")), 409, /replay/)
  await refused(
    await post(github.webhook.path, push, hub(push, "d-2", "wrong")),
    401,
    /does not match/,
  )
  await refused(await post(github.webhook.path, push), 401, /X-Hub-Signature-256/)

  // A flood: past its burst, a trigger answers 429 with when to come back.
  const flooded = await s.tool<Made>("add_trigger", { job: "hooked", kind: "webhook" })
  const answers = []
  for (let i = 0; i < 25; i++) answers.push(await post(flooded.webhook.path, "{}"))
  const limited = answers.filter((one) => one.status === 429)
  assert.ok(limited.length >= 4, answers.map((one) => one.status).join(" "))
  assert.ok(Number(limited[0]!.headers.get("retry-after")) >= 1)
  assert.ok(answers.slice(0, 20).every((one) => one.status === 401))
  await s.tool("remove_trigger", { trigger: flooded.trigger.id })

  // The card: its address, its kind picked, a test sent through the server.
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(`${base}/jobs/hooked/triggers`)
  await page.waitForSelector(".webhook-card")
  const card = async () => {
    for (const one of await page.$$(".job-trigger")) {
      if (await one.evaluate((node, id) => node.textContent!.includes(id), github.trigger.id))
        return one
    }
    throw new Error("no card for the GitHub webhook")
  }
  assert.match(
    await (await card()).$eval(".webhook-url", (node) => node.textContent!),
    new RegExp(`POST .*/hooks/jobs/${github.trigger.id}$`),
  )
  const before = (await s.tool<{ runs: Run[] }>("list_runs", { job: "hooked" })).runs.length
  await (await card()).$eval(".webhook-test", (button) => (button as HTMLButtonElement).click())
  await page.waitForFunction(() =>
    document.querySelector(".webhook-tested")?.textContent?.startsWith("202 · started run"),
  )
  const tested = (
    await s.tool<{ runs: Array<Run & { trigger_id: string }> }>("list_runs", {
      job: "hooked",
    })
  ).runs
  assert.equal(tested.length, before + 1)
  assert.equal(tested[0]!.trigger_id, github.trigger.id)
  assert.deepEqual(
    Object.keys((await s.tool<{ input: object }>("get_run", { run: tested[0]!.id })).input),
    ["test", "sent_at"],
  )
  // Its run is listed on its card.
  await page.waitForFunction(
    (n) =>
      [...document.querySelectorAll(".job-trigger")].some((node) =>
        node.querySelector(".webhook-runs")?.textContent?.includes(`#${n}`),
      ),
    {},
    tested[0]!.n,
  )
  // Picking Standard Webhooks on the card gives it a secret, shown once, and the test send signs with it.
  await (
    await card()
  ).$$eval(".webhook-auth .seg-item", (items) =>
    (items as HTMLElement[]).find((one) => one.textContent === "Standard Webhooks")!.click(),
  )
  await page.waitForFunction(() =>
    document.querySelector(".webhook-key")?.textContent?.includes("signing secret"),
  )
  const shown = await page.$eval(".webhook-key code", (node) => node.textContent!)
  assert.match(shown, /^whsec_/)
  const { job } = await s.tool<{ job: { triggers: Array<{ id: string; auth: string }> } }>(
    "get_job",
    { job: "hooked" },
  )
  assert.equal(job.triggers.find((one) => one.id === github.trigger.id)!.auth, "standard")
  await (await card()).$eval(".webhook-test", (button) => (button as HTMLButtonElement).click())
  await page.waitForFunction(() =>
    document.querySelector(".webhook-tested")?.textContent?.startsWith("202 · started run"),
  )
  // A caller with the secret the card showed is let in.
  const later = JSON.stringify({ name: "Card" })
  await started(
    await post(
      github.webhook.path,
      later,
      signed(later, "msg_e2e_card", undefined, Buffer.from(shown.slice(6), "base64")),
    ),
    { name: "Card" },
  )
  await (await card()).screenshot({ path: `${captures}/job-webhook-card.png` })
  await page.screenshot({ path: `${captures}/job-webhooks.png` })
}
