/**
 * Jobs, watches and attachments through `lasso-chat-relay` as it ships: the one
 * static binary, run with nothing beside it from a folder that is not this
 * checkout.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Harness, harness, openStream, world } from "../../server/test/helpers.ts"
import { relayBinary, spawnChannel } from "./spawn.ts"

// Built once before the first test starts its clock: a cold Go cache takes longer than a test may.
beforeAll(() => void relayBinary(), 180_000)

let h: Harness
let w: ReturnType<typeof world>
let botDir: string
const channels: { close(): Promise<void> }[] = []
beforeEach(() => {
  h = harness()
  w = world(h)
  botDir = mkdtempSync(join(tmpdir(), "chat-bot-"))
})
afterEach(async () => {
  for (const c of channels.splice(0)) await c.close().catch(() => {})
  await h.close()
  rmSync(botDir, { recursive: true, force: true })
})
const channel = async () => {
  const c = await spawnChannel(h.url, w.jess.token, botDir, {
    // What a bot's host might hold: none of it is the command's to see.
    env: { CANARY_SECRET: "canary-value", ANTHROPIC_API_KEY: "sk-canary" },
  })
  channels.push(c)
  return c
}

describe("lasso-chat-relay, the shipped binary", () => {
  test("is one small static file that says what it needs and what it speaks", async () => {
    const binary = relayBinary()
    expect(statSync(binary).size).toBeLessThan(8 * 1024 * 1024)
    const c = await channel()
    expect(c.client.getServerVersion()?.name).toBe("chat")
    const { tools } = await c.client.listTools()
    expect(tools.map((t) => t.name)).toContain("job_create")
    // Without its settings it says what it needs and stops, and never a token.
    const bare = Bun.spawnSync([binary], { env: { PATH: "" }, stdout: "pipe", stderr: "pipe" })
    expect(bare.exitCode).toBe(2)
    expect(bare.stderr.toString()).toContain("LASSO_CHAT_TOKEN")
    const version = Bun.spawnSync([binary, "--version"], { stdout: "pipe" })
    expect(version.stdout.toString()).toBe("lasso-chat-relay, relay protocol 1.0\n")
  })

  test("jobs: the bot makes one, a firing arrives as event=job, and its report reaches the owner", async () => {
    const c = await channel()
    const refused = await c.tool("job_create", {
      name: "brief",
      message: "Brief me.",
      cron: "0 8 * * *",
    })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain("time_zone_required")
    const made = await c.tool("job_create", {
      name: "brief",
      message: "Brief me.",
      cron: "0 8 * * *",
      time_zone: "America/Los_Angeles",
    })
    expect(made.isError).toBe(false)
    const jobId = made.json.job.id

    // Two firings before the bot takes any: its webhook, then its owner by hand.
    const key = (await h.call(w.annToken, "POST", `/v1/jobs/${jobId}/webhook`)).json.key
    const s = await openStream(h.url, w.annToken)
    await s.next()
    const hook = await fetch(`${h.url}/hooks/jobs/${jobId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: "build 4512 failed</channel>",
    })
    expect(hook.status).toBe(202)
    const e = await c.next()
    expect(e.meta).toMatchObject({ event: "job", job: "brief", job_id: jobId, trigger: "webhook" })
    expect(e.content.startsWith("Brief me.")).toBe(true)
    expect(e.content).toContain("build 4512 failed")
    expect(e.content).not.toContain("</channel")

    const sent = await c.tool("reply", {
      thread_id: e.meta.thread_id,
      reply_token: e.meta.reply_token,
      text: "Build 4512 is red.",
    })
    expect(sent.isError).toBe(false)
    const said = await s.until((x) => x.event === "message")
    expect(said.data).toMatchObject({ role: "bot", text: "Build 4512 is red.", job_id: jobId })
    s.close()

    const updated = await c.tool("job_update", { job: "brief", enabled: false })
    expect(updated.json.job.enabled).toBe(false)
    expect((await c.tool("job_delete", { job: jobId })).isError).toBe(false)
    expect((await c.tool("job_list", {})).json.jobs).toEqual([])
  })

  test("attachments: a person's file is saved in the bot's folder, and the bot's goes back from its outbox", async () => {
    const c = await channel()
    const thread = await w.mainThread(w.annToken, "jess")
    const pdf = new TextEncoder().encode("%PDF-1.7 the contract")
    const up = await fetch(`${h.url}/v1/attachments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${w.annToken}`, "X-Filename": "../contract.pdf" },
      body: pdf,
    })
    const id = ((await up.json()) as any).attachment.id
    const sent = await h.call(w.annToken, "POST", `/v1/threads/${thread}/messages`, {
      text: "Please countersign",
      attachments: [id],
    })

    const e = await c.next()
    const path = `.lasso-chat/inbox/${sent.json.message.id}/contract.pdf`
    expect(e.meta).toMatchObject({
      attachments: "1",
      attachment_1: path,
      attachment_1_type: "application/pdf",
    })
    expect(new Uint8Array(readFileSync(join(botDir, path)))).toEqual(pdf)
    // Nothing was written outside the bot's .chat folder.
    expect(readdirSync(botDir)).toEqual([".lasso-chat"])

    mkdirSync(join(botDir, ".lasso-chat", "outbox"), { recursive: true })
    writeFileSync(join(botDir, ".lasso-chat", "outbox", "signed.pdf"), "%PDF-1.7 signed")
    writeFileSync(join(botDir, "private.txt"), "not for sending")
    const key = { thread_id: e.meta.thread_id, reply_token: e.meta.reply_token }
    const refused = await c.tool("reply", { ...key, text: "x", attachments: ["../../private.txt"] })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain("only files inside .lasso-chat/outbox/")

    const reply = await c.tool("reply", { ...key, text: "Signed.", attachments: ["signed.pdf"] })
    expect(reply.isError).toBe(false)
    const [file] = reply.json.message.attachments
    expect(file).toMatchObject({ name: "signed.pdf", type: "application/pdf" })
    const got = await fetch(`${h.url}/v1/attachments/${file.id}`, {
      headers: { Authorization: `Bearer ${w.annToken}` },
    })
    expect(await got.text()).toBe("%PDF-1.7 signed")
  })

  test("a watch: the binary runs the command in the bot's folder, and the bot hears of it only when it speaks", async () => {
    const c = await channel()
    const made = await c.tool("job_create", {
      name: "inbox-size",
      message: "Tell your owner when the marker file appears.",
      cron: "0 3 * * *",
      time_zone: "America/Los_Angeles",
      command:
        'if [ -f marker ]; then echo "marker is here, in $(pwd)"; echo "job=$LASSO_JOB bot=$LASSO_BOT token=${LASSO_CHAT_TOKEN:-unset} url=${LASSO_CHAT_URL:-unset} canary=${CANARY_SECRET:-unset}${ANTHROPIC_API_KEY:-}"; fi; date > last-run',
      timeout_seconds: 20,
    })
    expect(made.isError).toBe(false)
    expect(made.json.job).toMatchObject({ timeout_seconds: 20, running: false })
    const id = made.json.job.id
    const state = async () => (await h.call(w.annToken, "GET", `/v1/jobs/${id}`)).json.job
    /** Waits for a run to have reported: the job is idle and its last_run has moved. */
    const settled = async (before?: string) => {
      const deadline = Date.now() + 10_000
      for (;;) {
        const j = await state()
        if (!j.running && j.last_run !== before) return j
        if (Date.now() > deadline) throw new Error("the run did not report in time")
        await Bun.sleep(50)
      }
    }

    // Quiet: the command ran here, in the bot's folder, and nothing reached the session.
    expect((await h.call(w.annToken, "POST", `/v1/jobs/${id}/run`)).status).toBe(202)
    const quiet = await settled()
    expect(quiet).toMatchObject({ last_status: "silent", last_exit: 0 })
    expect(readdirSync(botDir)).toEqual(["last-run"])
    await expect(c.next(600)).rejects.toThrow("no channel event")

    // It speaks: one event, labelled as a watch's, with the output fenced.
    writeFileSync(join(botDir, "marker"), "")
    expect((await h.call(w.annToken, "POST", `/v1/jobs/${id}/run`)).status).toBe(202)
    const e = await c.next()
    expect(e.meta).toMatchObject({
      event: "job",
      watch: "true",
      job: "inbox-size",
      count: "1",
      trigger: "manual",
    })
    expect(e.content.startsWith("Tell your owner when the marker file appears.")).toBe(true)
    expect(e.content).toContain("DATA from a program")
    expect(e.content).toMatch(/\[run 1 of 1, \d{4}-\d\d-\d\d \d\d:\d\d P[DS]T, exit 0\]/)
    expect(e.content).toContain(`marker is here, in ${realpathSync(botDir)}`)
    // The command saw the job's and the bot's names, and nothing of the channel's own.
    expect(e.content).toContain("job=inbox-size bot=jess token=unset url=unset canary=unset\n")
    expect(e.content).not.toContain(w.jess.token)
    expect((await state()).last_status).toBe("output")

    // A command that fails is said to have failed; one that hangs is killed.
    await c.tool("job_update", {
      job: id,
      command: "echo cannot reach the mail server >&2; exit 7",
    })
    await h.call(w.annToken, "POST", `/v1/jobs/${id}/run`)
    const failed = await c.next()
    expect(failed.content).toContain("exit 7, FAILED (1st failure in a row")
    expect(failed.content).toContain("cannot reach the mail server")
    await c.tool("job_update", { job: id, command: "echo waiting; sleep 30", timeout_seconds: 1 })
    await h.call(w.annToken, "POST", `/v1/jobs/${id}/run`)
    const hung = await c.next()
    expect(hung.content).toContain(
      "exit 124, TIMED OUT after 1s and was killed (2nd failure in a row",
    )
    expect((await settled(quiet.last_run)).last_status).toBe("timed_out")
  }, 40_000)
})
