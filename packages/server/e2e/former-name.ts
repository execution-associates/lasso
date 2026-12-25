import assert from "node:assert/strict"
import { mkdir, readdir, readFile, readlink, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { formerName } from "@throne/protocol"
import { installCli, installThrone, throneBinary, type System } from "./system.ts"

// A throne that starts where lasso ran: its settings and folder, an agent
// lasso started and that knows nothing of the new name, its ask command, a
// job's script and a page, each as they were written then.
export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  await symlink(throneBinary, join(s.home, "bin/lasso-ask"))

  const former = join(s.home, ".lasso/state")
  await mkdir(join(former, "attachments"), { recursive: true })
  await writeFile(join(former, "attachments/kept"), "kept")
  for (const [name, value] of Object.entries(s.env)) {
    if (!name.startsWith("THRONE_")) continue
    delete s.env[name]
    if (name !== "THRONE_STATE_DIR") s.env[formerName(name)] = value
  }
  s.env.LASSO_PAGE_QUIET_SECONDS = "7"
  await s.restart()

  // The folder stays where it was, and throne's name leads to it.
  assert.equal(await readlink(join(s.home, ".throne")), ".lasso")
  assert.equal(await readFile(join(s.home, ".throne/state/attachments/kept"), "utf8"), "kept")
  const { settings } = await s.api<{ settings: Array<{ name: string; value?: string }> }>(
    "server-settings",
  )
  assert.equal(settings.find((one) => one.name === "THRONE_PAGE_QUIET_SECONDS")?.value, "7")

  // An agent as lasso started it: its labels alone say what it is.
  const hc = (...args: string[]) => Bun.$`hc ${args}`.env(s.env).quiet().text()
  const started = JSON.parse(
    await hc(
      "run",
      "--json",
      "--bg",
      "--cwd",
      join(s.home, "projects/app"),
      "--label",
      "lasso.kind=agent",
      "--label",
      "lasso.title=Old hand",
      "bash",
      "-lic",
      'exec claude "Survey the harbor"',
    ),
  ) as { address: string }
  const { address } = started
  const agent = await s.until(async () => {
    const fleet = await s.api<{
      terminals: Array<{ address: string; title: string; labels: Record<string, string> }>
    }>("fleet")
    return fleet.terminals.find((one) => one.address === address)
  }, "the agent in throne")
  assert.equal(agent.title, "Old hand")
  assert.equal(agent.labels["throne.kind"], "agent")
  await s.until(async () => (await hc("read", address)).includes("Echo Survey"), "its first turn")

  // Its session is on record before it asks, as a real one's is by its first tool call.
  await s.until(async () => {
    const sessions = await readdir(join(s.home, ".claude/sessions")).catch(() => [])
    const { terminals } = await s.api<{
      terminals: Array<{ address: string; status: { state: string } | null }>
    }>("fleet")
    const now = terminals.find((one) => one.address === address)
    return sessions.length > 0 && now?.status?.state === "idle"
  }, "the agent's session")
  // Throne believes "no session there" for two seconds (transcript.ts), and it may have looked just before.
  await Bun.sleep(2100)

  // It asks by the command it was told of, with the address it was given, and
  // the answer is typed under the mark its session watches for.
  // Not spawnSync: while it blocks, no test timeout can fire, and one that
  // never answers hangs the whole run.
  const asked = Bun.spawn(
    [join(s.home, "bin/lasso-ask"), "Which lane?", "--option", "Alpha", "--option", "Beta"],
    {
      env: { ...s.env, LASSO_URL: s.base, HC_TERMINAL_ID: address },
      cwd: s.home,
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const [out, err, code] = await Promise.all([
    new Response(asked.stdout).text(),
    new Response(asked.stderr).text(),
    asked.exited,
  ])
  assert.equal(code, 0, err)
  const { ask_id } = JSON.parse(out) as { ask_id: string }
  await s.api(`agent-asks/${ask_id}/answer`, { choice: "alpha" })
  await s.until(
    async () => (await hc("read", address)).includes(`[lasso inbox] ${ask_id} answered alpha`),
    "the answer under the former mark",
  )

  // What throne writes goes to the folder that was there.
  await s.until(
    async () => (await readdir(join(former, "ask-events")).catch(() => [])).length > 0,
    "the ask's event in the former folder",
  )

  // Renamed, it is labelled both ways: the release before still knows it.
  await s.tool("rename_agent", { agent: address, title: "Older hand" })
  const { labels } = JSON.parse(await hc("get", "--json", address)) as {
    labels: Record<string, string>
  }
  assert.equal(labels["throne.title"], "Older hand")
  assert.equal(labels["lasso.title"], "Older hand")

  // A script written for lasso/jobs, and one for throne/jobs.
  for (const name of ["lasso", "throne"]) {
    await s.tool("create_job", {
      name: `from ${name}`,
      code: `import { job } from "${name}/jobs"\nexport default job({ async run({ step }) { return await step("say", () => process.env.LASSO_JOB + "|" + process.env.THRONE_JOB) } })\n`,
    })
    const { run } = await s.tool<{ run: { id: string } }>("run_job", { job: `from ${name}` })
    const ended = await s.until(
      async () => {
        const got = await s.tool<{ run: { status: string; error?: string }; output?: unknown }>(
          "get_run",
          { run: run.id },
        )
        return ["succeeded", "failed"].includes(got.run.status) && got
      },
      `the job from ${name}`,
      40000,
    )
    assert.equal(ended.run.status, "succeeded", ended.run.error)
    assert.equal(ended.output, `from ${name}|from ${name}`)
  }

  // A page that calls throne by the former name hears from it.
  const file = join(s.home, "old.html")
  await writeFile(
    file,
    `<p id="said">waiting</p><script>window.lasso.on("hello", ({ page }) => { said.textContent = "met " + page.title })</script>`,
  )
  await s.page.goto(`${s.base}/agent/${address}`)
  await s.tool("open_page", { path: file, terminal: address, title: "Old page" })
  await s.until(async () => {
    const frame = await (
      await s.page.$(".pane-page:not(.hidden) iframe.page-frame")
    )?.contentFrame()
    return frame
      ?.evaluate(() => document.body.innerText.includes("met Old page"))
      .catch(() => false)
  }, "the page to hear throne")
}
