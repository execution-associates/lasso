// Where a bot's channel servers push: one address, throne's own, handed to
// them at every launch in the session's environment (THRONE_URL, THRONE_BOT,
// THRONE_CHANNEL_TOKEN: bots.ts `pushEnv`), which every MCP server of the
// session inherits.
//
// A server entry that sets one of those itself wins over what the session
// hands it, and keeps the address it was written with after throne moves: a
// bot's channels then push into nothing while throne shows it well. So at
// every launch throne takes them out of each MCP file the bot's harness reads
// (`pinnedPushEnv`), and the inherited values are the only ones left. omp
// reads `.omp/mcp.json` and `.omp/.mcp.json` before `.mcp.json`, first entry
// wins, so a stale copy there shadows the right one.
import type { BotFolder } from "./folder.ts"
import { formerName, presentName } from "@throne/protocol"

/** What throne hands a channel server, and so what no MCP file may pin. */
const given = ["THRONE_URL", "THRONE_BOT", "THRONE_CHANNEL_TOKEN"]
/** Under their former names too, which a server may read. */
export const pushKeys: ReadonlyArray<string> = [...given, ...given.map(formerName)]

/** The MCP files a harness reads in a bot's folder, in the order it reads them. */
export const mcpFilesOf = (harness: "claude" | "omp"): ReadonlyArray<string> =>
  harness === "omp" ? [".omp/mcp.json", ".omp/.mcp.json", ".mcp.json"] : [".mcp.json"]

/** One pinned value taken out: the file, the server, the key, and the address when it is THRONE_URL. */
export interface Unpinned {
  readonly file: string
  readonly server: string
  readonly key: string
  /** The address it pinned (THRONE_URL only: the others are a name and a credential). */
  readonly was: string | null
}

/**
 * The file's text with every server's pinned push keys taken out, and what
 * was taken; null when nothing was. A file that is not an MCP file is left.
 */
export function unpinText(
  file: string,
  text: string,
): { text: string; taken: ReadonlyArray<Unpinned> } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const servers = (parsed as { mcpServers?: unknown } | null)?.mcpServers
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) return null
  const taken: Array<Unpinned> = []
  for (const [server, entry] of Object.entries(servers as Record<string, unknown>)) {
    const env = (entry as { env?: unknown } | null)?.env
    if (typeof env !== "object" || env === null || Array.isArray(env)) continue
    const values = env as Record<string, unknown>
    for (const key of pushKeys) {
      if (!(key in values)) continue
      taken.push({
        file,
        server,
        key,
        was:
          presentName(key) === "THRONE_URL" && typeof values[key] === "string" ? values[key] : null,
      })
      delete values[key]
    }
  }
  if (taken.length === 0) return null
  return { text: `${JSON.stringify(parsed, null, 2)}\n`, taken }
}

/** Takes pinned push keys out of each MCP file the harness reads; answers what it took. */
export async function unpinPushEnv(
  folder: BotFolder,
  harness: "claude" | "omp",
): Promise<ReadonlyArray<Unpinned>> {
  const all: Array<Unpinned> = []
  for (const file of mcpFilesOf(harness)) {
    const text = await folder.read(file).catch(() => undefined)
    if (text === undefined) continue
    const next = unpinText(file, text)
    if (!next) continue
    await folder.write(file, next.text, 0o600)
    all.push(...next.taken)
  }
  return all
}

/** One line for the log: which server pinned what, and where it pointed. */
export const describeUnpinned = (one: Unpinned): string =>
  `${one.file} ${one.server}: ${one.key}${one.was ? `=${one.was}` : ""}`
