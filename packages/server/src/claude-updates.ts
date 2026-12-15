// Daily Claude Code updates for bots. Claude Code's native install updates
// itself in the background (a new ~/.local/share/claude/versions/<X.Y.Z> and
// the `claude` link moved onto it, every few days), but a running session keeps the version it started with until it
// restarts, and a bot runs for weeks. With this setting on, once a day at a
// time of day the person picks, in a zone they pick, lasso restarts each
// claude bot whose host has a strictly newer Claude Code installed than the
// one it runs, through the bots' own restart (the same session, the alerts'
// restart grace). Auto-update keeps the install current, so lasso never runs
// `claude update` itself: it compares what runs with what is installed, and
// shows the newest released only for the eye.
//
// Nothing here reads a screen. The running version is Claude Code's own
// record of the process (~/.claude/sessions/<pid>.json, "version"), the pid
// being the bot terminal's claude: its foreground process, or that process's
// claude child under the fnox/mise wrapper, as transcript.ts finds it; where
// that record is missing, the binary the process runs
// (/proc/<pid>/exe -> …/versions/<X.Y.Z>). The installed version is `claude
// --version` in the login shell a bot's launch uses on its machine. Whether a
// bot is idle is herdr-core's status only (idle or done), never a guess.
//
// A bot busy at the chosen time is tried again every minute for three hours
// (`windowMs`); one still busy then waits for the next day. One bot restarts
// per minute, so a fleet behind the same version does not all go down at once.
import type { Db } from "@lasso/chat-server/pg"
import type { Bot } from "@lasso/protocol"

export const settingsKey = "claude_updates"
export const defaultTime = "04:00"
/** How long after the chosen time a busy bot is waited for. */
export const windowMs = 3 * 60 * 60 * 1000
/** How long a machine's installed version is known for. */
const installedTtlMs = 5 * 60 * 1000
/** How long the newest released version is known for. */
const latestTtlMs = 60 * 60 * 1000
/** The native installer's channel (`claude update` reads the same). */
export const latestUrl =
  "https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases/latest"

const timeRule = /^([01][0-9]|2[0-3]):[0-5][0-9]$/
const versionRule = /(\d+)\.(\d+)\.(\d+)/

export interface UpdateSettings {
  readonly enabled: boolean
  /** HH:MM on a 24-hour clock, in `timezone`. */
  readonly time: string
  /** An IANA name, e.g. America/Los_Angeles. */
  readonly timezone: string
}

export class UpdateError extends Error {}

/** Whether `name` is an IANA zone this runtime knows. */
export const validZone = (name: string): boolean => {
  if (name.trim() === "") return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name })
    return true
  } catch {
    return false
  }
}

/** This machine's zone: $TZ when it is one, else what the runtime resolves, else UTC. */
export const localZone = (): string => {
  const tz = (process.env.TZ ?? "").replace(/^:/, "")
  if (tz !== "" && validZone(tz)) return tz
  const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone
  return resolved && validZone(resolved) ? resolved : "UTC"
}

/** The version in a line (`2.1.332 (Claude Code)`, `…/versions/2.1.332`), or undefined. */
export const versionIn = (text: string | undefined): string | undefined => {
  const found = text ? versionRule.exec(text) : null
  return found ? `${found[1]}.${found[2]}.${found[3]}` : undefined
}

/** Whether version `a` is strictly newer than `b`. */
export const newer = (a: string | undefined, b: string | undefined): boolean => {
  const x = versionRule.exec(a ?? "")
  const y = versionRule.exec(b ?? "")
  if (!x || !y) return false
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i])
    if (d !== 0) return d > 0
  }
  return false
}

/** The wall clock in `zone` at `now`: the date and minutes since midnight. */
const wallClock = (now: number, zone: string): { date: string; minutes: number } => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(now))
      .map((part) => [part.type, part.value]),
  ) as Record<string, string>
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute) + Number(parts.second) / 60,
  }
}

const dayBefore = (date: string): string => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
}

const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

/**
 * The day whose window `now` is inside (its date in the zone), or undefined
 * outside every window or while the setting is off. A window that opens late
 * in the evening runs past midnight and still belongs to its own day.
 */
export const dueDay = (settings: UpdateSettings, now: number): string | undefined => {
  if (!settings.enabled || !timeRule.test(settings.time) || !validZone(settings.timezone)) {
    return undefined
  }
  const clock = wallClock(now, settings.timezone)
  const since = clock.minutes - minutesOf(settings.time)
  const window = windowMs / 60_000
  if (since >= 0 && since < window) return clock.date
  if (since < 0 && since + 1440 < window) return dayBefore(clock.date)
  return undefined
}

/** When the next window opens, to the minute (a DST change that day may move it an hour). */
export const nextRun = (settings: UpdateSettings, now: number): number | undefined => {
  if (!timeRule.test(settings.time) || !validZone(settings.timezone)) return undefined
  const clock = wallClock(now, settings.timezone)
  let ahead = minutesOf(settings.time) - clock.minutes
  if (ahead <= 0) ahead += 1440
  return Math.round((now + ahead * 60_000) / 60_000) * 60_000
}

/** The bot's claude as its machine reports it: which process, and the version it runs. */
export interface Running {
  readonly pid: number
  readonly version: string | undefined
  /** Where the version came from: Claude Code's own record, or the binary it runs. */
  readonly source: "session" | "exe" | undefined
  /** The session it runs, which a restart resumes. */
  readonly session: string | undefined
}

/**
 * `sh -c` with the terminal's foreground pid and name: the claude process (the
 * foreground itself, or its claude child under a wrapper), then Claude Code's
 * record of it and the binary it runs. Exit 3: no claude there.
 */
export const runningScript = [
  'p="$1"',
  'if [ "$2" != claude ]; then p=$(pgrep -P "$1" -x claude | head -n 1); fi',
  '[ -n "$p" ] || exit 3',
  "printf 'pid %s\\n' \"$p\"",
  'f="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/sessions/$p.json"',
  "[ -r \"$f\" ] && { printf 'session '; tr -d '\\n' < \"$f\"; printf '\\n'; }",
  'e=$(readlink "/proc/$p/exe" 2>/dev/null) && printf \'exe %s\\n\' "$e"',
  "exit 0",
].join("\n")

/** What `runningScript` printed, read. The record wins over the binary: it holds for npm installs too. */
export const parseRunning = (out: string): Running | undefined => {
  let pid = Number.NaN
  let record: { pid?: unknown; version?: unknown; sessionId?: unknown } = {}
  let exe: string | undefined
  for (const line of out.split("\n")) {
    if (line.startsWith("pid ")) pid = Number(line.slice(4).trim())
    else if (line.startsWith("session ")) {
      try {
        record = JSON.parse(line.slice(8)) as typeof record
      } catch {
        // Being written: the binary still says.
      }
    } else if (line.startsWith("exe ")) exe = line.slice(4).trim()
  }
  if (!Number.isInteger(pid) || pid <= 0) return undefined
  // A record left by an earlier process of the same pid is not this one's.
  const own = record.pid === undefined || record.pid === pid
  const fromRecord =
    own && typeof record.version === "string" ? versionIn(record.version) : undefined
  // Only a versioned binary says its version (a node running cli.js does not).
  const fromExe = exe && /\/versions\/\d+\.\d+\.\d+/.test(exe) ? versionIn(exe) : undefined
  const session =
    own && typeof record.sessionId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(record.sessionId)
      ? record.sessionId
      : undefined
  return {
    pid,
    version: fromRecord ?? fromExe,
    source: fromRecord ? "session" : fromExe ? "exe" : undefined,
    session,
  }
}

/** `bash -lic` as a bot's launch has it, so the claude found is the one a restart runs. */
export const installedArgv: ReadonlyArray<string> = [
  "bash",
  "-lic",
  "claude --version 2>/dev/null </dev/null",
]

/** What the daily run would do with a bot now, and why. */
export type Verdict =
  | "restart" // behind and idle: restart it
  | "busy" // behind, but mid-turn or waiting on its person: try again later
  | "current" // runs what is installed
  | "stopped" // not running, stopped or held: left alone
  | "unknown" // a version could not be told

/** herdr-core's word for a bot between turns. */
export const idleStates: ReadonlySet<string> = new Set(["idle", "done"])

/** The decision, on what was read: herdr-core's status, the running and the installed version. */
export const decide = (
  bot: Pick<Bot, "held" | "terminal" | "status" | "hold">,
  running: string | undefined,
  installed: string | undefined,
): { verdict: Verdict; reason: string } => {
  if (bot.held) return { verdict: "stopped", reason: "stopped" }
  if (bot.hold) return { verdict: "stopped", reason: "held" }
  if (bot.terminal === null) return { verdict: "stopped", reason: "not running" }
  if (!running) return { verdict: "unknown", reason: "its Claude Code version cannot be told" }
  if (!installed) {
    return { verdict: "unknown", reason: "the installed Claude Code cannot be told" }
  }
  if (!newer(installed, running)) return { verdict: "current", reason: `runs ${running}` }
  const state = bot.status?.state
  if (state !== undefined && idleStates.has(state)) {
    return { verdict: "restart", reason: `runs ${running}, ${installed} is installed` }
  }
  return {
    verdict: "busy",
    reason:
      state === undefined
        ? `runs ${running}; herdr-core reports no status yet`
        : state === "blocked"
          ? `runs ${running}; waiting on its person`
          : `runs ${running}; mid-turn`,
  }
}

/** One bot as the check saw it. */
export interface BotCheck {
  readonly name: string
  readonly machine: string | null
  readonly running: string | null
  /** Where `running` came from: Claude Code's session record or the binary. */
  readonly source: "session" | "exe" | null
  readonly installed: string | null
  readonly latest: string | null
  /** herdr-core's status word, as decided on. */
  readonly status: string | null
  readonly would: Verdict
  readonly reason: string
  /** The last update restart: from, to, when (ISO). */
  readonly updated: { readonly from: string; readonly to: string; readonly at: string } | null
  readonly checkedAt: string | null
}

export interface UpdatesView extends UpdateSettings {
  /** When the next window opens (ISO), while on. */
  readonly nextRun: string | null
  /** Today's window is open now. */
  readonly inWindow: boolean
  readonly windowMinutes: number
  readonly latest: string | null
  readonly bots: ReadonlyArray<BotCheck>
}

export interface UpdateDeps {
  readonly db: Db
  readonly bots: () => Promise<ReadonlyArray<Bot>>
  /** The bots' own restart, onto the session given (bots.ts). */
  readonly restart: (name: string, session: string | undefined) => Promise<unknown>
  /** A terminal's foreground process (herdr-core's terminal.get). */
  readonly foreground: (
    terminal: string,
  ) => Promise<{ readonly pid?: number; readonly name?: string } | undefined>
  /** argv on a machine (null: this one), herdr-core's machine.exec: its code and stdout as text. */
  readonly exec: (
    machine: string | null,
    argv: ReadonlyArray<string>,
  ) => Promise<{ readonly code: number | null; readonly stdout: string }>
  /** The newest released Claude Code; undefined when it cannot be read. */
  readonly latest?: () => Promise<string | undefined>
  readonly now?: () => number
  readonly log?: (line: string) => void
}

interface UpdateRow {
  bot: string
  running: string | null
  source: string | null
  installed: string | null
  latest: string | null
  checked_ms: number | null
  day: string | null
  updated_from: string | null
  updated_to: string | null
  updated_ms: number | null
  note: string | null
}

export interface ClaudeCode {
  running: string | null
  installed: string | null
  latest: string | null
  checkedAt: string | null
  updated: { from: string; to: string; at: string } | null
}

const claudeCode = (row: UpdateRow): ClaudeCode => ({
  running: row.running,
  installed: row.installed,
  latest: row.latest,
  checkedAt: row.checked_ms ? new Date(row.checked_ms).toISOString() : null,
  updated:
    row.updated_from && row.updated_to && row.updated_ms
      ? {
          from: row.updated_from,
          to: row.updated_to,
          at: new Date(row.updated_ms).toISOString(),
        }
      : null,
})

/** Every bot's Claude Code as the last check saw it, for its page (bots.ts reads it). */
export const claudeCodes = async (db: Db): Promise<ReadonlyMap<string, ClaudeCode>> =>
  new Map(
    (await db.all<UpdateRow>("SELECT * FROM bot_claude_updates")).map((row) => [
      row.bot,
      claudeCode(row),
    ]),
  )

/** A bot's Claude Code as the last check saw it. */
export const claudeCodeOf = async (db: Db, name: string): Promise<ClaudeCode | null> => {
  const row = await db.get<UpdateRow>("SELECT * FROM bot_claude_updates WHERE bot = ?", name)
  return row ? claudeCode(row) : null
}

export class ClaudeUpdates {
  private readonly installedOn = new Map<string, { at: number; version: string | undefined }>()
  private latestKnown: { at: number; version: string | undefined } | undefined
  private ticking = false

  constructor(private readonly deps: UpdateDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  async settings(): Promise<UpdateSettings> {
    const row = await this.deps.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      settingsKey,
    )
    let stored: Partial<UpdateSettings> = {}
    try {
      stored = row ? (JSON.parse(row.value) as Partial<UpdateSettings>) : {}
    } catch {
      // Unreadable: off, with the defaults, until set again.
    }
    return {
      enabled: stored.enabled === true,
      time:
        typeof stored.time === "string" && timeRule.test(stored.time) ? stored.time : defaultTime,
      timezone:
        typeof stored.timezone === "string" && validZone(stored.timezone)
          ? stored.timezone
          : localZone(),
    }
  }

  /** Changes what is given; the rest stays. */
  update(change: Partial<UpdateSettings>): Promise<UpdateSettings> {
    // Read, change, write together: two changes at once each keep the other's.
    return this.deps.db.tx(async () => {
      const next = { ...(await this.settings()) }
      if (change.enabled !== undefined) next.enabled = change.enabled === true
      if (change.time !== undefined) {
        const time = String(change.time).trim()
        if (!timeRule.test(time))
          throw new UpdateError("time: HH:MM on a 24-hour clock, e.g. 04:00")
        next.time = time
      }
      if (change.timezone !== undefined) {
        const zone = String(change.timezone).trim()
        if (!validZone(zone)) {
          throw new UpdateError("timezone: an IANA name such as America/Los_Angeles or UTC")
        }
        next.timezone = zone
      }
      await this.deps.db.run(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        settingsKey,
        JSON.stringify(next),
      )
      return next
    })
  }

  /** The version the bot's claude runs, read from its machine; undefined when there is none to read. */
  async running(bot: Bot): Promise<Running | undefined> {
    if (bot.terminal === null) return undefined
    const fg = await this.deps.foreground(bot.terminal).catch(() => undefined)
    if (!fg || typeof fg.pid !== "number" || !Number.isInteger(fg.pid)) return undefined
    const ran = await this.deps
      .exec(machineOf(bot.terminal), [
        "sh",
        "-c",
        runningScript,
        "sh",
        String(fg.pid),
        fg.name ?? "",
      ])
      .catch(() => undefined)
    return ran?.code === 0 ? parseRunning(ran.stdout) : undefined
  }

  /** The Claude Code a launch on the machine runs now, known for five minutes. */
  async installed(machine: string | null): Promise<string | undefined> {
    const key = machine ?? ""
    const known = this.installedOn.get(key)
    if (known && this.now() - known.at < installedTtlMs) return known.version
    const ran = await this.deps.exec(machine, installedArgv).catch(() => undefined)
    const version = ran?.code === 0 ? versionIn(ran.stdout) : undefined
    this.installedOn.set(key, { at: this.now(), version })
    return version
  }

  async latest(): Promise<string | undefined> {
    if (!this.deps.latest) return undefined
    if (this.latestKnown && this.now() - this.latestKnown.at < latestTtlMs) {
      return this.latestKnown.version
    }
    const version = versionIn(await this.deps.latest().catch(() => undefined))
    this.latestKnown = { at: this.now(), version }
    return version
  }

  private record(name: string): Promise<UpdateRow | undefined> {
    return this.deps.db.get<UpdateRow>("SELECT * FROM bot_claude_updates WHERE bot = ?", name)
  }

  private async save(name: string, change: Partial<Omit<UpdateRow, "bot">>): Promise<void> {
    const keys = Object.keys(change)
    if (keys.length === 0) return
    await this.deps.db.run(
      `INSERT INTO bot_claude_updates (bot, ${keys.join(", ")}) VALUES (?, ${keys.map(() => "?").join(", ")})
       ON CONFLICT (bot) DO UPDATE SET ${keys.map((key) => `${key} = excluded.${key}`).join(", ")}`,
      name,
      ...keys.map((key) => (change as Record<string, string | number | null>)[key] ?? null),
    )
  }

  /** Reads one bot and decides, saving what was read for its page. */
  private async check(
    bot: Bot,
    latest: string | undefined,
  ): Promise<BotCheck & { session?: string }> {
    const machine = bot.machine
    const running = bot.terminal === null ? undefined : await this.running(bot)
    const installed =
      bot.terminal === null ? undefined : await this.installed(machineOf(bot.terminal))
    const { verdict, reason } = decide(bot, running?.version, installed)
    const at = this.now()
    if (running?.version || installed) {
      await this.save(bot.name, {
        running: running?.version ?? null,
        source: running?.source ?? null,
        installed: installed ?? null,
        latest: latest ?? null,
        checked_ms: at,
      })
    }
    const row = await this.record(bot.name)
    return {
      name: bot.name,
      machine,
      running: running?.version ?? null,
      source: running?.source ?? null,
      installed: installed ?? null,
      latest: latest ?? null,
      status: bot.status?.state ?? null,
      would: verdict,
      reason,
      updated:
        row?.updated_from && row.updated_to && row.updated_ms
          ? {
              from: row.updated_from,
              to: row.updated_to,
              at: new Date(row.updated_ms).toISOString(),
            }
          : null,
      checkedAt: row?.checked_ms ? new Date(row.checked_ms).toISOString() : null,
      ...(running?.session ? { session: running.session } : {}),
    }
  }

  /** The setting, the next run, and, with `withBots`, every bot read now and what the run would do: a dry run. */
  async view(withBots = true): Promise<UpdatesView> {
    const settings = await this.settings()
    const now = this.now()
    const latest = withBots ? await this.latest() : this.latestKnown?.version
    const bots: Array<BotCheck> = []
    if (withBots) {
      for (const bot of await this.deps.bots()) {
        const { session: _session, ...seen } = await this.check(bot, latest)
        bots.push(seen)
      }
    }
    const next = settings.enabled ? nextRun(settings, now) : undefined
    return {
      ...settings,
      nextRun: next === undefined ? null : new Date(next).toISOString(),
      inWindow: dueDay(settings, now) !== undefined,
      windowMinutes: windowMs / 60_000,
      latest: latest ?? null,
      bots,
    }
  }

  /**
   * One pass of the daily run, on the runner lease's holder, every minute:
   * inside the day's window, each bot not yet done for the day is read; one
   * that runs what is installed is done, and the first behind and idle is
   * restarted onto its own session, and done. Stopped, held and busy bots are
   * read again on the next pass.
   */
  async tick(): Promise<void> {
    const day = dueDay(await this.settings(), this.now())
    if (day !== undefined) await this.pass(day)
  }

  /**
   * The pass of `tick` for the day whose window opens at `at` (the daily
   * schedule's time, durable.ts), when that window is the one open now.
   * Whether a bot is left to do that day: the schedule passes again a
   * minute later while one is.
   */
  async passAt(at: number): Promise<boolean> {
    const settings = await this.settings()
    const day = dueDay(settings, this.now())
    if (day === undefined || day !== dueDay(settings, at)) return false
    return await this.pass(day)
  }

  /** One pass over the bots for `day`; whether one is left to do. */
  private async pass(day: string): Promise<boolean> {
    if (this.ticking) return true
    this.ticking = true
    let left = false
    try {
      const latest = await this.latest()
      for (const bot of await this.deps.bots()) {
        const done = await this.record(bot.name)
        if (done?.day === day) {
          // Restarted today: read what it runs now, so its page says the new version.
          if (done.updated_to && done.running !== done.updated_to && bot.terminal !== null) {
            const now = await this.running(bot)
            if (now?.version) {
              await this.save(bot.name, {
                running: now.version,
                source: now.source ?? null,
                checked_ms: this.now(),
              })
            }
          }
          continue
        }
        if (bot.held || bot.hold || bot.terminal === null) {
          left = true
          continue
        }
        const seen = await this.check(bot, latest)
        if (seen.would === "current") {
          await this.save(bot.name, { day, note: null })
          continue
        }
        left = true
        if (seen.would === "busy") {
          await this.save(bot.name, { note: `${seen.reason}; tried again until the window closes` })
          continue
        }
        if (seen.would !== "restart" || !seen.running || !seen.installed) continue
        await this.save(bot.name, { day })
        this.deps.log?.(
          `claude updates: ${bot.name} runs Claude Code ${seen.running}, ${seen.installed} is installed; restarting`,
        )
        try {
          await this.deps.restart(bot.name, seen.session)
          await this.save(bot.name, {
            updated_from: seen.running,
            updated_to: seen.installed,
            updated_ms: this.now(),
            note: null,
          })
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error)
          await this.save(bot.name, { note: `the update restart failed: ${why}` })
          this.deps.log?.(`claude updates: restarting ${bot.name} failed: ${why}`)
        }
        // One a pass: the rest wait their turn.
        return true
      }
      return left
    } finally {
      this.ticking = false
    }
  }
}

const machineOf = (address: string): string | null => {
  const slash = address.indexOf("/")
  return slash < 0 ? null : address.slice(0, slash)
}
