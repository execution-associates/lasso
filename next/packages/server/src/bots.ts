import { parseForward } from "./sandboxes.ts"
// Bots: long-lived Claude Code sessions lasso keeps running. A bot is a row
// (its folder, its machine, how to launch it) and, while it runs, a terminal
// carrying its name as a label. herdr-core never reruns a program, so lasso
// is what brings a bot back: after a crash, a reboot, or its own restart.
import type { Database } from "bun:sqlite"
import { isAbsolute } from "node:path"
import type { Bot, BotSpec, Fleet, Terminal } from "@lasso/protocol"
import type { BotEnvironment } from "./fnox.ts"

export const botLabel = "lasso.bot"

export class BotError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

interface Row {
  name: string
  folder: string
  machine: string | null
  model: string | null
  channel: string | null
  args: string
  autostart: number
  held: number
  started: number
  sandbox: number
  forwards: string
  /**
   * References (`op://…`, `env:NAME`, `fnox:NAME`, or a value as written)
   * from before a bot's environment was its fnox store. The first launch
   * writes each into the store and drops it; nothing else reads them.
   */
  env: string
  own_mcp_only: number
  profile: string | null
  channels: string
}

/** A bot's environment, its folder's fnox store (`fnox.ts`). */
export type Environment = Pick<
  BotEnvironment,
  "exists" | "list" | "set" | "get" | "remove" | "launch" | "portable"
>

/** What the supervisor needs from herdr-core, so tests can stand in for it. */
export interface Core {
  readonly connected: () => boolean
  readonly fleet: () => Fleet
  readonly run: (params: Record<string, unknown>) => Promise<{ address?: string }>
  readonly kill: (terminal: string) => Promise<void>
  readonly read: (terminal: string) => Promise<string>
  readonly keys: (terminal: string, keys: ReadonlyArray<string>) => Promise<void>
  /** Brings a bot's sandbox up and answers the machine it is. */
  readonly sandbox: (spec: BotSpec) => Promise<string>
  /**
   * Where the bot's session finds the lasso mod, as a path the bot itself
   * sees, or null when the mod is not installed. The mod is what makes the
   * gateway's skills native to Claude Code and what follows model profiles.
   */
  readonly mod: (spec: BotSpec) => Promise<string | null>
  /**
   * The bot's environment: driven on this machine for a bot here, inside its
   * sandbox for a sandboxed one. Undefined for a bot on another machine,
   * whose store is that machine's and which starts with what it has there.
   */
  readonly environment: (spec: BotSpec) => Environment | undefined
  /** Reads an `op://` or `env:` reference once, for the migration only. */
  readonly resolveOnce: (reference: string) => Promise<string>
}

/** The bot's folder as its sandbox sees it. */
export const sandboxFolder = "/home/dev/bot"

const nameRule = /^[a-z0-9][a-z0-9-]{0,30}$/
const channelRule = /^[a-z0-9][a-z0-9_-]{0,30}$/

const specOf = (row: Row): BotSpec => ({
  name: row.name,
  folder: row.folder,
  machine: row.machine,
  model: row.model,
  profile: row.profile,
  channel: row.channel,
  channels: JSON.parse(row.channels) as ReadonlyArray<string>,
  args: JSON.parse(row.args) as ReadonlyArray<string>,
  autostart: row.autostart === 1,
  sandbox: row.sandbox === 1,
  forwards: JSON.parse(row.forwards) as ReadonlyArray<number | string>,
  ownMcpOnly: row.own_mcp_only === 1,
})

/** Every channel of a bot, its main one first, each once. */
export const channelsOf = (spec: BotSpec): ReadonlyArray<string> => [
  ...new Set([...(spec.channel ? [spec.channel] : []), ...(spec.channels ?? [])]),
]

/** How a bot's session is started. A bot that has run before resumes its conversation. */
export function botArgv(
  spec: BotSpec,
  resume: boolean,
  mod: string | null = null,
): ReadonlyArray<string> {
  return [
    "claude",
    ...(resume ? ["--continue"] : []),
    ...(mod ? ["--plugin-dir", mod] : []),
    ...(spec.model ? ["--model", spec.model] : []),
    ...(channelsOf(spec).length > 0
      ? [
          "--dangerously-load-development-channels",
          ...channelsOf(spec).map((name) => `server:${name}`),
        ]
      : []),
    // The bot's folder is its working directory, on this machine or in its sandbox.
    ...(spec.ownMcpOnly ? ["--strict-mcp-config", "--mcp-config", ".mcp.json"] : []),
    ...spec.args,
  ]
}

interface Attempt {
  at: number
  resumed: boolean
  failures: number
  /** When the supervisor first saw this attempt's session gone. */
  goneAt?: number
}

export class Bots {
  private readonly attempts = new Map<string, Attempt>()
  /** Why each bot's last launch failed, until one takes. */
  private readonly errors = new Map<string, string>()
  // One launch per bot at a time: a second asker waits for the first.
  private readonly launching = new Map<string, Promise<string | null>>()
  private ticking = false

  constructor(
    private readonly db: Database,
    private readonly core: Core,
    private readonly now: () => number = Date.now,
    private readonly settle = 8000,
  ) {}

  list(): ReadonlyArray<Bot> {
    const rows = this.db.query<Row, []>("SELECT * FROM bots ORDER BY name").all()
    const fleet = this.core.fleet()
    return rows.map((row) => {
      const terminal = this.terminalOf(row.name, row.machine, fleet)
      return {
        ...specOf(row),
        held: row.held === 1,
        terminal: terminal?.address ?? null,
        status: terminal?.status ?? null,
        error: terminal ? null : (this.errors.get(row.name) ?? null),
      }
    })
  }

  /** One bot, as `list` shows it. */
  get(name: string): Bot {
    const found = this.list().find((one) => one.name === name)
    if (!found) throw new BotError("no such bot", 404)
    return found
  }

  /** A bot's settings. */
  spec(name: string): BotSpec {
    return specOf(this.row(name))
  }

  /** A bot's environment, or a refusal saying why lasso does not keep it. */
  environment(name: string): Environment {
    const spec = this.spec(name)
    const env = this.core.environment(spec)
    if (!env) {
      throw new BotError(
        `${name} runs on ${spec.machine}, which keeps its own fnox store; lasso keeps the stores of bots on this machine and in their own sandboxes`,
        409,
      )
    }
    return env
  }

  /** Creates a bot, or replaces the settings of the one with that name. */
  save(input: Partial<BotSpec>): BotSpec {
    const name = String(input.name ?? "")
    const folder = String(input.folder ?? "").trim()
    if (!nameRule.test(name)) {
      throw new BotError("a name is 1-31 of a-z, 0-9 and -, starting with a letter or digit", 400)
    }
    if (!isAbsolute(folder)) throw new BotError("the folder must be an absolute path", 400)
    const channel = input.channel ? String(input.channel) : null
    if (channel !== null && !channelRule.test(channel)) {
      throw new BotError("the channel is the name of a server in the bot's .mcp.json", 400)
    }
    const channels = (Array.isArray(input.channels) ? input.channels : []).map(String)
    if (channels.some((one) => !channelRule.test(one))) {
      throw new BotError("a channel is the name of a server in the bot's .mcp.json", 400)
    }
    const args = Array.isArray(input.args) ? input.args.map(String) : []
    const sandbox = input.sandbox === true
    const forwards = (Array.isArray(input.forwards) ? input.forwards : []).map((one) =>
      typeof one === "string" && !/^\d+$/.test(one) ? one : Number(one),
    )
    if (forwards.some((one) => parseForward(one) === null)) {
      throw new BotError("a forward is a port number, or PORT:HOST:HOSTPORT", 400)
    }
    const profile = input.profile ? String(input.profile) : null
    if (profile !== null && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(profile)) {
      throw new BotError("a profile is a profile's name, or none", 400)
    }
    // A bot's environment is its fnox store, set through its own routes: a
    // settings save never touches it, nor the references a bot from before
    // still has waiting to be moved into its store.
    this.db
      .query(
        `INSERT INTO bots (name, folder, machine, model, channel, args, autostart, sandbox,
           forwards, own_mcp_only, profile, channels, created_ms)
         VALUES ($name, $folder, $machine, $model, $channel, $args, $autostart, $sandbox,
           $forwards, $ownMcpOnly, $profile, $channels, $now)
         ON CONFLICT (name) DO UPDATE SET folder = $folder, machine = $machine, model = $model,
           channel = $channel, args = $args, autostart = $autostart, sandbox = $sandbox,
           forwards = $forwards, own_mcp_only = $ownMcpOnly, profile = $profile, channels = $channels`,
      )
      .run({
        name,
        folder,
        // A sandboxed bot's machine is its sandbox, whatever was asked.
        machine: sandbox ? `lasso-bot-${name}` : input.machine ? String(input.machine) : null,
        model: input.model ? String(input.model) : null,
        channel,
        args: JSON.stringify(args),
        autostart: input.autostart === false ? 0 : 1,
        sandbox: sandbox ? 1 : 0,
        forwards: JSON.stringify(forwards),
        ownMcpOnly: input.ownMcpOnly === false ? 0 : 1,
        profile,
        channels: JSON.stringify(channels),
        now: this.now(),
      })
    return specOf(this.row(name))
  }

  async remove(name: string): Promise<void> {
    await this.stop(name)
    this.db.query("DELETE FROM bots WHERE name = $name").run({ name })
    this.attempts.delete(name)
    this.errors.delete(name)
  }

  /**
   * Restarts a bot: its session ends and it comes back resumed. A held bot is
   * started again, since a restart is asking for it to run.
   */
  async restart(name: string): Promise<string | null> {
    const row = this.row(name)
    this.db.query("UPDATE bots SET held = 1 WHERE name = $name").run({ name })
    const terminal = this.terminalOf(name, row.machine, this.core.fleet())
    if (terminal) await this.core.kill(terminal.address)
    return this.start(name)
  }

  /**
   * Makes a bot on this machine a sandboxed one, stopped: its settings say
   * `sandbox` and its store, which travels with its folder, must be one a
   * sandbox can decrypt. Whoever asked starts it again once whatever it is
   * connected to has been pointed into the sandbox.
   */
  async toSandbox(name: string): Promise<BotSpec> {
    const spec = this.spec(name)
    if (spec.sandbox) throw new BotError(`${name} is already in its own sandbox`, 409)
    if (spec.machine !== null) {
      throw new BotError(
        `${name} runs on ${spec.machine}; only a bot on this machine moves into a sandbox`,
        409,
      )
    }
    const pending = Object.keys(JSON.parse(this.row(name).env) as Record<string, string>)
    if (pending.length > 0) await this.migrate(this.row(name), spec)
    const env = this.core.environment(spec)
    const refusal = await env?.portable()
    if (refusal) throw new BotError(`${name}: ${refusal}`, 409)
    await this.stop(name)
    return this.save({ ...spec, sandbox: true })
  }

  /** Starts a bot now and lets the supervisor keep it running again. */
  async start(name: string): Promise<string | null> {
    const row = this.row(name)
    this.db.query("UPDATE bots SET held = 0 WHERE name = $name").run({ name })
    const inFlight = this.launching.get(name)
    if (inFlight) return inFlight
    this.attempts.delete(name)
    const address = await this.launch(row)
    if (this.attempts.get(name)?.resumed) void this.startFresh(name)
    return address
  }

  // A resume with no conversation left dies within seconds. The supervisor
  // retries only bots it keeps running, so a start asked for by hand checks
  // once and starts fresh.
  private async startFresh(name: string): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, this.settle))
    const row = this.db.query<Row, [string]>("SELECT * FROM bots WHERE name = ?").get(name)
    if (!row || row.held === 1) return
    if (this.terminalOf(name, row.machine, this.core.fleet())) return
    await this.launch(row).catch(() => null)
  }

  /** Stops a bot and holds it: the supervisor leaves a held bot alone. */
  async stop(name: string): Promise<void> {
    const row = this.row(name)
    this.db.query("UPDATE bots SET held = 1 WHERE name = $name").run({ name })
    const terminal = this.terminalOf(name, row.machine, this.core.fleet())
    if (terminal) await this.core.kill(terminal.address)
  }

  /**
   * One pass of the supervisor: every bot that should be running and is not
   * gets started, each on its own backoff (2s doubling to 60s) so a bot that
   * cannot start does not spin.
   */
  async tick(): Promise<void> {
    if (this.ticking || !this.core.connected()) return
    this.ticking = true
    try {
      const fleet = this.core.fleet()
      // A held bot seen running was launched while it was being stopped.
      for (const row of this.db.query<Row, []>("SELECT * FROM bots WHERE held = 1").all()) {
        const terminal = this.terminalOf(row.name, row.machine, fleet)
        if (terminal && !this.launching.has(row.name)) {
          await this.core.kill(terminal.address).catch(() => undefined)
        }
      }
      const rows = this.db
        .query<Row, []>("SELECT * FROM bots WHERE autostart = 1 AND held = 0")
        .all()
      for (const row of rows) {
        const attempt = this.attempts.get(row.name)
        if (this.terminalOf(row.name, row.machine, fleet)) {
          // Up for a minute means the last start took.
          if (attempt && this.now() - attempt.at > 60_000) attempt.failures = 0
          continue
        }
        if (attempt) attempt.goneAt ??= this.now()
        const wait = attempt ? Math.min(2000 * 2 ** attempt.failures, 60_000) : 0
        if (attempt && this.now() - attempt.at < wait) continue
        await this.launch(row).catch(() => null)
      }
    } finally {
      this.ticking = false
    }
  }

  private row(name: string): Row {
    const row = this.db.query<Row, { name: string }>("SELECT * FROM bots WHERE name = $name").get({
      name,
    })
    if (!row) throw new BotError("no such bot", 404)
    return row
  }

  private terminalOf(name: string, machine: string | null, fleet: Fleet): Terminal | undefined {
    return fleet.terminals.find(
      (terminal) =>
        terminal.live &&
        terminal.labels[botLabel] === name &&
        (machine === null
          ? !terminal.address.includes("/")
          : terminal.address.startsWith(`${machine}/`)),
    )
  }

  private launch(row: Row): Promise<string | null> {
    const inFlight = this.launching.get(row.name)
    if (inFlight) return inFlight
    const launch = this.launchOnce(row)
      .then(
        (address) => {
          this.errors.delete(row.name)
          return address
        },
        (error: unknown) => {
          this.errors.set(row.name, error instanceof Error ? error.message : "could not start")
          throw error
        },
      )
      .finally(() => this.launching.delete(row.name))
    this.launching.set(row.name, launch)
    return launch
  }

  private async launchOnce(row: Row): Promise<string | null> {
    const running = this.terminalOf(row.name, row.machine, this.core.fleet())
    if (running) return running.address
    const previous = this.attempts.get(row.name)
    // A resume that died at once had no conversation to resume: start fresh.
    // At once means before it was seen gone, however long the backoff since.
    const diedResuming =
      previous !== undefined &&
      previous.resumed &&
      (previous.goneAt ?? this.now()) - previous.at < 20_000
    const resume = row.started === 1 && !diedResuming
    const attempt: Attempt = {
      at: this.now(),
      resumed: resume,
      failures: (previous?.failures ?? -1) + 1,
    }
    this.attempts.set(row.name, attempt)
    const spec = specOf(row)
    const machine = spec.sandbox ? await this.core.sandbox(spec) : row.machine
    await this.migrate(row, spec)
    // Its environment is its fnox store: the session runs under `fnox exec`.
    const store = await this.core.environment(spec)?.launch()
    const params: Record<string, unknown> = {
      argv: [
        ...(store?.argv ?? []),
        ...botArgv(spec, resume, await this.core.mod(spec).catch(() => null)),
      ],
      cwd: spec.sandbox ? sandboxFolder : row.folder,
      labels: { "lasso.kind": "bot", [botLabel]: row.name },
    }
    if (machine) params.on = machine
    const env: Record<string, string> = { ...store?.env }
    // The mod follows this profile for the bot's session instead of the active one.
    if (spec.profile) env.LASSO_MODEL_PROFILE = spec.profile
    if (Object.keys(env).length > 0) params.env = env
    const ran = await this.core.run(params)
    this.db.query("UPDATE bots SET started = 1 WHERE name = $name").run({ name: row.name })
    // Stopped while this launch was on its way: it does not stay up.
    const now = this.db.query<Row, [string]>("SELECT * FROM bots WHERE name = ?").get(row.name)
    if (ran.address && (!now || now.held === 1)) {
      await this.core.kill(ran.address).catch(() => undefined)
      return null
    }
    if (ran.address && channelsOf(spec).length > 0) void this.confirmChannel(ran.address)
    return ran.address ?? null
  }

  /**
   * Moves the references a bot had from before into its fnox store, once:
   * each is read, written into the store under its variable's name, and
   * dropped, one at a time, so a failure keeps only what is still to move.
   * `fnox:NAME` is already in the store; under another name it is copied. A
   * value that was written as it is goes in as not secret. An `op://` value
   * is copied, so it no longer follows 1Password when it changes there.
   */
  private async migrate(row: Row, spec: BotSpec): Promise<void> {
    const pending = JSON.parse(row.env) as Record<string, string>
    if (Object.keys(pending).length === 0) return
    const env = this.core.environment(spec)
    if (!env) {
      throw new BotError(
        `${row.name} still has environment references (${Object.keys(pending).join(", ")}) from before its environment was its fnox store, and it runs on ${row.machine}, where lasso does not keep stores: put them in its fnox store there`,
        409,
      )
    }
    const keep = (left: Record<string, string>) =>
      this.db
        .query("UPDATE bots SET env = $env WHERE name = $name")
        .run({ name: row.name, env: JSON.stringify(left) })
    for (const [name, reference] of Object.entries(pending)) {
      if (reference.startsWith("fnox:") && reference.slice(5) !== name) {
        await env.set(name, await env.get(reference.slice(5)), true)
      } else if (reference.startsWith("op://") || reference.startsWith("env:")) {
        await env.set(name, await this.core.resolveOnce(reference), true)
      } else if (!reference.startsWith("fnox:")) {
        await env.set(name, reference, false)
      }
      delete pending[name]
      keep(pending)
    }
    row.env = "{}"
  }

  // Loading a development channel opens a warning that reports no status and
  // waits for Enter with "I am using this for local development" selected.
  private async confirmChannel(address: string): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const screen = await this.core.read(address).catch(() => "")
      if (screen.includes("I am using this for local development")) {
        await this.core.keys(address, ["enter"]).catch(() => undefined)
        return
      }
      if (screen.includes("Channels (experimental)")) return
    }
  }
}
