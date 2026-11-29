// Browsers lasso keeps for agents and bots: Chromiums it launches itself, each
// with a profile of its own, or remote ones it reaches by their DevTools
// address. Lasso's part is configuring, isolating, proxying and admitting;
// the driving is the agent's own (a CDP client, or chrome-devtools-mcp on its
// side), since a tool bridged through lasso would write a screenshot on
// lasso's machine rather than the agent's.
//
// Every browser is reached through lasso at /cdp/b/<id>/<token>/ (cdp.ts),
// the token naming who holds it (a bot, an agent's launch, the admin) and
// signed with a key only lasso has, so it survives restarts with nothing
// stored but that key, and stops working the moment its grant goes.
import type { Database } from "bun:sqlite"
import type { Subprocess } from "bun"
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { readFile, rm } from "node:fs/promises"
import { join } from "node:path"

export type BrowserKind = "launch" | "remote"

export interface BrowserSpec {
  readonly id: string
  readonly name: string
  readonly kind: BrowserKind
  /** A remote browser's DevTools address, http(s)://host:port. */
  readonly cdpUrl: string | null
  /** socks5://, socks4:// or http(s):// host:port; a launched browser's only. */
  readonly proxy: string | null
  /** Chromium's --proxy-bypass-list, such as "localhost;*.internal". */
  readonly proxyBypass: string | null
  readonly headless: boolean
  readonly extraArgs: ReadonlyArray<string>
  /** Stopped after this long with no client; 0 keeps it running. */
  readonly idleStopMinutes: number
  /** Bot names, and "agents" for every agent started with it. */
  readonly grants: ReadonlyArray<string>
  /** The browser a new agent gets when it names none. */
  readonly defaultForAgents: boolean
}

export interface BrowserState {
  readonly running: boolean
  readonly pid: number | null
  /** Why the last launch or dial failed. */
  readonly error: string | null
}

export class BrowserError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const idRule = /^[a-z0-9][a-z0-9-]{0,30}$/
const botRule = /^[a-z0-9][a-z0-9-]{0,30}$/

// ---- validation ---------------------------------------------------------------------

/** A proxy as Chromium takes it, or the reason it cannot. */
export function checkProxy(proxy: string): { scheme: string; host: string; port: number } {
  let url: URL
  try {
    url = new URL(proxy)
  } catch {
    throw new BrowserError("a proxy is scheme://host:port, such as socks5://127.0.0.1:1080")
  }
  const scheme = url.protocol.replace(/:$/, "")
  if (!["socks5", "socks4", "http", "https"].includes(scheme)) {
    throw new BrowserError("a proxy is socks5://, socks4://, http:// or https://")
  }
  if (url.username !== "" || url.password !== "") {
    throw new BrowserError(
      "Chromium cannot sign in to a proxy: run a local forwarder that does (an ssh -D tunnel, for one) and point the browser at it",
    )
  }
  if (url.hostname === "" || url.port === "")
    throw new BrowserError("a proxy needs a host and a port")
  if ((url.pathname !== "" && url.pathname !== "/") || url.search !== "" || url.hash !== "") {
    throw new BrowserError("a proxy is only scheme://host:port")
  }
  return { scheme, host: url.hostname, port: Number(url.port) }
}

/** Flags lasso sets itself, which extra_args may not override. */
const reserved = [
  "--user-data-dir",
  "--remote-debugging-port",
  "--remote-debugging-pipe",
  "--remote-debugging-address",
  "--proxy-server",
  "--host-resolver-rules",
  "--proxy-bypass-list",
]

export function checkExtraArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  for (const arg of args) {
    if (!/^--[a-z0-9][a-z0-9-]*(=.*)?$/.test(arg)) {
      throw new BrowserError(`${arg} is not a Chromium flag (--name or --name=value)`)
    }
    if (reserved.some((one) => arg === one || arg.startsWith(`${one}=`))) {
      throw new BrowserError(`${arg.split("=")[0]} is lasso's to set`)
    }
  }
  return args
}

export function checkCdpUrl(cdpUrl: string): string {
  let url: URL
  try {
    url = new URL(cdpUrl)
  } catch {
    throw new BrowserError("a remote browser's address is http(s)://host:port")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BrowserError(
      "a remote browser's address is http(s)://host:port, where /json/version answers",
    )
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`
}

// ---- Chromium's command line ----------------------------------------------------------

/**
 * Chromium's flags, minus the binary. Port 0 lets the kernel pick, read back
 * from DevToolsActivePort. AutomationControlled off, so bot checks do not see
 * navigator.webdriver. A socks proxy resolves names itself; the resolver
 * rules make sure nothing is looked up past it.
 */
export function chromeArgs(
  spec: BrowserSpec,
  profile: string,
  options: { root?: boolean; userAgent?: string } = {},
): ReadonlyArray<string> {
  const args = [
    ...(spec.headless ? ["--headless=new"] : []),
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1280,800",
    "--disable-blink-features=AutomationControlled",
  ]
  if (spec.proxy) {
    const proxy = checkProxy(spec.proxy)
    args.push(`--proxy-server=${proxy.scheme}://${proxy.host}:${proxy.port}`)
    if (proxy.scheme.startsWith("socks")) {
      args.push(`--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE ${proxy.host}`)
    }
    if (spec.proxyBypass) args.push(`--proxy-bypass-list=${spec.proxyBypass}`)
  }
  if (options.root) args.push("--no-sandbox")
  if (options.userAgent && !spec.extraArgs.some((one) => one.startsWith("--user-agent"))) {
    args.push(`--user-agent=${options.userAgent}`)
  }
  args.push(...spec.extraArgs, "about:blank")
  return args
}

/**
 * The user agent a regular Chrome of this version sends: headless announces
 * itself as HeadlessChrome, which bot checks refuse on sight.
 */
export function userAgentFor(versionLine: string): string | undefined {
  const major = /(\d+)\.\d+\.\d+\.\d+/.exec(versionLine)?.[1]
  return major
    ? `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
    : undefined
}

/** Line 1 the port, line 2 the browser's websocket path. */
export function parseActivePort(text: string): { port: number; path: string } {
  const [portLine, path] = text.split("\n").map((one) => one.trim())
  const port = Number(portLine)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("DevToolsActivePort has no valid port")
  }
  if (!path?.startsWith("/devtools/browser/")) throw new Error("DevToolsActivePort is incomplete")
  return { port, path }
}

/** The systemd scope a launch runs in, capping its CPU and memory, when systemd-run can make one. */
export function cappedCommand(
  argv: ReadonlyArray<string>,
  cap: { cpu: string; mem: string },
  canScope: boolean,
): ReadonlyArray<string> {
  if (!canScope || (cap.cpu === "" && cap.mem === "")) return argv
  return [
    "systemd-run",
    "--user",
    "--scope",
    "--quiet",
    "--collect",
    ...(cap.cpu ? ["-p", `CPUQuota=${cap.cpu}`] : []),
    ...(cap.mem ? ["-p", `MemoryHigh=${cap.mem}`] : []),
    // Headless needs no session bus, and with one Chromium moves itself into a
    // scope of its own, out from under the cap.
    "--",
    "env",
    "DBUS_SESSION_BUS_ADDRESS=disabled:",
    ...argv,
  ]
}

// ---- the store ------------------------------------------------------------------------

interface Row {
  id: string
  name: string
  kind: string
  cdp_url: string | null
  proxy: string | null
  proxy_bypass: string | null
  headless: number
  extra_args: string
  idle_stop_minutes: number
  grants: string
  default_for_agents: number
}

const specOf = (row: Row): BrowserSpec => ({
  id: row.id,
  name: row.name,
  kind: row.kind === "remote" ? "remote" : "launch",
  cdpUrl: row.cdp_url,
  proxy: row.proxy,
  proxyBypass: row.proxy_bypass,
  headless: row.headless === 1,
  extraArgs: JSON.parse(row.extra_args) as ReadonlyArray<string>,
  idleStopMinutes: row.idle_stop_minutes,
  grants: JSON.parse(row.grants) as ReadonlyArray<string>,
  defaultForAgents: row.default_for_agents === 1,
})

export type BrowserChange = Partial<Omit<BrowserSpec, "id">>

export function checkSpec(spec: BrowserSpec): BrowserSpec {
  if (!idRule.test(spec.id)) {
    throw new BrowserError("a browser's id is lowercase letters, digits and dashes, up to 31")
  }
  if (spec.name.trim() === "") throw new BrowserError("a browser needs a name")
  if (spec.kind === "remote") {
    if (!spec.cdpUrl) throw new BrowserError("a remote browser needs its address, cdpUrl")
    if (spec.proxy) {
      throw new BrowserError("a remote browser's proxy is its own: lasso does not launch it")
    }
  }
  if (spec.proxy) checkProxy(spec.proxy)
  if (spec.proxyBypass && !/^[A-Za-z0-9.*:;<>_-]+$/.test(spec.proxyBypass)) {
    throw new BrowserError("proxy_bypass is hosts separated by ;, such as localhost;*.internal")
  }
  checkExtraArgs(spec.extraArgs)
  if (!Number.isInteger(spec.idleStopMinutes) || spec.idleStopMinutes < 0) {
    throw new BrowserError("idle_stop_minutes is a whole number, 0 for never")
  }
  // The default for agents is a browser agents may use.
  const grants =
    spec.defaultForAgents && !spec.grants.includes("agents")
      ? [...spec.grants, "agents"]
      : spec.grants
  for (const grant of grants) {
    if (grant !== "agents" && !botRule.test(grant)) {
      throw new BrowserError(`${grant} is neither a bot's name nor "agents"`)
    }
  }
  return {
    ...spec,
    name: spec.name.trim(),
    cdpUrl: spec.cdpUrl ? checkCdpUrl(spec.cdpUrl) : null,
    grants: [...new Set(grants)],
  }
}

export class BrowserStore {
  constructor(private readonly db: Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS browsers (
        id                 TEXT PRIMARY KEY,
        name               TEXT NOT NULL,
        kind               TEXT NOT NULL,
        cdp_url            TEXT,
        proxy              TEXT,
        proxy_bypass       TEXT,
        headless           INTEGER NOT NULL DEFAULT 1,
        extra_args         TEXT NOT NULL DEFAULT '[]',
        idle_stop_minutes  INTEGER NOT NULL DEFAULT 30,
        grants             TEXT NOT NULL DEFAULT '[]',
        default_for_agents INTEGER NOT NULL DEFAULT 0
      )
    `)
  }

  list(): ReadonlyArray<BrowserSpec> {
    return this.db.query<Row, []>("SELECT * FROM browsers ORDER BY name").all().map(specOf)
  }

  get(id: string): BrowserSpec | undefined {
    const row = this.db.query<Row, [string]>("SELECT * FROM browsers WHERE id = ?").get(id)
    return row ? specOf(row) : undefined
  }

  /** The browser new agents get, if one is marked. */
  defaultForAgents(): BrowserSpec | undefined {
    return this.list().find((one) => one.defaultForAgents)
  }

  /** The browsers a bot is granted. */
  forBot(name: string): ReadonlyArray<BrowserSpec> {
    return this.list().filter((one) => one.grants.includes(name))
  }

  create(input: Omit<BrowserSpec, "id"> & { id?: string }): BrowserSpec {
    const id =
      input.id ??
      (input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 31) ||
        "browser")
    if (this.get(id)) throw new BrowserError(`a browser named ${id} exists`, 409)
    const spec = checkSpec({ ...input, id })
    this.put(spec)
    return spec
  }

  update(id: string, change: BrowserChange): BrowserSpec {
    const current = this.get(id)
    if (!current) throw new BrowserError("no such browser", 404)
    const spec = checkSpec({ ...current, ...change, id })
    this.put(spec)
    return spec
  }

  remove(id: string): void {
    if (!this.get(id)) throw new BrowserError("no such browser", 404)
    this.db.query("DELETE FROM browsers WHERE id = ?").run(id)
  }

  private put(spec: BrowserSpec): void {
    // One default at a time.
    if (spec.defaultForAgents) {
      this.db.query("UPDATE browsers SET default_for_agents = 0 WHERE id != ?").run(spec.id)
    }
    this.db
      .query(
        `INSERT INTO browsers (id, name, kind, cdp_url, proxy, proxy_bypass, headless, extra_args,
           idle_stop_minutes, grants, default_for_agents)
         VALUES ($id, $name, $kind, $cdp_url, $proxy, $proxy_bypass, $headless, $extra_args,
           $idle_stop_minutes, $grants, $default_for_agents)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind,
           cdp_url = excluded.cdp_url, proxy = excluded.proxy, proxy_bypass = excluded.proxy_bypass,
           headless = excluded.headless, extra_args = excluded.extra_args,
           idle_stop_minutes = excluded.idle_stop_minutes, grants = excluded.grants,
           default_for_agents = excluded.default_for_agents`,
      )
      .run({
        id: spec.id,
        name: spec.name,
        kind: spec.kind,
        cdp_url: spec.cdpUrl,
        proxy: spec.proxy,
        proxy_bypass: spec.proxyBypass,
        headless: spec.headless ? 1 : 0,
        extra_args: JSON.stringify(spec.extraArgs),
        idle_stop_minutes: spec.idleStopMinutes,
        grants: JSON.stringify(spec.grants),
        default_for_agents: spec.defaultForAgents ? 1 : 0,
      })
  }
}

// ---- tokens ---------------------------------------------------------------------------

/** Who holds a browser's address: a bot, one agent's launch, or the admin. */
export type Holder = `bot-${string}` | `agent-${string}` | "admin"

const holderRule = /^(admin|bot-[a-z0-9][a-z0-9-]{0,30}|agent-[a-z0-9]{6,40})$/

export class BrowserTokens {
  private readonly key: Buffer

  constructor(keyFile: string) {
    if (existsSync(keyFile)) {
      this.key = readFileSync(keyFile)
    } else {
      mkdirSync(join(keyFile, ".."), { recursive: true, mode: 0o700 })
      this.key = randomBytes(32)
      writeFileSync(keyFile, this.key, { mode: 0o600 })
    }
  }

  private mac(id: string, holder: string): string {
    return createHmac("sha256", this.key)
      .update(`${id}\n${holder}`)
      .digest("base64url")
      .slice(0, 32)
  }

  /** The token for a holder of a browser: `<holder>.<signature>`. */
  token(id: string, holder: Holder): string {
    return `${holder}.${this.mac(id, holder)}`
  }

  /** A fresh holder for one agent's launch. */
  static agentHolder(): Holder {
    return `agent-${randomBytes(9).toString("hex")}`
  }

  /** The holder a token names, when it is lasso's own signature for this browser. */
  holderOf(id: string, token: string): Holder | undefined {
    const dot = token.lastIndexOf(".")
    if (dot < 0) return undefined
    const holder = token.slice(0, dot)
    if (!holderRule.test(holder)) return undefined
    const given = Buffer.from(token.slice(dot + 1))
    const expected = Buffer.from(this.mac(id, holder))
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined
    return holder as Holder
  }
}

/** Whether a holder may still reach a browser: its grant is what admits it. */
export function admits(spec: BrowserSpec, holder: Holder): boolean {
  if (holder === "admin") return true
  if (holder.startsWith("bot-")) return spec.grants.includes(holder.slice(4))
  return spec.grants.includes("agents")
}

// ---- running them ---------------------------------------------------------------------

export interface ManagerOptions {
  /** Where each launched browser's profile lives: <dir>/<id>. */
  readonly dir: string
  readonly executable?: string | undefined
  readonly cap?: { cpu: string; mem: string }
  readonly log?: (line: string) => void
  /** Stands in for Bun.spawn in tests. */
  readonly spawn?: (argv: ReadonlyArray<string>) => Pick<Subprocess, "pid" | "exited" | "kill">
}

interface Running {
  readonly process: Pick<Subprocess, "pid" | "exited" | "kill">
  readonly port: number
  clients: number
  lastUsed: number
}

const candidates = [
  "chromium",
  "chromium-browser",
  "google-chrome-stable",
  "google-chrome",
  "chrome",
]

/** The Chromium to launch: LASSO_CHROME, else the first on PATH. */
export function findChrome(configured?: string): string | undefined {
  if (configured) return configured
  for (const name of candidates) {
    const found = Bun.which(name)
    if (found) return found
  }
  return undefined
}

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

const cmdline = (pid: number): string => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ")
  } catch {
    return ""
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export class BrowserManager {
  private readonly running = new Map<string, Running>()
  private readonly starting = new Map<string, Promise<Running>>()
  private readonly errors = new Map<string, string>()
  private readonly reaper: ReturnType<typeof setInterval>

  constructor(
    private readonly store: BrowserStore,
    private readonly options: ManagerOptions,
  ) {
    this.reaper = setInterval(() => this.reap(), 30_000)
    this.reaper.unref?.()
  }

  profileDir(id: string): string {
    return join(this.options.dir, id)
  }

  state(id: string): BrowserState {
    const one = this.running.get(id)
    return {
      running: one !== undefined,
      pid: one?.process.pid ?? null,
      error: this.errors.get(id) ?? null,
    }
  }

  /**
   * Where a browser's DevTools HTTP answers: a launched one is started on
   * first use, a remote one is its own address.
   */
  async upstream(spec: BrowserSpec): Promise<string> {
    if (spec.kind === "remote") return spec.cdpUrl ?? ""
    const one = await this.start(spec)
    one.lastUsed = Date.now()
    return `http://127.0.0.1:${one.port}`
  }

  /** Counts a live client of a browser, so the idle stop waits for it. */
  open(id: string): () => void {
    const one = this.running.get(id)
    if (!one) return () => undefined
    one.clients += 1
    one.lastUsed = Date.now()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      one.clients -= 1
      one.lastUsed = Date.now()
    }
  }

  async start(spec: BrowserSpec): Promise<Running> {
    if (spec.kind === "remote") throw new BrowserError("a remote browser is not lasso's to start")
    const live = this.running.get(spec.id)
    if (live) return live
    const pending = this.starting.get(spec.id)
    if (pending) return pending
    const launch = this.launch(spec).finally(() => this.starting.delete(spec.id))
    this.starting.set(spec.id, launch)
    return launch
  }

  async stop(id: string): Promise<boolean> {
    const one = this.running.get(id)
    if (!one) return false
    this.running.delete(id)
    one.process.kill("SIGTERM")
    const done = await Promise.race([
      one.process.exited.then(() => true),
      sleep(5000).then(() => false),
    ])
    if (!done) one.process.kill("SIGKILL")
    await rm(join(this.profileDir(id), "lasso-browser.pid"), { force: true })
    this.options.log?.(`browser: stopped ${id}`)
    return true
  }

  async stopAll(): Promise<void> {
    clearInterval(this.reaper)
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)))
  }

  private reap(): void {
    const now = Date.now()
    for (const [id, one] of this.running) {
      const spec = this.store.get(id)
      if (!spec) {
        void this.stop(id)
        continue
      }
      if (
        spec.idleStopMinutes > 0 &&
        one.clients === 0 &&
        now - one.lastUsed > spec.idleStopMinutes * 60_000
      ) {
        void this.stop(id)
      }
    }
  }

  /**
   * A Chromium a previous lasso left holding the profile: stopped when that
   * lasso is gone, refused when another lasso still runs it.
   */
  private reclaim(profile: string): void {
    const file = join(profile, "lasso-browser.pid")
    let lines: Array<string>
    try {
      lines = readFileSync(file, "utf8")
        .split(/\s+/)
        .filter((one) => one !== "")
    } catch {
      return
    }
    const pid = Number(lines[0])
    if (!Number.isInteger(pid) || pid <= 1 || !pidAlive(pid) || !cmdline(pid).includes(profile)) {
      return
    }
    const owner = Number(lines[1])
    if (
      Number.isInteger(owner) &&
      owner > 1 &&
      owner !== process.pid &&
      pidAlive(owner) &&
      cmdline(owner).includes("lasso")
    ) {
      throw new BrowserError(
        `the profile ${profile} is in use by another lasso (pid ${owner})`,
        409,
      )
    }
    this.options.log?.(`browser: stopping a stale Chromium (pid ${pid}) left holding ${profile}`)
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // Gone meanwhile.
    }
  }

  private async launch(spec: BrowserSpec): Promise<Running> {
    const bin = findChrome(this.options.executable)
    if (!bin) {
      const why = "no Chromium found: install chromium or google-chrome, or set LASSO_CHROME"
      this.errors.set(spec.id, why)
      throw new BrowserError(why, 503)
    }
    const profile = this.profileDir(spec.id)
    mkdirSync(profile, { recursive: true, mode: 0o700 })
    this.reclaim(profile)
    const portFile = join(profile, "DevToolsActivePort")
    await rm(portFile, { force: true })
    await rm(join(profile, "SingletonLock"), { force: true })
    const version = this.options.spawn
      ? ""
      : await new Response(
          Bun.spawn([bin, "--version"], { stdout: "pipe", stderr: "ignore" }).stdout,
        )
          .text()
          .catch(() => "")
    const argv = [
      bin,
      ...chromeArgs(spec, profile, {
        root: process.getuid?.() === 0,
        ...(spec.headless && userAgentFor(version)
          ? { userAgent: userAgentFor(version) as string }
          : {}),
      }),
    ]
    const cap = this.options.cap ?? { cpu: "", mem: "" }
    const canScope = Bun.which("systemd-run") !== null && Boolean(process.env.XDG_RUNTIME_DIR)
    const command = cappedCommand(argv, cap, canScope)
    // Chromium's last words, kept to say why a launch failed.
    let said = ""
    const child = this.options.spawn
      ? this.options.spawn(command)
      : (() => {
          const spawned = Bun.spawn([...command], {
            stdout: "ignore",
            stderr: "pipe",
            stdin: "ignore",
          })
          void (async () => {
            const decoder = new TextDecoder()
            const reader = spawned.stderr.getReader()
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              said = (said + decoder.decode(value)).slice(-2000)
            }
          })().catch(() => undefined)
          return spawned
        })()
    writeFileSync(join(profile, "lasso-browser.pid"), `${child.pid}\n${process.pid}\n`, {
      mode: 0o600,
    })
    let exited = false
    void child.exited.then(() => {
      exited = true
      const one = this.running.get(spec.id)
      if (one?.process === child) this.running.delete(spec.id)
    })
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      if (exited) break
      const text = await readFile(portFile, "utf8").catch(() => "")
      if (text.includes("\n")) {
        try {
          const { port } = parseActivePort(text)
          const one: Running = { process: child, port, clients: 0, lastUsed: Date.now() }
          this.running.set(spec.id, one)
          this.errors.delete(spec.id)
          this.options.log?.(`browser: started ${spec.id} (pid ${child.pid}) on 127.0.0.1:${port}`)
          return one
        } catch {
          // Written halfway; read again.
        }
      }
      await sleep(100)
    }
    child.kill("SIGKILL")
    const last = said
      .split("\n")
      .map((one) => one.trim())
      .filter((one) => one !== "")
      .at(-1)
    const why =
      (exited
        ? "Chromium exited as it started"
        : "Chromium did not open its DevTools port in 20 s") +
      (last ? `: ${last.slice(0, 300)}` : "")
    this.errors.set(spec.id, why)
    throw new BrowserError(why, 503)
  }
}
