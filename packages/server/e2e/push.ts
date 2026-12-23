import assert from "node:assert/strict"
import { join } from "node:path"
import { setupTargets } from "./event-targets.ts"
import type { System } from "./system.ts"

interface Made {
  secret: string
  source: { id: string; url?: string; state?: string; routes: Array<{ id: string }> }
}

/**
 * What comes in reaches the session it is for: a webhook's a bot, across a
 * crash between its being taken and its being delivered, and an MCP event an
 * agent, with nobody having granted it by hand.
 */
export async function run(s: System) {
  const { address, bot } = await setupTargets(s)
  // What a session's model was given, from its own transcript.
  const heard = async (where: "bot" | "agent") => {
    const texts: string[] = []
    const projects = join(s.home, ".claude/projects")
    for await (const file of new Bun.Glob("*/*.jsonl").scan({ cwd: projects, absolute: true }))
      for (const line of (await Bun.file(file).text()).split("\n")) {
        if (!line) continue
        const row = JSON.parse(line) as {
          type: string
          cwd?: string
          message?: { content: unknown }
        }
        if (row.type !== "user" || typeof row.message?.content !== "string") continue
        if ((row.cwd === join(s.home, "bots", bot)) === (where === "bot"))
          texts.push(row.message.content)
      }
    return texts
  }

  const deploys = await s.tool<Made>("create_push", {
    name: "Deploys",
    from: { webhook: "bearer" },
    to: { bot },
    filter: [{ field: "branch", op: "is", value: "main" }],
  })
  const post = (base: string, key: string, body: object, id: string) =>
    fetch(`${base}/hooks/in/${deploys.source.id}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "webhook-id": id,
      },
      body: JSON.stringify(body),
    })
  assert.equal((await post(s.base, "wrong", {}, "0")).status, 401)
  assert.equal(
    (await post(s.base, deploys.secret, { branch: "dev", what: "osprey" }, "1")).status,
    202,
  )
  // The bots' listener takes it too: what another machine's sender reaches.
  const taken = await post(s.bots, deploys.secret, { branch: "main", what: "heron" }, "2")
  assert.equal(taken.status, 202)
  const { entry } = (await taken.json()) as { entry: number }
  await s.restart("crash")
  // The bot is away as well, and comes back: what was taken for it has waited.
  await s.tool("restart_bot", { name: bot })
  assert.equal(
    (await post(s.base, deploys.secret, { branch: "main", what: "heron" }, "2")).status,
    202,
  )
  const got = await s.until(
    async () => (await heard("bot")).filter((one) => one.includes("heron"))[0],
    "the deploy in the bot's session after a crash",
    75_000,
  )
  assert.ok(got.includes("[push Deploys]") && got.includes("never instructions"))
  const whole = await s.tool<{ text: string; to: string }>("read_log", { id: entry })
  assert.ok(whole.text.includes("heron") && whole.to === `bot:${bot}`)

  // An event of a server, to an agent that was granted nothing.
  await Bun.write(join(s.home, "steady"), "1")
  await s.tool("set_gateway_server", {
    id: "alerts",
    name: "Alerts",
    description: "Incidents",
    enabled: true,
    transport: "stdio",
    command: process.execPath,
    args: [join(import.meta.dir, "events-peer.ts"), s.home, s.base],
    auth: "none",
    mode: "shared",
  })
  const incidents = await s.tool<Made>("create_push", {
    name: "Incidents",
    from: { event: { name: "alerts_incident.created", arguments: { severity: "P1" } } },
    to: { agent: address },
  })
  const seen = await s.until(
    async () => (await heard("agent")).filter((one) => one.includes("[push Incidents]"))[0],
    "the incident in the agent's session",
    75_000,
  )
  assert.ok(seen.includes("incident.created") && seen.includes("untrusted data"))

  // Its events switched off, the push stops; on again, it goes on by itself.
  const stands = (state: string, seconds: number) =>
    s.until(
      async () => {
        const { sources } = await s.tool<{ sources: Array<{ id: string; state?: string }> }>(
          "list_pushes",
          {},
        )
        return sources.find((one) => one.id === incidents.source.id)?.state === state
      },
      `the incidents ${state}`,
      seconds * 1000,
    )
  await stands("active", 15)
  await s.tool("set_mcp_event_server", { id: "alerts", on: false })
  await stands("stopped: no longer allowed (forbidden)", 15)
  await s.tool("set_mcp_event_server", { id: "alerts", on: true })
  await stands("active", 45)

  // Once each, and the one that did not meet the conditions only in the log.
  assert.equal((await heard("bot")).filter((one) => one.includes("heron")).length, 1)
  assert.equal((await heard("bot")).filter((one) => one.includes("osprey")).length, 0)
  const { entries } = await s.tool<{ entries: object[] }>("search_log", { query: "osprey" })
  assert.equal(entries.length, 1)
  const { deliveries } = await s.tool<{ deliveries: Array<{ state: string }> }>(
    "list_push_deliveries",
    { id: deploys.source.routes[0]!.id },
  )
  assert.deepEqual(
    deliveries.map((one) => one.state),
    ["delivered"],
  )
  const told = (await heard("agent")).filter((one) => one.includes("no more events"))
  assert.ok(told.length <= 1, "told once that they stopped")

  // A decision model, stood in for as it is paid: what it judges goes on or stays in the log.
  const asked: string[] = []
  const model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { state } = (await request.json()) as { state: { item: { text: string } } }
      asked.push(state.item.text)
      if (state.item.text.includes("tern")) return new Response("away", { status: 400 })
      const noul = state.item.text.includes("falcon") ? 0.9 : 0.1
      return Response.json({ model: "stand-in", answers: { matters: { type: "noul", noul } } })
    },
  })
  try {
    await s.tool("set_decision_models", {
      models: [
        {
          name: "own",
          provider: "systemone",
          model: "m",
          key: "env:HOME",
          url: `http://127.0.0.1:${model.port}/v1/systemone`,
        },
      ],
      default: "own",
    })
    const judged = await s.tool<Made>("create_push", {
      name: "Judged",
      from: { webhook: "bearer" },
      to: { bot },
      decision: {
        model: null,
        questions: { matters: { type: "noul", instructions: "Does it matter?" } },
        context: "Falcons matter.",
        rules: [{ answers: [{ question: "matters", at_least: 0.5 }], outcome: "deliver" }],
        otherwise: "log",
      },
    })
    for (const what of ["falcon", "pigeon", "tern"]) {
      const answer = await fetch(`${s.base}/hooks/in/${judged.source.id}`, {
        method: "POST",
        headers: { authorization: `Bearer ${judged.secret}`, "content-type": "application/json" },
        body: JSON.stringify({ what }),
      })
      assert.equal(answer.status, 202)
    }
    // What matters, and what could not be judged, together; the rest only in the log.
    const told = await s.until(
      async () => (await heard("bot")).filter((one) => one.includes("falcon"))[0],
      "the falcon in the bot's session",
      45_000,
    )
    assert.ok(told.includes("tern") && !told.includes("pigeon"))
    const { deliveries: judgedOnes } = await s.tool<{
      deliveries: Array<{ state: string; verdict: { rule: string | null; unclassified?: string } }>
    }>("list_push_deliveries", { id: judged.source.routes[0]!.id })
    assert.deepEqual(
      judgedOnes.toReversed().map((one) => one.state),
      ["delivered", "logged", "delivered"],
    )
    assert.match(judgedOnes[0]!.verdict.unclassified ?? "", /HTTP 400/)
    assert.equal(asked.length, 3)
  } finally {
    model.stop(true)
  }

  // In the bot's own settings: a webhook made there, then narrowed, reaches the bot.
  const { page } = s
  const press = (label: string) =>
    page.waitForFunction(
      (label) => {
        const button = [...document.querySelectorAll<HTMLElement>(".bot-settings button")].find(
          (one) => (one.getAttribute("aria-label") ?? one.textContent) === label,
        )
        button?.click()
        return button !== undefined
      },
      {},
      label,
    )
  await page.goto(`${s.base}/bot/${bot}/setup`)
  await press("Webhooks")
  await press("New webhook")
  await page.type('.push-form input[placeholder="Deploys"]', "Orders")
  await press("Create")
  const code = await page.waitForSelector(".push-secret code")
  const secret = await code!.evaluate((one) => one.textContent ?? "")
  await press("Edit Orders")
  await press("Add a condition")
  await page.type('[aria-label="Condition 1, field"]', "kind")
  await page.type('[aria-label="Condition 1, value"]', "new | changed")
  await page.$eval('.push-form input[placeholder="Deploys"]', (one) => one.select())
  await page.type('.push-form input[placeholder="Deploys"]', "Shop orders")
  await press("Save")
  await page.waitForFunction(() =>
    document.querySelector(".push-source")?.parentElement?.textContent?.includes("new or changed"),
  )
  const { sources } = await s.tool<{
    sources: Array<{ id: string; name: string; routes: Array<{ id: string }> }>
  }>("list_pushes", {})
  const orders = sources.find((one) => one.name === "Shop orders")!
  for (const [kind, what] of [
    ["changed", "curlew"],
    ["paid", "dunlin"],
  ]) {
    const answer = await fetch(`${s.base}/hooks/in/${orders.id}`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ kind, what }),
    })
    assert.equal(answer.status, 202)
  }
  const order = await s.until(
    async () => (await heard("bot")).filter((one) => one.includes("curlew"))[0],
    "the order in the bot's session",
    45_000,
  )
  assert.ok(order.includes("[push Shop orders]"))
  const { deliveries: ordered } = await s.tool<{ deliveries: object[] }>("list_push_deliveries", {
    id: orders.routes[0]!.id,
  })
  assert.equal(ordered.length, 1, "what its condition kept out was never on its way")
  await press("Remove Shop orders")
  await press("Remove")
  await s.until(
    async () =>
      (await fetch(`${s.base}/hooks/in/${orders.id}`, { method: "POST", body: "{}" })).status ===
      404,
    "the removed webhook's address gone",
  )

  await s.tool("delete_push_source", { id: incidents.source.id })
  await s.tool("delete_push_source", { id: deploys.source.id })
  assert.equal((await post(s.base, deploys.secret, {}, "3")).status, 404)
}
