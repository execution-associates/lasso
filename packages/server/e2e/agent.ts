import assert from "node:assert/strict"
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { expect } from "bun:test"
import { mcpHeaders, modernParams, type Parked } from "@throne/protocol"
import type { AgentAskView } from "../src/agent-asks.ts"
import {
  askEvent,
  askEvents,
  chooseMenu,
  installCli,
  installThrone,
  throne,
  type System,
} from "./system.ts"

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  const { page, base } = s
  const shown = (text: string) =>
    page.waitForFunction((needle) => document.body.innerText.includes(needle), {}, text)
  async function press(selector: string) {
    await page.waitForSelector(selector, { visible: true })
    await page.focus(selector)
    await page.keyboard.press("Enter")
  }
  async function send(text: string) {
    await page.waitForSelector("textarea[data-chat-draft]", { visible: true })
    await page.type("textarea[data-chat-draft]", text)
    await press(".compose-send:not([disabled])")
  }

  // Discover and enumerate the real action table before calling it, without a session.
  for (const method of ["server/discover", "tools/list"]) {
    const params = modernParams({}, { name: "throne-e2e", version: "1" })
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: mcpHeaders(method, params),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.has("Mcp-Session-Id"), false)
    const { result } = await response.json()
    if (method === "server/discover") assert.deepEqual(result.supportedVersions, ["2026-07-28"])
    else expect(result.tools).toContainEqual(expect.objectContaining({ name: "create_job" }))
  }
  // A job that starts on every change of an agent's ask, and answers what it was given.
  await s.tool("create_job", {
    name: "ask watcher",
    code: `import { job } from "throne/jobs"\nexport default job({ async run({ input }) { return input } })\n`,
  })
  await s.tool("add_trigger", {
    job: "ask watcher",
    kind: "event",
    config: { event: "ask_changed", match: { source: "agent" } },
  })

  await page.goto(`${base}/agents`)
  await press('button[aria-label="New agent"]')
  // The dialog focuses the prompt as its defaults arrive. A separate focus
  // and Enter can send Enter to the prompt instead of selecting Scratch.
  const create = 'form[aria-label="New agent"] button[type="submit"]:not([disabled])'
  await page.waitForSelector(create, { visible: true })
  await page.click('xpath///button[contains(@class,"creator-kind") and contains(.,"Scratch")]')
  await page.waitForSelector(
    'xpath///button[contains(@class,"creator-kind-on") and contains(.,"Scratch")]',
  )
  await page.type('textarea[aria-label="Prompt (optional)"]', "Survey the harbor")
  await page.click(create)
  await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
  await shown("Echo Survey the harbor")
  const address = new URL(page.url()).pathname.split("/")[2]!
  assert.match(address, /^t[0-9a-z]+$/)
  await send("Report the weather")
  await shown("Echo Report the weather")

  // What another mod draws at Claude Code's prompt, as the throne mod mirrors it, stands
  // by the Chat's composer: its picture and its words, gone when the mod puts it away.
  const [registered] = await readdir(`${s.home}/.claude/sessions`)
  const petOwner = JSON.parse(
    await readFile(`${s.home}/.claude/sessions/${registered}`, "utf8"),
  ) as { sessionId: string }
  const pet = (tree: unknown) =>
    s.api("mod-panes", {
      session: petOwner.sessionId,
      plugin: "pet",
      requestId: "prompt:BesidePrompt",
      title: "pet",
      slot: "prompt",
      tree,
    })
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
  await pet({
    type: "Box",
    props: { alignItems: "center" },
    children: [
      { type: "Text", props: {}, children: ["Pebble is watching"] },
      {
        type: "Image",
        props: { key: "clip", source: { png }, columns: 8, rows: 4, alt: "Pebble" },
      },
    ],
  })
  await shown("Pebble is watching")
  await page.waitForFunction(() => {
    const picture = document.querySelector<HTMLImageElement>('.prompt-slots img[alt="Pebble"]')
    return picture !== null && picture.naturalWidth > 0 && picture.clientHeight > 0
  })
  // Its animation plays there: each picture the mod swaps in, in the same image.
  const next =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
  const mirrored = await s.api<{ watched: boolean }>("mod-frames", {
    session: petOwner.sessionId,
    plugin: "pet",
    requestId: "prompt:BesidePrompt",
    key: "clip",
    png: next,
  })
  assert.equal(mirrored.watched, true)
  await page.waitForFunction(
    (png) => document.querySelector<HTMLImageElement>(".prompt-slots img")?.src.endsWith(png),
    {},
    next,
  )
  // The composer offers the session's own commands, a plugin's among them.
  await s.api("mod-commands", {
    session: petOwner.sessionId,
    commands: [{ name: "pet", description: "Pick a companion", source: "plugin" }],
  })
  await page.type("textarea[data-chat-draft]", "/pe")
  await page.waitForSelector('xpath///button[@role="option" and contains(.,"/pet")]')
  await page.click('xpath///button[@role="option" and contains(.,"/pet")]')
  await page.type("textarea[data-chat-draft]", "list")
  await press(".compose-send:not([disabled])")
  // Its whole answer is in sight, and the reply before it is not folded away.
  await shown("2  Fern")
  await shown("Echo Report the weather")
  assert.equal((await page.$$(".chat-command")).length, 2)
  assert.equal(await page.$(".chat-rollup"), null)
  await pet(null)
  await page.waitForFunction(() => !document.body.innerText.includes("Pebble is watching"))

  // The link a tool gives is at the public host name, and its path is this agent's page.
  const publicName = (value: string) =>
    s.api("server-settings/access", { settings: { THRONE_PUBLIC_HOSTNAME: value } }, "PUT")
  await publicName("throne.example.test")
  const { url } = await s.tool<{ url: string }>("get_agent", { agent: address })
  assert.equal(url, `https://throne.example.test/agent/${address}`)
  await page.goto(`${base}/agents`)
  await page.goto(base + new URL(url).pathname)
  await shown("Echo Report the weather")
  await publicName("")

  // The folded sidebar reaches an agent and a place through its icons' menus:
  // under the pointer, and from the keyboard.
  await page.goto(`${base}/now`)
  await press(".rail-toggle")
  await page.waitForSelector(".rail-strip")
  await page.hover('.strip-menu[data-section="agents"]')
  const row = await page.waitForSelector(`.menu a[href="/agent/${address}"]`, { visible: true })
  await row!.click()
  await page.waitForFunction((at) => location.pathname === at, {}, `/agent/${address}`)
  await page.focus('.strip-menu[data-section="places"]')
  await page.keyboard.press("Enter")
  await page.waitForSelector('.menu a[href="/library"][data-highlighted]', { visible: true })
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => location.pathname === "/library")
  await press(".rail-toggle")
  await page.waitForSelector(".rail .jump")
  await press(".rail .jump")
  await page.waitForSelector(".palette-field", { visible: true })
  await page.keyboard.press("Escape")
  await page.goto(`${base}/agent/${address}`)
  await shown("Echo Report the weather")

  // A permission prompt in the agent's terminal is an ask in the Inbox.
  async function permit(command: string) {
    await send(`PERMIT: ${command}`)
    return s.until(async () => {
      const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
      return asks.find(
        (one) => one.agent.address === address && one.question === `Allow Bash: ${command}?`,
      )
    }, "the permission prompt's ask")
  }
  // Allowed from the Inbox: throne presses Yes in the terminal.
  const allowed = await permit("rm -rf harbor-cache")
  expect(allowed).toMatchObject({
    agent: { source: "hook" },
    options: [{ id: "allow" }, { id: "deny" }],
  })
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Yes, allow once)")
  await page.keyboard.press("y")
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")
  await shown("Allowed rm -rf harbor-cache")
  // Still asked once throne restarts under it, and denied from the Inbox: throne presses No.
  const kept = await permit("rm -rf harbor-tmp")
  await s.restart()
  await page.goto(`${base}/agent/${address}`)
  await Bun.sleep(4000)
  const { asks: after } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
  assert.deepEqual(
    after.filter((one) => one.agent.address === address).map((one) => one.id),
    [kept.id],
  )
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Yes, allow once)")
  await page.keyboard.press("d")
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")
  await shown("Denied rm -rf harbor-tmp")
  // Answered in the terminal: the ask leaves the Inbox.
  const declined = await permit("rm -rf harbor-logs")
  await Bun.$`hc keys ${address} 2`.env(s.env).quiet()
  await shown("Denied rm -rf harbor-logs")
  await s.until(async () => {
    const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks?state=closed")
    return asks.find((one) => one.id === declined.id && one.state === "withdrawn")
  }, "the prompt's ask withdrawn once the terminal answered it")
  const { asks: still } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
  assert.equal(
    still.some((one) => one.agent.address === address),
    false,
  )

  // `ASK:` files with `throne-ask`, `THRONE ASK:` with `throne ask`.
  async function ask(question: string, prefix = "ASK") {
    await send(`${prefix}: ${question}`)
    return s.until(async () => {
      const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
      return asks.find((one) => one.question === question && one.agent.address === address)
    }, "question from this agent")
  }
  async function answer(key: "y" | "d") {
    await press('button.inbox-button[aria-label*="need you"]')
    await page.waitForSelector(".inbox-slide button::-p-text(Alpha)")
    await page.keyboard.press(key)
    await page.waitForSelector(".inbox-empty")
    await press(".inbox-close")
  }

  // The first answer must arrive on the PTY. A waiting Monitor consumes its
  // answer instead of also pushing it, so exercise that with a separate ask.
  const pushed = await ask("Which deployment lane should I use?")
  await answer("y")
  const receipt = `Acknowledged: [throne inbox] ${pushed.id} answered alpha Alpha`
  await shown(receipt)
  const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks?state=closed")
  assert.equal(asks.find((one) => one.id === pushed.id)?.answer?.choice, "alpha")
  // `throne-ask-wait`, the link's name, prints the same line for a settled ask.
  const waited = await throne(s, ["throne-ask-wait", pushed.id])
  assert.equal(waited.code, 0)
  assert.equal(waited.out, `${pushed.id} answered alpha Alpha\n`)

  // A pull: `throne ask wait` prints the line once the person answers, and exits.
  const pulled = await ask("Which lane should I reserve?", "THRONE ASK")
  const waitUrl = `${base}/api/agent-asks/${pulled.id}/wait`
  assert.equal((await fetch(`${waitUrl}?timeout=0`)).status, 204)
  const [delivered] = await Promise.all([
    throne(s, ["throne", "ask", "wait", pulled.id]),
    answer("d"),
  ])
  assert.equal(delivered.code, 0)
  assert.equal(delivered.out, `${pulled.id} answered beta Beta\n`)
  // The agent reads it as it stands, as its own terminal.
  const status = await throne(s, ["throne", "ask", "get", pulled.id], { HC_TERMINAL_ID: address })
  expect(JSON.parse(status.out)).toMatchObject({ state: "answered", choice: "beta", text: "Beta" })
  const others = await throne(s, ["throne-ask", "get", pulled.id], { HC_TERMINAL_ID: "t0" })
  assert.equal(others.code, 1)
  expect(JSON.parse(others.out)).toEqual({ error: "you have no ask with that id" })

  // `throne mcp`: this throne's own tools as a command line, its answers JSON.
  const tools = await throne(s, ["throne", "mcp", "--compact"])
  assert.equal(tools.code, 0, tools.err)
  expect(JSON.parse(tools.out)).toEqual(expect.arrayContaining(["create-job", "list-runs"]))
  const help = await throne(s, ["throne", "mcp", "get-job", "--help"])
  expect(help.out).toContain("--job str (required)")
  const job = await throne(s, [
    "throne",
    "mcp",
    "--url",
    `${base}/mcp`,
    "get-job",
    "--job",
    "ask watcher",
  ])
  assert.equal(job.code, 0, job.err)
  expect(JSON.parse(job.out)).toMatchObject({ job: { name: "ask watcher" } })
  const missing = await throne(s, ["throne", "mcp", "get-job", "--job", "no such job"])
  assert.equal(missing.code, 1)
  expect(missing.err).toContain("throne mcp:")

  // omp's radio labels can include the entire explanation, not just a title.
  const label = `Use the native workspace. ${"Keep shared mail and calendar together. ".repeat(5)}Include booking.`
  const headers = { "x-throne-terminal": address, "content-type": "application/json" }
  const mine = `${base}/api/agent-asks/mine`
  const filed = await fetch(mine, {
    method: "POST",
    headers,
    body: JSON.stringify({
      source: "hook",
      question: "Which scope?",
      options: [
        { id: "o0", label },
        { id: "o1", label: "Mail only" },
      ],
    }),
  })
  assert.equal(filed.status, 201)
  const { ask_id } = (await filed.json()) as { ask_id: string }
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Mail only)", { visible: true })
  await page.waitForSelector(".inbox-slide button::-p-text(Include booking.)", { visible: true })
  await page.keyboard.press("y")
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")
  await askEvent(s.home, ask_id, "answered")
  const result = await fetch(`${mine}/${ask_id}`, { headers: { "x-throne-terminal": address } })
  expect(await result.json()).toMatchObject({ state: "answered", choice: "o0", text: label })

  // A dialog of several questions (omp's form, Claude Code's AskUserQuestion)
  // is one card: a choice is held, not sent, and one Submit sends every
  // answer once each question has one.
  const fileQuestion = async (index: number, question: string, options: object[]) => {
    const made = await fetch(mine, {
      method: "POST",
      headers,
      body: JSON.stringify({
        source: "hook",
        question,
        options,
        allow_other: true,
        dedupe_key: `omp:${index}:call-dialog`,
        group: { key: "omp:call-dialog", index, size: 2 },
      }),
    })
    assert.equal(made.status, 201)
    return ((await made.json()) as { ask_id: string }).ask_id
  }
  // The first is long: on Now its card stays within 60% of the screen, so it
  // never pushes what follows out of sight.
  const long = `Which vaults should throne sync?${" Every vault has its own owner.".repeat(100)}`
  const vaults = await fileQuestion(0, long, [
    { id: "o0", label: "titan + Agents" },
    { id: "o1", label: "titan only" },
  ])
  const writes = await fileQuestion(1, "When a secret changes, what happens in 1Password?", [
    { id: "o0", label: "Write to 1Password" },
    { id: "o1", label: "Write, but ask first" },
  ])
  const stateOf = async (id: string) =>
    ((await (await fetch(`${mine}/${id}`, { headers })).json()) as { state: string }).state
  const now = await page.browser().newPage()
  await now.goto(new URL("/now", page.url()).href)
  await now.waitForSelector(".cards-slide button::-p-text(Write, but ask first)")
  assert.ok(
    await now.$eval(
      ".cards-viewport",
      (el) => el.getBoundingClientRect().height <= innerHeight * 0.6,
    ),
  )
  await now.close()
  // The Inbox takes the focus a frame after it opens. With frames held back, as
  // on a loaded machine, a field focused before that frame keeps it: what is
  // being typed does not move to another button.
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame.bind(window)
    Object.assign(window, { frame })
    window.requestAnimationFrame = (run) =>
      frame(() => setTimeout(() => run(performance.now()), 500))
  })
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Write, but ask first)", {
    visible: true,
  })
  const words = `.inbox-slide [data-group-ask="${writes}"] textarea`
  await page.focus(words)
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  assert.equal(await page.$eval(words, (el) => el === document.activeElement), true)
  await page.evaluate(() => {
    window.requestAnimationFrame = (
      window as unknown as { frame: typeof requestAnimationFrame }
    ).frame
  })
  await page.focus(".inbox-close")
  // Both questions on one card, so one slide.
  assert.equal(await page.$$eval(".inbox-slide", (all) => all.length), 1)
  // The card's number keys pick for its first question still without an answer.
  await page.keyboard.press("2")
  // The choice is held (pressed), and Submit waits for the other question.
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.inbox-slide button[aria-pressed="true"]')].some((one) =>
      one.textContent?.includes("titan only"),
    ),
  )
  assert.equal(await page.$eval(".inbox-slide button.ask-submit", (b) => b.disabled), true)
  // The first answer alone reaches nobody.
  assert.equal(await stateOf(vaults), "open")
  await page.type(`.inbox-slide [data-group-ask="${writes}"] textarea`, "only the Agents vault")
  await page.waitForSelector(".inbox-slide button.ask-submit:not([disabled])")
  await page.$eval(".inbox-slide button.ask-submit", (b) => b.click())
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")
  // The cards go as Submit is pressed; throne has the answers a request later.
  await s.until(async () => (await stateOf(vaults)) === "answered", "the dialog's answers")
  expect(await (await fetch(`${mine}/${vaults}`, { headers })).json()).toMatchObject({
    state: "answered",
    choice: "o1",
    text: "titan only",
  })
  expect(await (await fetch(`${mine}/${writes}`, { headers })).json()).toMatchObject({
    state: "answered",
    choice: null,
    text: "only the Agents vault",
  })

  // Filed through the person's connector, a call names no terminal, only the
  // session the mod adds: the ask still opens beside the agent running it, and
  // an answer given there is typed into its terminal.
  const sessions = `${s.home}/.claude/sessions`
  const [record, ...extra] = await readdir(sessions)
  assert.deepEqual(extra, [])
  const { sessionId } = JSON.parse(await readFile(`${sessions}/${record}`, "utf8"))
  const connected = await s.tool<{ ask_id: string; delivery: string }>("ask_user", {
    question: "Which pier should I build?",
    options: [{ id: "north", label: "North pier" }],
    session: { id: sessionId, title: "Claude Code in harbor" },
  })
  assert.equal(connected.delivery, "push")
  const beside = `[data-pane-ask="${connected.ask_id}"]`
  await press(`${beside} .card-choices button`)
  await shown(`Acknowledged: [throne inbox] ${connected.ask_id} answered north North pier`)

  // The person dismisses another without answering.
  const dropped = await ask("Should I repaint the harbor shed?")
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Alpha)", { visible: true })
  await page.keyboard.press("x")
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")

  // Each change is a line in the ask event log, as the person made it.
  const asker = { agent: address, title: pushed.agent.title }
  const options = [
    { id: "alpha", label: "Alpha" },
    { id: "beta", label: "Beta" },
  ]
  expect(await askEvent(s.home, pushed.id, "raised")).toMatchObject({
    event_id: expect.stringMatching(new RegExp(`^${pushed.id}\\.r1\\.raised\\.\\d+$`)),
    source: "agent",
    asker,
    question: "Which deployment lane should I use?",
    options,
    allow_other: true,
    state: "open",
    revision: 1,
  })
  expect(await askEvent(s.home, pushed.id, "answered")).toMatchObject({
    source: "agent",
    state: "answered",
    answer: { choice: "alpha", label: "Alpha" },
    settled_by: "person",
  })
  expect(await askEvent(s.home, pulled.id, "answered")).toMatchObject({
    answer: { choice: "beta", label: "Beta" },
    settled_by: "person",
  })
  expect(await askEvent(s.home, dropped.id, "dismissed")).toMatchObject({
    source: "agent",
    asker,
    question: "Should I repaint the harbor shed?",
    state: "dismissed",
    settled_by: "person",
  })
  const lines = await askEvents(s.home)
  assert.equal(new Set(lines.map((one) => one.event_id)).size, lines.length)

  // Each change also started the ask watcher once, with the change as its input.
  type Seen = {
    ask_id: string
    kind: string
    source: string
    ask: { question: string; answer?: unknown }
  }
  const watched = await s.until(async () => {
    const { runs } = await s.tool<{ runs: Array<{ id: string; status: string }> }>("list_runs", {
      job: "ask watcher",
    })
    if (runs.length < lines.length || runs.some((one) => one.status !== "succeeded"))
      return undefined
    return Promise.all(
      runs.map(async (one) => (await s.tool<{ output: Seen }>("get_run", { run: one.id })).output),
    )
  }, "a watcher run for every ask change")
  assert.equal(watched.length, lines.length)
  const change = (id: string, kind: string) =>
    watched.find((one) => one.ask_id === id && one.kind === kind)
  expect(change(pushed.id, "raised")).toMatchObject({
    source: "agent",
    ask: { question: "Which deployment lane should I use?" },
  })
  expect(change(pushed.id, "answered")?.ask.answer).toEqual({ choice: "alpha", label: "Alpha" })
  expect(change(dropped.id, "dismissed")).toMatchObject({ source: "agent" })

  // Closed with ctrl+c and started again by hand in the shell it leaves, the
  // session has throne's mod (and so ask_user) again.
  await Bun.$`hc keys ${address} ctrl+c`.env(s.env).quiet()
  const running = (program: string) =>
    s.until(async () => {
      const { terminals } = await s.api<{
        terminals: Array<{ address: string; program: string; status: unknown }>
      }>("fleet")
      const one = terminals.find((each) => each.address === address)
      return one?.program === program && (program === "bash") === (one.status === null)
    }, `${program} in the agent's terminal`)
  await running("bash")
  await Bun.$`hc send ${address} ${"claude -c --model sonnet"}`.env(s.env).quiet()
  await running("claude")
  await send("Which mod?")
  await shown("Mod --plugin-dir=")

  // open_page refuses what isn't there, a file or a folder, and keeps no tab for it.
  const sketch = `${s.home}/sketch`
  const site = `${sketch}/site`
  const openPage = (path: string) =>
    s.tool<{ warning?: string }>("open_page", { path, terminal: address })
  for (const path of [`${sketch}/report.html`, site])
    await assert.rejects(openPage(path), /no file or folder/)
  const visible = ".pane-page:not(.hidden)"
  assert.equal(await page.$(".page-frame"), null)
  const drawn = (text: string) =>
    s.until(async () => {
      const frame = await (await page.$(`${visible} iframe.page-frame`))?.contentFrame()
      return frame
        ?.evaluate((needle) => document.body.innerText.includes(needle), text)
        .catch(() => false)
    }, `${text} in the page's frame`)
  await mkdir(site, { recursive: true })
  await writeFile(`${site}/index.html`, "<h1>Harbor sketch</h1>")
  assert.equal((await openPage(site)).warning, undefined)
  await drawn("Harbor sketch")
  // A rebuild takes the folder away for a moment: the tab comes back by itself,
  // and opening it meanwhile says nothing is there.
  await rm(site, { recursive: true })
  await page.waitForSelector(`${visible} .page-missing`, { visible: true })
  assert.match((await openPage(site)).warning ?? "", /nothing is at/)
  await mkdir(site)
  await writeFile(`${site}/index.html`, "<h1>Harbor rebuilt</h1>")
  await drawn("Harbor rebuilt")

  // A single file's page loads what sits beside it, by relative path: markup,
  // a stylesheet and its url(), a script, and the images that script swaps in.
  const dot = (fill: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${fill}"/></svg>`
  await mkdir(`${sketch}/art work`, { recursive: true })
  await writeFile(`${sketch}/art work/idle one.svg`, dot("red"))
  await writeFile(`${sketch}/art work/react.svg`, dot("blue"))
  await writeFile(`${sketch}/art work/look.css`, "body { background: url('react.svg#a') }")
  await writeFile(
    `${sketch}/buddy.js`,
    `const image = document.querySelector("img")
    const background = new Image()
    background.src = getComputedStyle(document.body).backgroundImage.slice(5, -2)
    image.decode().then(() => background.decode()).then(() => {
      document.querySelector("h1").textContent = "Buddy ready"
      image.src = "art%20work/react.svg?frame=2"
      return image.decode()
    }).then(() => { document.querySelector("h1").textContent = "Buddy reacted " + image.naturalWidth })`,
  )
  await writeFile(
    `${sketch}/tide buddy.html`,
    `<!doctype html><link rel="stylesheet" href="art%20work/look.css"><h1>Buddy</h1><img src="art work/idle one.svg"><script src="buddy.js?v=1" defer></script>`,
  )
  await openPage(`${sketch}/tide buddy.html`)
  await drawn("Buddy reacted 8")

  // A page's text can be read in a light and a dark throne, whether or not it
  // names a color scheme: the frame's pixels hold both dark and light ones.
  const contrast = async () => {
    const frame = await page.$(`${visible} iframe.page-frame`)
    if (!frame) return 0
    const png = await frame.screenshot({ encoding: "base64" })
    return page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }))
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!
      context.drawImage(image, 0, 0)
      const pixels = context.getImageData(0, 0, image.width, image.height).data
      let low = 255
      let high = 0
      for (let i = 0; i < pixels.length; i += 4) {
        const light = (pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3
        low = Math.min(low, light)
        high = Math.max(high, light)
      }
      return high - low
    }, png)
  }
  const styles = {
    either: "<style>:root { color-scheme: light dark }</style>",
    unnamed: "",
  }
  for (const [name, style] of Object.entries(styles)) {
    await writeFile(`${sketch}/${name}.html`, `<!doctype html>${style}<h1>Tide ${name}</h1>`)
    await openPage(`${sketch}/${name}.html`)
    for (const scheme of ["dark", "light"]) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }])
      await page.waitForFunction(
        (one) => document.documentElement.style.colorScheme === one,
        {},
        scheme,
      )
      await drawn(`Tide ${name}`)
      // The frame stays in throne's scheme: a page's own dark theme is not forced light.
      const framed = `${visible} iframe.page-frame`
      assert.equal(await page.$eval(framed, (one) => getComputedStyle(one).colorScheme), scheme)
      await s.until(async () => (await contrast()) > 128, `readable ${name} page in ${scheme}`)
    }
  }
  await page.emulateMediaFeatures([])

  await chooseMenu(page, ".header-menu", "Archive")
  const parked = await s.until(async () => {
    const archived = await s.api<{ parked: Parked[] }>("parked")
    return archived.parked.find((one) => one.address === address && one.session)
  }, "original session in Done")
  await page.goto(`${base}/parked/${parked.id}`)
  await shown(receipt)
  await press(".parked-resume")
  await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
  assert.notEqual(new URL(page.url()).pathname.split("/")[2], address)
  await shown(receipt)
  await send("Continue")
  await shown("Remembered Survey the harbor. Received Continue")

  // An already-running omp without the review hook reports only its blocked
  // status. The Inbox reads the plan from that process's open session.
  await writeFile(
    `${s.home}/bin/omp`,
    `#!/bin/sh\nexec "${process.execPath}" "${import.meta.dir}/omp-review.ts" "$@"\n`,
    { mode: 0o755 },
  )
  const review = await s.tool<{ address: string }>("create_agent", {
    scratch: true,
    title: "Harbor review",
    harness: "omp",
    prompt: "Plan the crossing",
  })
  const card = await s.until(async () => {
    const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
    return asks.find((one) => one.agent.address === review.address)
  }, "legacy omp review in the Inbox")
  expect(card).toMatchObject({
    question: "Approve omp's plan?",
    agent: { terminal_only: true },
    blocking: true,
  })
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide ::-p-text(Cross the harbor at high tide)", {
    visible: true,
  })
  await press(".inbox-close")
  await page.goto(`${base}/agent/${review.address}`)
  await shown("Cross the harbor at high tide")
  await Bun.$`hc keys ${review.address} Enter`.env(s.env).quiet()
  await s.until(async () => {
    const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks?state=closed")
    return asks.find((one) => one.id === card.id && one.state === "withdrawn")
  }, "review closed in the terminal")
  await shown("Crossing at high tide")
  await page.waitForSelector('.chat-context-use[aria-label="Context: 250k of 272k tokens, 92%"]', {
    visible: true,
  })
  const transcript = `terminals/${review.address}/transcript`
  // 201 lines: the final backward page ends just before the approval.
  const latest = await s.api<{ older: string }>(`${transcript}?tail=1`)
  const first = await s.api<{ older: string }>(`${transcript}?before=${latest.older}`)
  const earlier = await s.api<{ records: unknown[]; session: string; cursor: string }>(
    `${transcript}?before=${first.older}`,
  )
  expect(earlier.session).toBe("review")
  expect(earlier.cursor).toBe(first.older)
  expect(earlier.records).toContainEqual(expect.objectContaining({ type: "user" }))
  const unrelated = await s.api<{ records: unknown[] }>(`${transcript}?before=unrelated:10`)
  expect(unrelated.records).toEqual([])
  // A fresh visit cannot rely on the planning session still being in UI state.
  await page.reload()
  await shown("Crossing at high tide")
  await page.waitForSelector(".chat-start, .chat-earlier")
  await page.evaluate(() =>
    document.querySelector<HTMLButtonElement>(".chat-load-earlier")?.click(),
  )
  await page.waitForSelector(".chat-start")
  const conversation = await page.$eval(".chat-scroll", (node) => node.textContent ?? "")
  expect(conversation).toMatch(/Start of conversation.*Plan the crossing.*Crossing at high tide/s)
  expect(conversation).not.toContain("Internal instructions")

  // A click in omp's prompt moves its cursor, though omp takes no mouse.
  await press('.mode-toggle button[aria-label="Terminal"]')
  const promptRow = (text: string) =>
    page.waitForFunction(
      (expected) =>
        Array.from(document.querySelectorAll(".xterm-rows > div")).find((one) =>
          one.textContent?.includes(expected),
        ),
      {},
      text,
    )
  await promptRow("╰─")
  await page.focus(".xterm-helper-textarea")
  await page.keyboard.type("hello brave world")
  const line = await (await promptRow("hello brave world")).asElement()!.boundingBox()
  // The text's right edge is the cursor, 20 cells in.
  const cell = await page.$eval(".xterm-screen", (node) => {
    const cursor = node.querySelector(".xterm-cursor")!.getBoundingClientRect()
    return (cursor.left - node.getBoundingClientRect().left) / 20
  })
  await page.mouse.click(line!.x + cell * 9.5, line!.y + line!.height / 2)
  await page.keyboard.type("X")
  await promptRow("hello Xbrave world")
  await page.mouse.click(line!.x + cell * 40, line!.y + line!.height / 2)
  await page.keyboard.type("!")
  await promptRow("hello Xbrave world!")
  // On another row too.
  await page.mouse.click(line!.x + cell * 9.5, line!.y - line!.height / 2)
  await s.until(
    () =>
      page
        .$eval(".xterm-screen", (node) => {
          const cursor = node.querySelector(".xterm-cursor")!.getBoundingClientRect()
          return Math.round(cursor.left - node.getBoundingClientRect().left)
        })
        .then((left) => Math.round(left / cell) === 9),
    "the cursor on the clicked cell of the row above",
  )
  await page.keyboard.type("X")
  await promptRow("first Xrow")
}
