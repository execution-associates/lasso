// The layout check against a real throne, all inside the isb sandbox
// (`mise run layout`): builds the UI, starts herdr-core and a throne on a
// throwaway state with a few real terminals (an agent, its split, a shell)
// and a bot, runs scripts/layout.ts over every view at three widths, then
// takes it all down again.
//
//   bun scripts/layout-check.ts      (from packages/ui)
//
// LAYOUT_SHOTS="now:/now agents:/agents" also screenshots those views into
// shots/, light and dark. LAYOUT_PORT picks throne's port (default 8297).
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import type { Subprocess } from "bun"
import { ensurePostgres } from "../../../infra/verify/postgres.ts"

const ui = resolve(import.meta.dir, "..")
const repo = resolve(ui, "../..")
const state = mkdtempSync("/tmp/throne-layout.")
const port = Number(process.env.LAYOUT_PORT || 8297)

const sh = (argv: Array<string>, options: { cwd?: string; quiet?: boolean } = {}) => {
  const ran = Bun.spawnSync(argv, {
    cwd: options.cwd ?? ui,
    stdin: "ignore",
    stdout: options.quiet ? "ignore" : "inherit",
    stderr: "inherit",
  })
  if (ran.exitCode !== 0) throw new Error(`${argv.join(" ")} failed (exit ${ran.exitCode})`)
}
const quietly = (argv: Array<string>, cwd = ui) =>
  Bun.spawnSync(argv, { cwd, stdin: "ignore", stdout: "pipe", stderr: "ignore" })

sh(["bunx", "vite", "build"], { quiet: true })
quietly(["hc", "server", "start"])
const home = process.env.HOME ?? ""
const socket = existsSync(join(home, ".local/state/herdr-core/default/default.sock"))
  ? join(home, ".local/state/herdr-core/default/default.sock")
  : `${process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`}/herdr-core/default.sock`
// Its own database on the sandbox's throwaway Postgres, dropped with the rest.
const pg = ensurePostgres()
const db = `layout_${process.pid}`
let server: Subprocess | undefined
const made: Array<string> = []
const cleanup = () => {
  server?.kill()
  for (const t of made) {
    quietly(["hc", "kill", t])
    quietly(["hc", "rm", t])
  }
  rmSync(state, { recursive: true, force: true })
  quietly(["psql", "-q", pg, "-c", `drop database if exists ${db} with (force)`])
}
process.on("exit", cleanup)
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => process.exit(130))

const code = await (async () => {
  sh(["psql", "-q", pg, "-c", `create database ${db}`], { quiet: true })
  const app = join(state, "projects/app")
  mkdirSync(app, { recursive: true })
  mkdirSync(join(state, "bots/stub"), { recursive: true })
  sh(["git", "-C", app, "init", "-q"])
  server = Bun.spawn(["bun", "run", "packages/server/src/main.ts"], {
    cwd: repo,
    env: {
      ...process.env,
      THRONE_DATABASE_URL: `${pg.slice(0, pg.lastIndexOf("/"))}/${db}`,
      THRONE_HC_SOCKET: socket,
      THRONE_PORT: String(port),
      THRONE_UI_DIR: join(ui, "dist"),
      THRONE_STATE_DIR: join(state, "state"),
      THRONE_PROJECT_ROOTS: join(state, "projects"),
      THRONE_MODELS_FILE: join(state, "models.json"),
      THRONE_CHECKOUTS_DIR: join(state, "checkouts"),
      THRONE_LAUNCH_SHELL: "0",
    },
    stdin: "ignore",
    stdout: Bun.file(join(state, "server.log")),
    stderr: Bun.file(join(state, "server.log")),
  })
  for (let i = 0; i < 40; i++) {
    if (
      await fetch(`http://127.0.0.1:${port}/api/fleet`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break
    await Bun.sleep(250)
  }
  const terminal = (labels: Array<string>) => {
    const out = quietly(["hc", "run", "--bg", "bash"], app).stdout.toString()
    const address = out.match(/"address":"([^"]*)"/)?.[1]
    if (!address) throw new Error(`hc run gave no address: ${out}`)
    made.push(address)
    quietly(["hc", "label", address, ...labels])
    return address
  }
  const agent = terminal(["throne.kind=agent", "throne.project=app"])
  terminal([
    "throne.kind=terminal",
    "throne.project=app",
    `throne.parent=${agent}`,
    "throne.by=you",
  ])
  terminal(["throne.kind=terminal", "throne.project=app"])
  await fetch(`http://127.0.0.1:${port}/api/bots`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "stub", folder: join(state, "bots/stub"), autostart: false }),
  })
  await Bun.sleep(1000)
  const base = `http://127.0.0.1:${port}`
  const id = agent.replaceAll("/", "~")
  const layout = Bun.spawnSync(
    [
      "bun",
      "scripts/layout.ts",
      "--base",
      base,
      "/now",
      "/agents",
      "/bots",
      `/agent/${id}`,
      `/agent/${id}/changes`,
      "/bot/stub/chat",
      "/bot/stub/jobs",
      "/bot/stub/terminal",
      "/bot/stub/setup",
      "/settings/appearance",
      "/settings/appearance/background",
      "/settings/appearance/themes",
      "/settings/agents",
      "/settings/agents/naming",
      "/settings/models/providers",
      "/settings/notifications/devices",
      "/settings/notifications/bots",
      "/settings/connections",
      "/settings/connections/calendar",
      "/settings/connections/secrets",
      "/log",
      "/jobs/webhooks",
      "/settings/server/log",
      "/settings/server/machines",
      "/settings/server/advanced",
    ],
    { cwd: ui, stdin: "ignore", stdout: "inherit", stderr: "inherit" },
  )
  if (layout.exitCode !== 0) return layout.exitCode
  const shots = (process.env.LAYOUT_SHOTS ?? "").split(/\s+/).filter(Boolean)
  if (shots.length > 0)
    for (const scheme of ["dark", "light"])
      sh([
        "bun",
        "scripts/shots.ts",
        "--base",
        base,
        "--scheme",
        scheme,
        "--out",
        `shots/${scheme}`,
        ...shots,
      ])
  return 0
})()
process.exit(code)
