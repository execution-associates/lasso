import { scratchDb } from "@throne/chat-server/pg"
import { mcpHeaders, modernParams } from "@throne/protocol"
import { Context, Effect, Layer } from "effect"
import { mkdtemp, mkdir, readdir, rm, readFile, stat, symlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import puppeteer, { type Browser, type Page } from "puppeteer-core"
import type { AskEventLine } from "../src/ask-event-log.ts"
import { migrateAll } from "../src/store.ts"

export interface System {
  readonly base: string
  readonly bots: string
  readonly home: string
  readonly env: Record<string, string>
  /** The journey's database, for the administrator's `chat` CLI. */
  readonly database: string
  readonly browser: Browser
  readonly page: Page
  restart(mode?: "crash"): Promise<void>
  api<T>(path: string, body?: unknown, method?: string): Promise<T>
  tool<T>(name: string, args: Record<string, unknown>): Promise<T>
  until: typeof until
}

const root = resolve(import.meta.dir, "../../..")
const host = "127.0.0.1"

export async function chooseMenu(page: Page, trigger: string, label: string) {
  // A page just opened may not have drawn its menu yet.
  await page.waitForSelector(trigger, { visible: true })
  await page.click(trigger)
  await page.waitForSelector(".menu-item", { visible: true })
  for (const item of await page.$$(".menu-item")) {
    if ((await item.evaluate((node) => node.textContent?.trim())) === label) {
      // The kit's menu lets presses through to the page until its first frames
      // have placed it, so a click that soon lands on what is under it. On a
      // busy machine those frames come late: wait until the item takes the press.
      await item.evaluate((node) => node.scrollIntoView({ block: "nearest" }))
      await page.waitForFunction(
        (node) => {
          const box = node.getBoundingClientRect()
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          return hit !== null && node.contains(hit)
        },
        {},
        item,
      )
      await item.click()
      return
    }
  }
  throw new Error(`No ${label} in the open menu`)
}

export async function installCli(home: string, kind: "agent" | "bot") {
  const program = join(import.meta.dir, `${kind}-program.ts`)
  await writeFile(
    join(home, "bin/claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${program}" "$@"\n`,
    { mode: 0o755 },
  )
}

/** throne's binary as it ships, built once per run (journeys.test.ts). */
export const throneBinary = resolve(root, ".dev/e2e/bin/throne")

/** Builds throne's binary as a release does: one program, every command in it. */
export const buildThrone = () =>
  Bun.$`bun scripts/compile-server.ts ${throneBinary}`
    .cwd(root)
    .quiet()
    .then(() => undefined)

/**
 * throne on the PATH of everything the journey starts, as install.sh puts it:
 * `throne`, and `throne-ask` and `throne-ask-wait`, links to it named for its commands.
 */
export async function installThrone(home: string) {
  for (const name of ["throne", "throne-ask", "throne-ask-wait"]) {
    await rm(join(home, "bin", name), { force: true })
    await symlink(throneBinary, join(home, "bin", name))
  }
}

/** A command on the journey's PATH (installThrone), as throne's own terminals run it. */
export async function throne(s: System, argv: string[], env: Record<string, string> = {}) {
  const [name, ...args] = argv as [string, ...string[]]
  const program = Bun.which(name, { PATH: s.env.PATH! })
  if (!program) throw new Error(`${name} is not on the journey's PATH`)
  const child = Bun.spawn([program, ...args], {
    env: { ...s.env, THRONE_URL: s.base, ...env },
    cwd: s.home,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30000,
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { out, err, code }
}

/** The ask event log's lines so far, oldest first, after checking it is the person's alone. */
export async function askEvents(home: string): Promise<AskEventLine[]> {
  const dir = join(home, "state/ask-events")
  const names = (await readdir(dir).catch(() => [] as string[])).sort()
  if (names.length === 0) return []
  if (((await stat(dir)).mode & 0o777) !== 0o700) throw new Error("ask-events is not 0700")
  const lines: AskEventLine[] = []
  for (const name of names) {
    const file = join(dir, name)
    if (((await stat(file)).mode & 0o777) !== 0o600) throw new Error(`${name} is not 0600`)
    for (const line of (await readFile(file, "utf8")).split("\n")) {
      if (line) lines.push(JSON.parse(line) as AskEventLine)
    }
  }
  return lines
}

/** Waits for the ask event log's line of this kind for this ask. */
export const askEvent = (home: string, ask: string, kind: AskEventLine["kind"]) =>
  until(
    async () => (await askEvents(home)).find((one) => one.ask_id === ask && one.kind === kind),
    `${kind} line for ${ask} in the ask event log`,
  )

export async function until<T>(
  check: () => Promise<T | undefined | false>,
  description: string,
  timeoutMs = 15000,
): Promise<T> {
  const end = Date.now() + timeoutMs
  do {
    const result = await check()
    if (result) return result
    await Bun.sleep(40)
  } while (Date.now() < end)
  throw new Error(`Timed out waiting for ${description}`)
}

function command(env: Record<string, string>, ...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { env, cwd: env.HOME!, timeout: 10000 })
  if (!result.success) throw new Error(`${cmd.join(" ")}: ${result.stderr.toString()}`)
}

const App = Context.Service<System>("throne/e2e/System")

// The application runs as its own process so a restart is a genuine cold start.
// Only the database and core outlive it. The owning scope also cleans up a
// partially started journey (Chrome failure, failed assertion or server exit).
const live = Layer.effect(
  App,
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(homedir(), "throne-e2e-"))),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    )
    const { address } = yield* Effect.acquireRelease(
      Effect.promise(() => scratchDb(migrateAll)),
      ({ db }) => Effect.promise(() => db.close()),
    )
    const project = join(home, "projects/app")
    for (const dir of ["bin", "bots", "state", "projects/app"]) {
      yield* Effect.promise(() => mkdir(join(home, dir), { recursive: true }))
    }
    const env: Record<string, string> = {
      HOME: home,
      XDG_RUNTIME_DIR: home,
      SHELL: "/bin/bash",
      LANG: "C.UTF-8",
      PATH: [
        join(home, "bin"),
        dirname(process.execPath),
        join(homedir(), ".local/bin"),
        "/usr/bin",
        "/bin",
      ].join(":"),
      THRONE_HC_SOCKET: join(home, "herdr-core/default.sock"),
      THRONE_STATE_DIR: join(home, "state"),
      THRONE_CHECKOUTS_DIR: join(home, "checkouts"),
      THRONE_PROJECT_ROOTS: join(home, "projects"),
      THRONE_TAP: "0",
      THRONE_UI_DIR: resolve(root, ".dev/e2e/ui"),
      THRONE_DEV_MOD_DIR: join(root, "mod"),
      THRONE_RUNNER: "1",
      THRONE_PORT: "0",
      THRONE_LISTEN_BOTS: `${host}:0`,
    }
    // Agents start from a login shell, whose profile resets PATH.
    yield* Effect.promise(() =>
      writeFile(join(home, ".bash_profile"), `export PATH='${env.PATH}'\nPS1='$ '\n`),
    )
    command(env, "git", "init", "-q", project)
    command(
      env,
      "git",
      "-C",
      project,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--allow-empty",
      "-qm",
      "Initial",
    )
    yield* Effect.acquireRelease(
      Effect.sync(() => command(env, "hc", "server", "start")),
      () => Effect.sync(() => command(env, "hc", "server", "stop")),
    )
    const log = join(home, "server.log")
    let processHandle: Bun.Subprocess | undefined
    async function stop() {
      const child = processHandle
      if (!child) return
      child.kill("SIGTERM")
      const kill = setTimeout(() => child.kill("SIGKILL"), 18000)
      try {
        const code = await child.exited
        if (code !== 0) throw new Error(`Server exited ${code} (${child.signalCode})`)
      } finally {
        clearTimeout(kill)
        processHandle = undefined
      }
    }
    yield* Effect.addFinalizer(() => Effect.promise(stop))
    async function start() {
      // The previous process announced these same ports; never use its readiness.
      await Bun.write(log, "")
      const child = Bun.spawn([process.execPath, join(root, "packages/server/src/main.ts")], {
        env: { ...env, THRONE_DATABASE_URL: address },
        cwd: root,
        stdout: Bun.file(log),
        stderr: "inherit",
      })
      processHandle = child
      const listeners = await until(
        async () => {
          const text = await readFile(log, "utf8")
          if (child.exitCode !== null) throw new Error(`Throne exited during startup: ${text}`)
          const base = /throne listening on (http:\/\/127\.0\.0\.1:\d+)\n/.exec(text)?.[1]
          const bots = /listening for bots on (http:\/\/127\.0\.0\.1:\d+)\n/.exec(text)?.[1]
          if (base && bots) return { base, bots }
          // Starting is mostly CPU, and the first journey starts beside every other job.
        },
        "Throne listeners",
        45_000,
      )
      env.THRONE_PORT = new URL(listeners.base).port
      env.THRONE_LISTEN_BOTS = new URL(listeners.bots).host
      await until(async () => {
        const response = await fetch(`${listeners.base}/api/fleet`, {
          signal: AbortSignal.timeout(5000),
        })
        const fleet = (await response.json()) as { connected: boolean }
        return fleet.connected
      }, "herdr-core subscription")
      return listeners
    }
    const { base, bots } = yield* Effect.promise(start)
    const [executablePath] = new Bun.Glob(
      "chrome-headless-shell/*/*/chrome-headless-shell",
    ).scanSync({ cwd: join(homedir(), "browsers"), absolute: true })
    if (!executablePath) throw new Error("Missing sandbox Chrome; run bun run setup")
    const browser = yield* Effect.acquireRelease(
      Effect.promise(() =>
        puppeteer.launch({
          executablePath,
          headless: "shell",
          userDataDir: join(home, "chrome"),
          defaultViewport: { width: 1360, height: 900 },
          args: [
            "--no-sandbox",
            "--disable-gpu",
            "--disable-background-networking",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
          ],
        }),
      ),
      (instance) => Effect.promise(() => instance.close()),
    )
    const page = yield* Effect.promise(() => browser.newPage())
    page.setDefaultTimeout(15000)
    yield* Effect.promise(async () => {
      await page.goto(`${base}/now`, { waitUntil: "domcontentloaded" })
      await page.waitForSelector("#app button")
    })
    return App.of({
      home,
      env,
      database: address,
      base,
      bots,
      browser,
      page,
      until,
      async restart(mode) {
        if (mode === "crash" && processHandle) {
          processHandle.kill("SIGKILL")
          await processHandle.exited
          processHandle = undefined
        } else await stop()
        await start()
      },
      async tool<T>(name: string, args: Record<string, unknown>) {
        const params = modernParams({ name, arguments: args }, { name: "throne-e2e", version: "1" })
        const response = await fetch(`${base}/mcp`, {
          method: "POST",
          headers: mcpHeaders("tools/call", params),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params,
          }),
          signal: AbortSignal.timeout(10000),
        })
        if (!response.ok) throw new Error(`${name}: MCP returned ${response.status}`)
        const reply = (await response.json()) as {
          error?: { message: string }
          result?: { isError?: boolean; content: Array<{ text: string }> }
        }
        const text = reply.result?.content[0]?.text
        if (!text || reply.result?.isError)
          throw new Error(`${name}: ${reply.error?.message ?? text}`)
        return JSON.parse(text) as T
      },
      async api<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
        const response = await fetch(`${base}/api/${path}`, {
          method,
          signal: AbortSignal.timeout(10000),
          ...(body === undefined
            ? {}
            : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
        })
        if (!response.ok)
          throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
        return (await response.json()) as T
      },
    })
  }),
)

export function journey(name: string, run: (system: System) => Promise<void>) {
  return Effect.runPromise(
    Effect.provide(
      Effect.gen(function* () {
        const system = yield* App
        yield* Effect.promise(async () => {
          const errors: unknown[] = []
          system.page.on("pageerror", (error) => errors.push(error))
          try {
            await run(system)
            if (errors.length) throw new AggregateError(errors, "Uncaught error in Chrome")
          } catch (error) {
            // A renderer that stopped answering must not hide the first failure.
            console.error(`${name} failed at ${system.page.url()}`)
            // What the server said last is often why.
            const said = await readFile(join(system.home, "server.log"), "utf8").catch(() => "")
            console.error(said.split("\n").slice(-40).join("\n"))
            const lines = await readFile(join(system.home, "bot-events.jsonl"), "utf8").catch(
              () => "",
            )
            console.error(
              lines
                .split("\n")
                .slice(-6)
                .map((one) => one.slice(0, 300))
                .join("\n"),
            )
            // And what each terminal shows.
            const fleet = await fetch(`${system.base}/api/fleet`)
              .then(
                (r) =>
                  r.json() as Promise<{ terminals?: Array<{ address: string; status?: unknown }> }>,
              )
              .catch(() => ({ terminals: [] }))
            for (const one of fleet.terminals ?? []) {
              const screen = await Bun.$`hc read ${one.address}`.env(system.env).nothrow().quiet()
              console.error(
                `--- ${one.address} ${JSON.stringify(one.status)}\n${screen.stdout.toString().slice(-3000)}`,
              )
            }
            await Promise.race([
              system.page
                .screenshot({ path: `${root}/.dev/e2e/${name}-failed.png` })
                .catch((cause: unknown) => console.error("Failure screenshot unavailable:", cause)),
              Bun.sleep(3000),
            ])
            throw error
          }
          await system.page.screenshot({ path: `${root}/.dev/e2e/${name}.png` })
        })
      }),
      live,
    ),
  )
}
