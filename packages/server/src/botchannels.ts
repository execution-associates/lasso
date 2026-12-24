// A bot's connections, sorted the way that matters: channels and tool servers.
//
// A channel is an MCP server the bot's launch names in Claude Code's
// --dangerously-load-development-channels (the bot's `channel` and
// `channels`), and which declares the `claude/channel` capability: it pushes
// messages INTO the session, so people and jobs reach the bot through it, and
// the bot answers with its tools. throne-chat is one whenever the bot is
// connected to throne's chat. Every other server of its .mcp.json only offers
// tools the bot may call; nothing reaches the bot through it.
//
// The launch is what decides (authoritative). Whether a server declares the
// capability is read cheaply where it can be: its script or program, when its
// .mcp.json names one by path, is searched for `claude/channel`. Whether each
// one is up now is read from the processes under the bot's claude (or omp).
import type { BotConnection, BotMcpServer, BotSpec } from "@throne/protocol"
import { channelsOf } from "./bots.ts"
import type { BotFolder } from "./folder.ts"
import { chatServer } from "./provision.ts"
import { formerName } from "@throne/protocol"

/** What one look at the bot's machine found. */
export interface Probe {
  /** Files that mention `claude/channel`, of those asked about. */
  readonly declaring: ReadonlySet<string>
  /** Files looked at: a file asked about but not here could not be read. */
  readonly looked: ReadonlySet<string>
  /** The command lines of the processes under the bot's claude (or omp), or null when unknown. */
  readonly children: ReadonlyArray<string> | null
  /**
   * The same processes with their pid and the THRONE_URL they run with (null:
   * none), in the same order; absent where throne could not read them.
   */
  readonly processes?: ReadonlyArray<ChildProcess>
}

/** One process under the bot's session. */
export interface ChildProcess {
  readonly pid: number
  readonly args: string
  /** The THRONE_URL in its environment: where it pushes; null when it has none or it cannot be read. */
  readonly pushUrl: string | null
  /** The THRONE_BOT of the session it runs under: whose session it is; null when that has none. */
  readonly session?: string | null
  /** Its descendants' pids: a server started through a wrapper (uv run, sh -c) checks in as one of them. */
  readonly descendants?: ReadonlyArray<number>
}

/** An argument that names a file: a path, not a flag or a URL. */
const pathLike = (arg: string): boolean =>
  !arg.startsWith("-") && !arg.includes("://") && arg.includes("/")

/** The files a server's source may be read from: its command and path arguments. */
export const sourcesOf = (server: BotMcpServer): ReadonlyArray<string> =>
  server.kind !== "stdio" && server.kind !== "other"
    ? []
    : [
        ...(server.command && server.command.includes("/") ? [server.command] : []),
        ...server.args.filter(pathLike),
      ]

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1)

/** Whether one of the processes under claude is this server. */
export const runsIn = (server: BotMcpServer, children: ReadonlyArray<string>): boolean => {
  const paths = server.args.filter(pathLike)
  const needles = paths.length > 0 ? paths : server.command ? [basename(server.command)] : []
  return needles.length > 0 && children.some((line) => needles.some((one) => line.includes(one)))
}

/** What a channel carries, guessed from its name and what it runs. */
export const carriesOf = (name: string, server: BotMcpServer | null): string | null => {
  if (name === chatServer) return "throne's chat: people, conversations, asks and jobs"
  const said =
    `${name} ${server ? [server.command ?? "", ...server.args, server.url ?? ""].join(" ") : ""}`.toLowerCase()
  const known: ReadonlyArray<[RegExp, string]> = [
    [/whatsapp|whatsbridge/, "WhatsApp messages"],
    [/imessage|bluebubbles/, "iMessage messages"],
    [/gmail/, "Gmail mail"],
    [/mattermost|mm-gateway/, "Mattermost messages"],
    [/slack/, "Slack messages"],
    [/discord/, "Discord messages"],
    [/telegram/, "Telegram messages"],
    [/signal/, "Signal messages"],
    [/\bsms\b|twilio/, "SMS"],
    [/mail|imap|jmap/, "email"],
    [/webhook|hook/, "webhook events"],
  ]
  return known.find(([rule]) => rule.test(said))?.[1] ?? null
}

/**
 * Every server of the bot sorted into channels and tool servers: pure, from
 * its launch, its .mcp.json, what the probe found and when chat last
 * reached its terminal (ms ago, or null for never or unknown).
 */
export function classify(
  spec: Pick<BotSpec, "channel" | "channels" | "harness">,
  servers: ReadonlyArray<BotMcpServer>,
  found: Probe,
  running: boolean,
  chatAge: number | null,
): ReadonlyArray<BotConnection> {
  const launched = channelsOf(spec as BotSpec)
  const byName = new Map(servers.map((one) => [one.name, one]))
  const names = [...new Set([...launched, ...servers.map((one) => one.name)])]
  const rows = names.map((name): BotConnection => {
    const server = byName.get(name) ?? null
    const isLaunched = launched.includes(name)
    const sources = server ? sourcesOf(server) : []
    const capability =
      name === chatServer
        ? "declared"
        : sources.some((one) => found.declaring.has(one))
          ? "declared"
          : sources.length > 0 && sources.every((one) => found.looked.has(one))
            ? "absent"
            : "unknown"
    const live: BotConnection["live"] =
      !running || !server
        ? null
        : server.kind === "http" || server.kind === "sse"
          ? null
          : found.children === null
            ? null
            : runsIn(server, found.children)
              ? "up"
              : "down"
    const notes: Array<string> = []
    if (isLaunched && !server) {
      notes.push(
        "launched as a channel, but its .mcp.json has no such server: Claude Code cannot start it",
      )
    } else if (isLaunched && capability === "absent" && spec.harness !== "omp") {
      notes.push(
        "launched as a channel, but its source does not declare claude/channel: it can push nothing",
      )
    } else if (!isLaunched && capability === "declared") {
      notes.push(
        "can be a channel — off: it runs as a tool server only, and pushes nothing to the bot",
      )
    }
    if (name === chatServer && isLaunched && running) {
      notes.push(
        chatAge === null
          ? "throne has not reached its terminal"
          : `throne reached its terminal ${Math.round(chatAge / 1000)} s ago`,
      )
    }
    if (live === "down") notes.push("not running under the bot's session")
    return {
      name,
      role: isLaunched ? "channel" : capability === "declared" ? "channel" : "tools",
      launched: isLaunched,
      capability,
      carries: isLaunched || capability === "declared" ? carriesOf(name, server) : null,
      live,
      note: notes.length > 0 ? notes.join("; ") : null,
      server,
    }
  })
  // throne-chat, the channels launched, those that are off, then the tool servers.
  const rank = (one: BotConnection) =>
    one.name === chatServer ? 0 : one.role === "tools" ? 3 : one.launched ? 1 : 2
  return rows
    .map((one, at) => ({ one, at }))
    .toSorted((a, b) => rank(a.one) - rank(b.one) || a.at - b.at)
    .map(({ one }) => one)
}

// The one look at the bot's machine: which files mention claude/channel (no
// bigger than 32 MB each), then, where /proc exists, the command lines of the
// processes whose parent is a claude or omp running in this folder.
const probeScript = `
for f in "$@"; do
  if [ -f "$f" ] && [ -r "$f" ]; then
    echo "looked $f"
    size=$(wc -c <"$f" 2>/dev/null || echo 0)
    if [ "$size" -lt 33554432 ] && grep -qaF 'claude/channel' "$f" 2>/dev/null; then echo "declares $f"; fi
  fi
done
if [ -d /proc/self ]; then
  echo "procs"
  here=$(pwd -P)
  table=$(ps -eo pid=,ppid=,comm=,args= 2>/dev/null)
  for p in $(printf '%s\n' "$table" | awk '$3 == "claude" || $3 == "omp" { print $1 }'); do
    if [ "$(readlink /proc/$p/cwd 2>/dev/null)" = "$here" ]; then
      bot=$(tr '\\0' '\\n' <"/proc/$p/environ" 2>/dev/null | sed -n -e 's/^THRONE_BOT=//p' -e 's/^${formerName("THRONE_BOT")}=//p' | head -n 1)
      for c in $(printf '%s\n' "$table" | awk -v p="$p" '$2 == p { print $1 }'); do
        args=$(printf '%s\n' "$table" | awk -v c="$c" '$1 == c { $1 = ""; $2 = ""; $3 = ""; sub(/^ +/, ""); print; exit }')
        url=$(tr '\\0' '\\n' <"/proc/$c/environ" 2>/dev/null | sed -n -e 's/^THRONE_URL=//p' -e 's/^${formerName("THRONE_URL")}=//p' | head -n 1)
        under=$(printf '%s\n' "$table" | awk -v c="$c" '{ parent[$1] = $2 } END { for (x in parent) { y = x; for (i = 0; i < 16 && y in parent; i++) { y = parent[y]; if (y == c) { printf "%s,", x; break } } } }')
        echo "child $args"
        echo "proc $c \${url:--} \${bot:--} \${under:--} $args"
      done
    fi
  done
fi
`

/** Looks once at the bot's machine, in its folder; never fails, only knows less. */
export async function probe(folder: BotFolder, files: ReadonlyArray<string>): Promise<Probe> {
  const ran = await folder
    .exec(["sh", "-c", probeScript, "sh", ...new Set(files)])
    .catch(() => ({ code: 1, stdout: "", stderr: "" }))
  const declaring = new Set<string>()
  const looked = new Set<string>()
  const children: Array<string> = []
  const processes: Array<ChildProcess> = []
  let procs = false
  for (const line of ran.stdout.split("\n")) {
    if (line.startsWith("declares ")) declaring.add(line.slice(9))
    else if (line.startsWith("looked ")) looked.add(line.slice(7))
    else if (line === "procs") procs = true
    else if (line.startsWith("child ")) children.push(line.slice(6))
    else if (line.startsWith("proc ")) {
      const [, pid, url, bot, under, ...rest] = line.split(" ")
      processes.push({
        pid: Number(pid),
        args: rest.join(" "),
        pushUrl: url && url !== "-" ? url : null,
        session: bot && bot !== "-" ? bot : null,
        descendants: under && under !== "-" ? under.split(",").filter(Boolean).map(Number) : [],
      })
    }
  }
  return procs ? { declaring, looked, children, processes } : { declaring, looked, children: null }
}
