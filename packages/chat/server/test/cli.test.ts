/** The admin CLI as a process: jobs and the admin token. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { hashToken, isUrl } from "../src/index.ts"
import { type Harness, harness } from "./helpers.ts"

const root = join(import.meta.dir, "..", "..")
let h: Harness
beforeEach(async () => {
  h = await harness({ adminPort: 0 })
})
afterEach(() => h.close())

async function cli(...args: string[]) {
  const p = Bun.spawn([process.execPath, "cli/src/main.ts", ...args], {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? "",
      ...(isUrl(h.address) ? { LASSO_DATABASE_URL: h.address } : { LASSO_CHAT_SOCKET: h.address }),
      LASSO_CHAT_DATA: join(h.dir, "chat-data"),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ])
  return { out, err, code }
}

describe("chat job", () => {
  // A dozen CLI processes, each a cold start: more than five seconds on a busy machine.
  test("add, list, run and rm, against the database a server is running on", async () => {
    const bot = await h.store.addBot("jess")
    const add = (...extra: string[]) =>
      cli(
        "job",
        "add",
        "jess",
        "morning-brief",
        "--cron",
        "30 8 * * 1-5",
        "--message",
        "Write the brief.",
        ...extra,
      )

    // No zone, no job.
    const noZone = await add()
    expect(noZone.code).toBe(1)
    expect(noZone.err).toContain("time_zone")
    expect(noZone.err).toContain("never assumes UTC")
    expect((await add("--tz", "Pacific")).code).toBe(1)
    expect((await cli("job", "add", "jess", "x", "--tz", "UTC", "--message", "m")).code).toBe(2)
    expect((await cli("job", "add", "jess", "x", "--cron")).code).toBe(2)
    expect((await cli("job", "list", "jess")).out.trim()).toBe("[]")

    const made = await add("--tz", "America/Los_Angeles")
    expect(made.code).toBe(0)
    expect(made.out).toMatch(/^job j_\S+ morning-brief next \d{4}-\d\d-\d\dT\d\d:30:00\.000Z\n$/)
    expect((await add("--tz", "America/Los_Angeles")).code).toBe(1)
    await cli(
      "job",
      "add",
      "jess",
      "paused",
      "--cron",
      "@daily",
      "--tz",
      "UTC",
      "--message",
      "m",
      "--disabled",
    )

    // A watch: a command the bot's channel runs, with or without a prompt.
    const watch = await cli(
      "job",
      "add",
      "jess",
      "disk",
      "--cron",
      "*/10 * * * *",
      "--tz",
      "UTC",
      "--command",
      "df -h / | tail -1",
      "--timeout",
      "30",
    )
    expect(watch.code).toBe(0)
    expect(await h.store.jobs.get(bot.id, "disk")).toMatchObject({
      command: "df -h / | tail -1",
      timeout_seconds: 30,
      message: "",
    })
    expect((await cli("job", "add", "jess", "x", "--cron", "@daily", "--tz", "UTC")).code).toBe(1)
    expect(
      (
        await cli(
          "job",
          "add",
          "jess",
          "x",
          "--cron",
          "@daily",
          "--tz",
          "UTC",
          "--command",
          "true",
          "--timeout",
          "soon",
        )
      ).code,
    ).toBe(2)
    expect((await cli("job", "rm", "jess", "disk")).code).toBe(0)

    const listed = JSON.parse((await cli("job", "list")).out)
    expect(listed.map((j: any) => [j.bot, j.name, j.cron, j.time_zone, j.enabled])).toEqual([
      ["jess", "morning-brief", "30 8 * * 1-5", "America/Los_Angeles", true],
      ["jess", "paused", "@daily", "UTC", false],
    ])
    // The running server sees it at once.
    expect(await h.store.jobs.list(bot.id)).toHaveLength(2)

    // Nothing is queued for a bot that is not there.
    const offline = await cli("job", "run", "jess", "morning-brief")
    expect(offline.code).toBe(1)
    expect(offline.err).toContain("not connected")
    await h.claim(bot.token)
    expect((await cli("job", "run", "jess", "morning-brief")).out).toBe("job morning-brief fired\n")
    const e = await h.claim(bot.token)
    expect(e?.meta).toMatchObject({ event: "job", job: "morning-brief", trigger: "manual" })
    expect(e?.content).toBe("Write the brief.")

    expect((await cli("job", "rm", "jess", "paused")).code).toBe(0)
    expect((await cli("job", "rm", "jess", "paused")).code).toBe(1)
    expect((await cli("job", "rm", "nobody", "x")).code).toBe(1)
    expect((await h.store.jobs.list(bot.id)).map((j) => j.name)).toEqual(["morning-brief"])
  }, 30_000)
})

describe("chat admin-token and bot rm", () => {
  test("the token is printed once, opens the Admin API, and the next one replaces it", async () => {
    const first = await cli("admin-token")
    const token = /^LASSO_CHAT_ADMIN_TOKEN=(pa_\S+)\n$/.exec(first.out)?.[1] as string
    expect(token).toBeDefined()
    expect(first.err).toContain("shown once")
    expect(await h.store.setting("admin_token_hash")).toBe(hashToken(token))
    const overview = (bearer: string) =>
      fetch(`${h.adminUrl}/admin/v1/overview`, { headers: { Authorization: `Bearer ${bearer}` } })
    expect((await overview(token)).status).toBe(200)

    const second = await cli("admin-token")
    const next = /LASSO_CHAT_ADMIN_TOKEN=(pa_\S+)/.exec(second.out)?.[1] as string
    expect(next).not.toBe(token)
    expect((await overview(token)).status).toBe(401)
    expect((await overview(next)).status).toBe(200)
    // No listing shows it.
    expect((await cli("list")).out).not.toContain("pa_")

    await h.store.addBot("jess")
    expect((await cli("bot", "rm", "jess")).out).toBe("bot jess deleted\n")
    expect((await cli("bot", "rm", "jess")).code).toBe(1)
    expect(JSON.parse((await cli("list")).out).bots).toEqual([])
  })
})
