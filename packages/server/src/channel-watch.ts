// Whether each channel of a bot can reach throne: the half of a bot's health
// throne-chat's relay polls cannot show. A bot's other channel servers (its
// WhatsApp, Gmail, Mattermost) push their events to throne (`pushViaThrone`,
// and every omp bot); one pushing to the wrong address, or not running, loses
// every event it gets while the bot itself looks well. So for each channel
// its launch names throne checks, on the bot's own machine:
//
//   running   a process of it runs under the bot's session (botchannels.ts probe)
//   address   that process's THRONE_URL is throne's own address for the bot
//   check-in  it checked in (`POST /hooks/bots/<bot>` with `beat`) or pushed
//             recently: once a server is seen to check in, a silent one is
//             a failure; one that never does is judged on the two above
//   backlog   what it says it holds undelivered has not waited 15 minutes,
//             and has not grown for 15 minutes
//
// A failure is a reason the bot is deaf (alerts.ts), naming the channel, and
// so pages like any other outage. The same verdict, read after a launch, is
// the post-change check: `check_bot_channels` waits until every channel has
// landed (each checking-in server's first check-in is its test event) or
// one has failed.
import type { BotConnection, BotMcpServer, BotSpec } from "@throne/protocol"
import { channelsOf } from "./bots.ts"
import { probe, runsIn, sourcesOf, type ChildProcess, type Probe } from "./botchannels.ts"
import { listHarnessServers } from "./botmcp.ts"
import type { BotFolder } from "./folder.ts"
import { chatServer } from "./provision.ts"

/** How often a channel server checks in. */
export const beatEveryMs = 60_000
/** A server that checks in and has not for this long is silent. */
export const beatFreshMs = 3 * beatEveryMs
/** An undelivered backlog this old, or growing this long, is a failure. */
export const backlogMs = 15 * 60_000
/** After a launch, what has not happened yet is still on its way for this long. */
export const settleMs = 180_000
/** A server that checked in within this long is one that checks in: its silence then counts. */
export const checksInWithinMs = 24 * 3_600_000
/** How often a bot's machine is looked at for its health. */
export const lookEveryMs = 60_000

/** A server's last word with throne (chat_channel_seen). */
export interface SeenRow {
  readonly source: string
  readonly pid: number
  readonly beat_at: number | null
  readonly pushed_at: number | null
  readonly pending: number | null
  readonly oldest_ms: number | null
}

export interface ChannelVerdict {
  readonly name: string
  /** ok: reaches throne; checking: not yet, within the settle after a launch; failed; unknown: throne cannot tell. */
  readonly state: "ok" | "checking" | "failed" | "unknown"
  readonly detail: string
}

export interface ChannelCheck {
  readonly bot: string
  /**
   * none: no channel of it pushes through throne; passed: every one landed;
   * checking: one is still starting; failed; unverified: none failed, but
   * throne could not see one of them (a remote server, a machine without /proc).
   */
  readonly state: "none" | "passed" | "checking" | "failed" | "unverified"
  /** Why the whole check stands where it does, when no channel says it. */
  readonly detail?: string
  /** When its session was last launched, epoch ms, or null when unknown. */
  readonly launched_at: number | null
  readonly checked_at: number
  readonly channels: ReadonlyArray<ChannelVerdict>
}

/** Pending counts one server reported, oldest first, kept for backlogMs and a bit. */
export type Backlogs = ReadonlyMap<string, ReadonlyArray<{ at: number; pending: number }>>

export interface JudgeInput {
  readonly bot: string
  /** Its channel servers push through throne. */
  readonly pushing: boolean
  readonly running: boolean
  readonly launchedChannels: ReadonlyArray<string>
  readonly servers: ReadonlyArray<BotMcpServer>
  readonly processes: ReadonlyArray<ChildProcess> | null
  /** Throne's address for the bot's channel servers, or undefined when it has none. */
  readonly expected: string | undefined
  readonly seen: ReadonlyArray<SeenRow>
  readonly backlogs?: Backlogs
  readonly launchedAt: number | undefined
  readonly now: number
}

const bare = (url: string) => url.replace(/\/+$/, "")
const minutes = (ms: number) =>
  ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`

/** Every channel of the bot judged; pure, from what one look found. */
export function judge(input: JudgeInput): ChannelCheck {
  const { now } = input
  const launched = input.launchedAt ?? null
  const settling = launched !== null && now - launched < settleMs
  const names = input.launchedChannels.filter((one) => one !== chatServer)
  const base = { bot: input.bot, launched_at: launched, checked_at: now }
  if (!input.pushing || names.length === 0) return { ...base, state: "none", channels: [] }
  // A session that is not there delivers nothing: on its way inside a launch's settle, else failed.
  if (!input.running)
    return settling
      ? { ...base, state: "checking", channels: [], detail: "its session has not started yet" }
      : { ...base, state: "failed", channels: [], detail: "the bot is not running" }
  const byName = new Map(input.servers.map((one) => [one.name, one]))
  const channels = names.map((name): ChannelVerdict => {
    const server = byName.get(name)
    const failed = (detail: string): ChannelVerdict => ({ name, state: "failed", detail })
    if (!server)
      return failed(`${name} is launched as a channel, but no MCP file the bot reads has it`)
    if (server.kind === "http" || server.kind === "sse")
      return { name, state: "unknown", detail: `${name} is a remote server: throne cannot see it` }
    if (input.processes === null)
      return {
        name,
        state: "unknown",
        detail: `throne cannot see the processes on the bot's machine`,
      }
    // Only its own session's: another claude or omp run in its folder by hand is not the bot.
    const own = input.processes.some((one) => one.session === input.bot)
      ? input.processes.filter((one) => one.session === input.bot)
      : input.processes
    const mine = own.filter((one) => runsIn(server, [one.args]))
    if (mine.length === 0)
      return settling
        ? { name, state: "checking", detail: `${name} has not started yet` }
        : failed(`${name} is not running under the bot's session`)
    if (input.expected !== undefined) {
      for (const one of mine) {
        if (one.pushUrl === null)
          return failed(`${name} (pid ${one.pid}) has no THRONE_URL: it cannot push to throne`)
        if (bare(one.pushUrl) !== bare(input.expected))
          return failed(
            `${name} (pid ${one.pid}) pushes to ${one.pushUrl}, but throne is at ${input.expected}`,
          )
      }
    }
    // A server started through a wrapper checks in as one of the wrapper's descendants.
    const pids = new Set(mine.flatMap((one) => [one.pid, ...(one.descendants ?? [])]))
    // Its rows: by its own processes, or by its name since this launch.
    const rows = input.seen.filter(
      (one) =>
        pids.has(one.pid) ||
        (one.source === name &&
          launched !== null &&
          Math.max(one.beat_at ?? 0, one.pushed_at ?? 0) >= launched),
    )
    const beats = rows.filter((one) => one.beat_at !== null)
    const lastWord = Math.max(
      0,
      ...rows.map((one) => Math.max(one.beat_at ?? 0, one.pushed_at ?? 0)),
    )
    if (beats.length > 0) {
      if (now - lastWord > beatFreshMs)
        return failed(`${name} last checked in with throne ${minutes(now - lastWord)} ago`)
      const latest = beats.toSorted((a, b) => (b.beat_at ?? 0) - (a.beat_at ?? 0))[0]!
      if (latest.pending && latest.oldest_ms !== null && latest.oldest_ms >= backlogMs)
        return failed(
          `${name} holds ${latest.pending} event${latest.pending === 1 ? "" : "s"} undelivered, the oldest waiting ${minutes(latest.oldest_ms)}`,
        )
      const history = input.backlogs?.get(name) ?? []
      const first = history.find((one) => now - one.at <= backlogMs + beatFreshMs)
      const last = history.at(-1)
      if (
        first &&
        last &&
        last.at - first.at >= backlogMs &&
        last.pending > first.pending &&
        history
          .filter((one) => one.at >= first.at)
          .every(
            (one, at, kept) =>
              one.pending > 0 && (at === 0 || one.pending >= kept[at - 1]!.pending),
          )
      )
        return failed(
          `${name}'s undelivered events grew from ${first.pending} to ${last.pending} over ${minutes(last.at - first.at)}`,
        )
      return { name, state: "ok", detail: `${name} checked in ${minutes(now - lastWord)} ago` }
    }
    // It checked in lately, so it is one that checks in: it should have by now.
    const before = input.seen.some(
      (one) => one.source === name && one.beat_at !== null && now - one.beat_at <= checksInWithinMs,
    )
    if (before)
      return settling
        ? { name, state: "checking", detail: `${name} has not checked in since it started` }
        : failed(`${name} has not checked in with throne since the bot started`)
    if (lastWord > 0)
      return { name, state: "ok", detail: `${name} pushed an event ${minutes(now - lastWord)} ago` }
    return {
      name,
      state: "ok",
      detail: `${name} runs and pushes to throne's address; it does not check in, so throne cannot see what it delivers`,
    }
  })
  const state = channels.some((one) => one.state === "failed")
    ? "failed"
    : channels.some((one) => one.state === "checking")
      ? "checking"
      : channels.some((one) => one.state === "unknown")
        ? "unverified"
        : "passed"
  return { ...base, state, channels }
}

export interface ChannelWatchDeps {
  /** The bot, with whether its terminal is live; undefined when there is no such bot. */
  readonly bot: (name: string) => Promise<(BotSpec & { running: boolean }) | undefined>
  readonly folder: (spec: BotSpec) => BotFolder
  readonly pushBase: (spec: BotSpec) => string | undefined
  readonly seen: (bot: string) => Promise<ReadonlyArray<SeenRow>>
  readonly launchedAt: (bot: string) => number | undefined
  readonly now?: () => number
  /** One look at the bot's machine; botchannels.ts `probe` unless a test says otherwise. */
  readonly probe?: (folder: BotFolder, files: ReadonlyArray<string>) => Promise<Probe>
}

/** Pushes through throne: what bots.ts hands push settings to. */
export const pushesThroughThrone = (spec: BotSpec): boolean =>
  (spec.pushViaThrone === true || spec.harness === "omp") && channelsOf(spec).includes(chatServer)

export class ChannelWatch {
  private readonly now: () => number
  private readonly last = new Map<string, ChannelCheck>()
  private readonly running = new Map<string, Promise<ChannelCheck>>()
  private readonly backlogs = new Map<string, Map<string, Array<{ at: number; pending: number }>>>()

  constructor(private readonly deps: ChannelWatchDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Looks at the bot now; one look at a time per bot. */
  check(bot: string): Promise<ChannelCheck> {
    const inFlight = this.running.get(bot)
    if (inFlight) return inFlight
    const run = this.look(bot).finally(() => this.running.delete(bot))
    this.running.set(bot, run)
    return run
  }

  /**
   * The bot's failing channels, each naming the channel, from the last look;
   * starts a new look in the background when that one is older than
   * lookEveryMs. Never waits and never fails.
   */
  problems(bot: string): ReadonlyArray<string> {
    const last = this.last.get(bot)
    if (!last || this.now() - last.checked_at >= lookEveryMs)
      void this.check(bot).catch(() => undefined)
    return (last?.channels ?? []).filter((one) => one.state === "failed").map((one) => one.detail)
  }

  /**
   * Looks until every channel landed or one failed, or until `ms` passed;
   * answers the last look. Its first look starts after it was asked: one
   * already on its way may have seen the session a restart just ended.
   */
  async wait(bot: string, ms: number, every = 2000): Promise<ChannelCheck> {
    const until = this.now() + ms
    await this.running.get(bot)?.catch(() => undefined)
    for (;;) {
      const got = await this.check(bot)
      if (got.state !== "checking" || this.now() >= until) return got
      await Bun.sleep(Math.min(every, Math.max(0, until - this.now())))
    }
  }

  private async look(bot: string): Promise<ChannelCheck> {
    const now = this.now()
    const spec = await this.deps.bot(bot)
    if (!spec) throw new Error(`no bot ${bot}`)
    const pushing = pushesThroughThrone(spec)
    const launchedChannels = channelsOf(spec)
    let servers: ReadonlyArray<BotMcpServer> = []
    let processes: ReadonlyArray<ChildProcess> | null = null
    if (pushing && spec.running) {
      const folder = this.deps.folder(spec)
      servers = await listHarnessServers(folder, spec.harness === "omp" ? "omp" : "claude")
      const found = await (this.deps.probe ?? probe)(folder, servers.flatMap(sourcesOf))
      processes = found.processes ?? null
    }
    const seen = pushing ? await this.deps.seen(bot) : []
    const backlogs = this.record(bot, launchedChannels, seen, processes, servers, now)
    const verdict = judge({
      bot,
      pushing,
      running: spec.running,
      launchedChannels,
      servers,
      processes,
      expected: this.deps.pushBase(spec),
      seen,
      backlogs,
      launchedAt: this.deps.launchedAt(bot),
      now,
    })
    this.last.set(bot, verdict)
    return verdict
  }

  /** Keeps each channel's reported pending counts, for growth over backlogMs. */
  private record(
    bot: string,
    names: ReadonlyArray<string>,
    seen: ReadonlyArray<SeenRow>,
    processes: ReadonlyArray<ChildProcess> | null,
    servers: ReadonlyArray<BotMcpServer>,
    now: number,
  ): Backlogs {
    const mine = this.backlogs.get(bot) ?? new Map<string, Array<{ at: number; pending: number }>>()
    this.backlogs.set(bot, mine)
    for (const name of names) {
      const server = servers.find((one) => one.name === name)
      const pids = new Set(
        (processes ?? [])
          .filter((one) => server && runsIn(server, [one.args]))
          .flatMap((one) => [one.pid, ...(one.descendants ?? [])]),
      )
      const rows = seen.filter(
        (one) =>
          one.beat_at !== null &&
          one.pending !== null &&
          (pids.has(one.pid) || one.source === name),
      )
      const latest = rows.toSorted((a, b) => (b.beat_at ?? 0) - (a.beat_at ?? 0))[0]
      const kept = (mine.get(name) ?? []).filter(
        (one) => now - one.at <= backlogMs + 2 * beatFreshMs,
      )
      if (
        latest &&
        now - (latest.beat_at ?? 0) <= beatFreshMs &&
        kept.at(-1)?.at !== latest.beat_at
      )
        kept.push({ at: latest.beat_at!, pending: latest.pending! })
      mine.set(name, kept)
    }
    return mine
  }
}

/** list_bot_connections' rows with the watch's verdict as each channel's note. */
export function withVerdicts(
  rows: ReadonlyArray<BotConnection>,
  check: ChannelCheck,
): ReadonlyArray<BotConnection> {
  const byName = new Map(check.channels.map((one) => [one.name, one]))
  return rows.map((row) => {
    const verdict = byName.get(row.name)
    if (!verdict || verdict.state === "ok") return row
    const note = `${verdict.state === "failed" ? "FAILING" : verdict.state}: ${verdict.detail}`
    return { ...row, note: row.note ? `${note}; ${row.note}` : note }
  })
}
