// Bots: long-lived Claude Code sessions lasso keeps running. A bot is a row
// (its folder, its machine, how to launch it) and, while it runs, a terminal
// carrying its name as a label. herdr-core never reruns a program, so lasso
// is what brings a bot back: after a crash, a reboot, or its own restart.
import type { Database } from "bun:sqlite"
import { isAbsolute } from "node:path"
import type { Bot, BotSpec, Fleet, Terminal } from "@lasso/protocol"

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
  env: string
  shell_sandbox: number
  shell_hosts: string
  own_mcp_only: number
  profile: string | null
  channels: string
}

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
  /** Turns a bot's env references into values, at launch and nowhere else. */
  readonly resolve: (
    env: Readonly<Record<string, string>>,
    folder: string,
  ) => Promise<Record<string, string>>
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
  forwards: JSON.parse(row.forwards) as ReadonlyArray<number>,
  env: JSON.parse(row.env) as Record<string, string>,
  ownMcpOnly: row.own_mcp_only === 1,
  shellSandbox: row.shell_sandbox === 1,
  shellHosts: JSON.parse(row.shell_hosts) as ReadonlyArray<string>,
})

// Where credentials live in a home directory. A sandboxed shell command may
// not read these, whatever else of the machine it can.
const credentialPaths = [
  "~/.ssh",
  "~/.aws",
  "~/.gnupg",
  "~/.kube",
  "~/.netrc",
  "~/.docker",
  "~/.cloudflared",
  "~/.config/op",
  "~/.config/gh",
  "~/.config/gcloud",
  "~/.config/fnox",
  "~/.config/rclone",
  "~/.claude/.credentials.json",
  "~/.lasso",
]

/**
 * Claude Code's settings for a bot whose shell commands are sandboxed. The
 * sandbox must start or the command fails, a command cannot be retried
 * outside it, and only the named hosts are reachable: in bypass mode an
 * unlisted host would otherwise be allowed without anyone being asked.
 */
export function shellSandboxSettings(spec: BotSpec): Record<string, unknown> {
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      network: { strictAllowlist: true, allowedDomains: [...spec.shellHosts] },
      filesystem: { denyRead: credentialPaths },
      credentials: {
        envVars: Object.keys(spec.env).map((name) => ({ name, mode: "deny" })),
      },
    },
  }
}

/** Every channel of a bot, its main one first, each once. */
export const channelsOf = (spec: BotSpec): ReadonlyArray<string> => [
  ...new Set([...(spec.channel ? [spec.channel] : []), ...(spec.channels ?? [])]),
]

/** How a bot is launched. A bot that has run before resumes its conversation. */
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
    ...(spec.shellSandbox ? ["--settings", JSON.stringify(shellSandboxSettings(spec))] : []),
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
      }
    })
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
    const forwards = (Array.isArray(input.forwards) ? input.forwards : []).map(Number)
    if (forwards.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) {
      throw new BotError("a forward is a port number", 400)
    }
    const profile = input.profile ? String(input.profile) : null
    if (profile !== null && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(profile)) {
      throw new BotError("a profile is a profile's name, or none", 400)
    }
    const shellHosts = (Array.isArray(input.shellHosts) ? input.shellHosts : []).map(String)
    // A bare `*` would allow every host, which is the opposite of the point.
    if (shellHosts.some((host) => !/^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i.test(host))) {
      throw new BotError("a shell host is a name such as github.com or *.npmjs.org", 400)
    }
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(input.env ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        throw new BotError(`${key} is not an environment variable name`, 400)
      }
      env[key] = String(value)
    }
    this.db
      .query(
        `INSERT INTO bots (name, folder, machine, model, channel, args, autostart, sandbox,
           forwards, env, shell_sandbox, shell_hosts, own_mcp_only, profile, channels, created_ms)
         VALUES ($name, $folder, $machine, $model, $channel, $args, $autostart, $sandbox,
           $forwards, $env, $shellSandbox, $shellHosts, $ownMcpOnly, $profile, $channels, $now)
         ON CONFLICT (name) DO UPDATE SET folder = $folder, machine = $machine, model = $model,
           channel = $channel, args = $args, autostart = $autostart, sandbox = $sandbox,
           forwards = $forwards, env = $env, shell_sandbox = $shellSandbox,
           shell_hosts = $shellHosts, own_mcp_only = $ownMcpOnly, profile = $profile, channels = $channels`,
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
        env: JSON.stringify(env),
        shellSandbox: input.shellSandbox === true ? 1 : 0,
        shellHosts: JSON.stringify(shellHosts),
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
    const launch = this.launchOnce(row).finally(() => this.launching.delete(row.name))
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
    const params: Record<string, unknown> = {
      argv: botArgv(spec, resume, await this.core.mod(spec).catch(() => null)),
      cwd: spec.sandbox ? sandboxFolder : row.folder,
      labels: { "lasso.kind": "bot", [botLabel]: row.name },
    }
    if (machine) params.on = machine
    const env = await this.core.resolve(spec.env, row.folder)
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
