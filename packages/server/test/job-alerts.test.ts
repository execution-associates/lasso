// Jobs' alerts (jobs/alerts.ts) through throne's own alert channels: a real
// webhook channel, sealed as any other, receiving what a rule sends.
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Alerts } from "../src/alerts.ts"
import { JobAlerts } from "../src/jobs/alerts.ts"
import { JobStore } from "../src/jobs/store.ts"
import { memoryStore } from "../src/store.ts"

const received: Array<Record<string, unknown>> = []
const receiver = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    received.push((await request.json()) as Record<string, unknown>)
    return new Response("ok")
  },
})
afterAll(() => receiver.stop(true))

test("a rule sends a failed run once, a slow run once each, a late job once until it succeeds", async () => {
  const db = await memoryStore()
  let clock = 1_800_000_000_000
  const now = () => clock
  const alerts = new Alerts({
    db,
    keyFile: join(mkdtempSync(join(tmpdir(), "job-alerts-")), "k"),
    fleet: () => ({ core: "test", connected: true, terminals: [] }),
    launchedAt: () => undefined,
    launchError: () => undefined,
    push: async () => 1,
    now,
    retryDelays: [0],
  })
  await alerts.updateSettings({ link_base: "https://throne.example" })
  const channel = await alerts.createChannel({
    kind: "webhook",
    name: "ops",
    secrets: { url: `http://127.0.0.1:${receiver.port}/hook` },
  })
  const store = new JobStore(db, now)
  const rules = new JobAlerts(store, alerts, () => {}, now)
  const job = await store.create({
    name: "backup",
    owner_kind: "person",
    owner: "you",
    spec: { code: 'import { job } from "throne/jobs"\nexport default job({ async run() {} })\n' },
  })
  const failed = await rules.add({ rule: { when: "failed" }, channel_ids: [channel.id] })
  await rules.add({
    job: "backup",
    rule: { when: "longer_than", minutes: 10 },
    channel_ids: [channel.id],
  })
  await rules.add({
    job: "backup",
    rule: { when: "no_success", hours: 24 },
    channel_ids: [channel.id],
  })
  await expect(rules.add({ rule: { when: "failed" }, channel_ids: [] })).rejects.toThrow("channel")

  const run = async (id: string) => {
    await store.beginRun({ id, job, revision: 1, trigger_kind: "manual", input: null })
    await store.markRun(id, "running", { step: "dump" })
  }
  // A failure, told as it ends, and not again when told twice.
  await run("r1")
  await store.markRun("r1", "failed", { step: "dump", error: "exited 1" })
  const r1 = (await store.run("r1"))!
  await rules.ended(r1)
  await rules.ended(r1)
  await alerts.settle()
  expect(received.map((one) => [one.type, one.job, one.run])).toEqual([
    ["job_failed", "backup", "r1"],
  ])
  expect(received[0]!.reason).toBe("Run 1 failed at dump: exited 1")
  expect(received[0]!.url).toBe("https://throne.example/runs/r1")

  // Two slow runs: each told once, however many minutes go by.
  await run("r2")
  await run("r3")
  clock += 11 * 60_000
  await rules.tick()
  await rules.tick()
  await alerts.settle()
  expect(
    received
      .slice(1)
      .map((one) => `${one.type}:${one.run}`)
      .sort(),
  ).toEqual(["job_slow:r2", "job_slow:r3"])

  // No success in a day: told once, then again only after a success goes stale.
  await store.markRun("r2", "succeeded")
  await store.markRun("r3", "cancelled")
  received.length = 0
  clock += 25 * 3600_000
  await rules.tick()
  await rules.tick()
  await alerts.settle()
  expect(received.map((one) => one.type)).toEqual(["job_late"])
  expect(received[0]!.url).toBe("https://throne.example/jobs/backup")

  // Each delivery is recorded with its job and run.
  const deliveries = await db.all<{ job: string; run: string | null; event: string }>(
    "SELECT job, run, event FROM alert_deliveries ORDER BY id",
  )
  // Sent side by side, so recorded in any order.
  expect(deliveries.map((one) => `${one.event}:${one.job}:${one.run ?? ""}`).sort()).toEqual([
    "job_failed:backup:r1",
    "job_late:backup:",
    "job_slow:backup:r2",
    "job_slow:backup:r3",
  ])
  expect((await rules.rules()).find((one) => one.id === failed.id)?.fired_at).toBe(
    1_800_000_000_000,
  )
  await rules.remove(failed.id)
  expect((await rules.rules()).length).toBe(2)
})
