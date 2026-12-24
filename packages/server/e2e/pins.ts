import assert from "node:assert/strict"
import { expect } from "bun:test"
import { mkdir, rename, writeFile } from "node:fs/promises"
import { chooseMenu, installCli, type System } from "./system.ts"

type Pins = { pins: string[] }

export async function run(s: System) {
  const { page, base } = s
  for (const name of ["dee", "ada", "cy", "bea"]) {
    const folder = `${s.home}/bots/${name}`
    await mkdir(folder)
    await s.tool("create_bot", { name, folder, autostart: false })
  }
  const names = async () =>
    (await s.api<{ bots: { name: string }[] }>("bots")).bots.map((bot) => bot.name)
  const order = ["ada", "bea", "cy", "dee"]
  assert.deepEqual(await names(), order)
  await page.reload()
  const rows = (section: string) =>
    page.$$eval(`[aria-label="${section}"] a[title]`, (links) =>
      links.map((link) => link.getAttribute("title")),
    )
  await page.waitForSelector('[aria-label="Bots"] a[title="cy"]')
  assert.deepEqual(await rows("Bots"), order)
  await chooseMenu(page, 'button[aria-label="More for cy"]', "Pin")
  await page.waitForSelector('[aria-label="Pinned"] a[title="cy"]')
  assert.deepEqual(await rows("Bots"), ["ada", "bea", "dee"])
  assert.equal(await page.$('[aria-label="Bots"] .row-grip'), null)
  assert.equal(await page.$('[aria-label="Bots"] [aria-keyshortcuts*="Alt+ArrowUp"]'), null)
  await s.until(
    async () => (await s.api<Pins>("pins")).pins.includes("bot:cy"),
    "pin saved by Chrome",
  )
  await s.tool("pin_bot", { name: "ada", pinned: true })
  assert.deepEqual((await s.api<Pins>("pins")).pins, ["bot:cy", "bot:ada"])

  for (const [path, method, body] of [
    ["bot-order", "PUT", { names: ["cy"] }],
    ["pins/bot", "POST", { name: "ghost", pinned: true }],
    ["pins", "POST", { terminal: "bot:dee", pinned: true }],
  ] as const) {
    const response = await fetch(`${base}/api/${path}`, { method, body: JSON.stringify(body) })
    assert.equal(response.status, 404, path)
  }
  // Unknown pins are skipped, and omitted pins stay at the end.
  const moved = await s.api<Pins>("pins", { pins: ["bot:ada", "bot:ghost"] }, "PUT")
  assert.deepEqual(moved.pins, ["bot:ada", "bot:cy"])
  await s.tool("reorder_pins", { pins: ["bot:cy", "bot:ada"] })
  assert.deepEqual((await s.api<Pins>("pins")).pins, ["bot:cy", "bot:ada"])
  assert.deepEqual(await names(), order)
  await page.reload()
  await page.waitForSelector('[aria-label="Pinned"] a[title="ada"]')
  assert.deepEqual(await rows("Pinned"), ["cy", "ada"])
  await s.api("bots/cy", undefined, "DELETE")
  assert.deepEqual((await s.api<Pins>("pins/bot", { name: "bea", pinned: true })).pins, [
    "bot:ada",
    "bot:bea",
  ])
  assert.deepEqual((await s.api<Pins>("pins/bot", { name: "ada", pinned: false })).pins, [
    "bot:bea",
  ])

  // Agents move under a bot and under each other after they started (move_agent),
  // two levels deep in the sidebar, and back to the top.
  await installCli(s.home, "agent")
  type Started = { address: string }
  type Listed = {
    address: string
    parent: string | null
    parent_bot: string | null
    program: string
  }
  const listed = async (address: string) =>
    (await s.tool<Listed[]>("list_agents", {})).find((one) => one.address === address)
  // Hold the first launch in dash until the move has reached the fleet. The
  // watcher must not detach its children before Claude reaches the foreground.
  const cli = `${s.home}/bin/claude`
  await rename(cli, `${cli}-real`)
  await writeFile(cli, `#!/bin/sh\nexec dash -c 'read -r line; exec "$0" "$@"' "$0" "$@"\n`, {
    mode: 0o755,
  })
  const survey = await s.tool<Started>("create_agent", {
    scratch: true,
    title: "Reef survey",
    prompt: "Chart the reef",
  })
  await s.until(async () => (await listed(survey.address))?.program === "dash", "survey launcher")
  await rename(`${cli}-real`, cli)
  const samples = await s.tool<Started>("create_agent", {
    scratch: true,
    title: "Reef samples",
    prompt: "Bottle the samples",
    parent: null,
  })
  const tide = await s.tool<Started>("create_agent", {
    scratch: true,
    title: "Tide log",
    prompt: "Log the tide",
    parent: null,
  })
  await s.tool("move_agent", { agent: survey.address, parent: "ada" })
  await s.tool("move_agent", { agent: samples.address, parent: survey.address })
  await Bun.$`hc keys ${survey.address} Enter`.env(s.env).quiet()
  await s.until(async () => (await listed(survey.address))?.program === "claude", "survey started")
  expect(await listed(survey.address)).toMatchObject({ parent: "bot:ada", parent_bot: "ada" })
  expect(await listed(samples.address)).toMatchObject({ parent: survey.address })
  await page.reload()
  await page.waitForSelector('[aria-label="Bots"] .row-grandchild a[title="Reef samples"]')
  assert.deepEqual(await rows("Bots"), ["ada", "Reef survey", "Reef samples", "dee"])

  // Never deeper than two levels, and never under itself or its own.
  const refused = (args: Record<string, unknown>) =>
    s.tool("move_agent", args).then(
      () => assert.fail(`moved ${JSON.stringify(args)}`),
      (error: Error) => error.message,
    )
  expect(await refused({ agent: tide.address, parent: samples.address })).toContain("2 levels")
  expect(await refused({ agent: survey.address, parent: samples.address })).toContain("itself")
  expect(await refused({ agent: "ada", parent: survey.address })).toContain("no agent matches")

  // An older agent moves under a newer one, with its own beneath it: two levels
  // under a top-level agent. Throne's watcher, which takes a parent started after
  // its child for a reused address, keeps this one (throne.parentMs).
  await s.tool("move_agent", { agent: survey.address, parent: tide.address })
  await page.waitForSelector(
    'li.row:has(a[title="Tide log"]) + .row-child:has(a[title="Reef survey"]) + .row-grandchild a[title="Reef samples"]',
  )
  const nested = await page.$$eval("li.row", (items) =>
    items
      .map((item) => item.querySelector("a[title]")?.getAttribute("title"))
      .filter((title) => ["Tide log", "Reef survey", "Reef samples"].includes(title ?? ""))
      .slice(0, 3),
  )
  assert.deepEqual(nested, ["Tide log", "Reef survey", "Reef samples"])
  expect(await listed(survey.address)).toMatchObject({ parent: tide.address })
  expect(await listed(samples.address)).toMatchObject({ parent: survey.address })
  await s.tool("move_agent", { agent: samples.address, parent: null })
  await s.tool("move_agent", { agent: survey.address, parent: null })
  expect(await listed(samples.address)).toMatchObject({ parent: null })
  expect(await listed(survey.address)).toMatchObject({ parent: null })
  await page.waitForFunction(() => !document.querySelector(".row-grandchild"))
  assert.deepEqual(await rows("Bots"), ["ada", "dee"])

  // Restart from the row's menu: the same conversation and flags in a new
  // terminal, with its pin and the agent under it.
  await s.tool("move_agent", { agent: samples.address, parent: survey.address })
  await s.tool("pin_agent", { terminal: survey.address, pinned: true })
  await page.waitForSelector('[aria-label="Pinned"] a[title="Reef survey"]')
  await chooseMenu(page, 'button[aria-label="More for Reef survey"]', "Restart")
  const restarted = await s.until(async () => {
    const all = await s.tool<Array<Listed & { title: string }>>("list_agents", {})
    return all.find((one) => one.title === "Reef survey" && one.address !== survey.address)
  }, "the restarted survey")
  await s.until(
    async () => (await listed(samples.address))?.parent === restarted.address,
    "samples under the restarted survey",
  )
  expect((await s.api<Pins>("pins")).pins).toContain(restarted.address)
  expect(await listed(survey.address)).toBeUndefined()
  await s.tool("send_agent", { agent: restarted.address, message: "Continue" })
  await s.until(async () => {
    const { text } = await s.tool<{ text: string }>("read_agent", { agent: restarted.address })
    return text.includes("Remembered Chart the reef.")
  }, "its conversation resumed")
}
