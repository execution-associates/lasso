// Connecting a bot: its inbox in parley, its agent in gate, and the two
// entries in its folder's `.mcp.json` that make its session use them. Each
// service gives a token once, at creation; lasso writes it into the bot's
// own `.mcp.json` (mode 600) and keeps no copy. When the entry is missing
// the token is replaced, since the old one cannot be read back.
import { chmod, copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { BotSpec } from "@lasso/protocol"

export interface Service {
  /** The admin API's base, such as `http://127.0.0.1:8788/admin/v1`. */
  readonly admin: string
  readonly token: string
}

export interface ProvisionSettings {
  readonly parley?:
    | (Service & {
        /** Where a bot's channel reaches parley, such as `http://127.0.0.1:8787`. */
        readonly url: string
        /** The compiled channel on this machine. */
        readonly channel: string
        /** The person who owns every bot lasso connects: lasso's own person. */
        readonly owner: string
      })
    | undefined
  readonly gate?:
    | (Service & {
        /** Where a bot reaches gate, such as `http://127.0.0.1:8730/mcp`. */
        readonly url: string
      })
    | undefined
}

export class ProvisionError extends Error {}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const admin = async (
  fetcher: Fetch,
  service: Service,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> => {
  const answer = await fetcher(`${service.admin}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${service.token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  })
  const parsed = (await answer.json().catch(() => ({}))) as Record<string, unknown>
  return { status: answer.status, body: parsed }
}

/** A token from a service's answer, wherever that service puts it. */
const tokenIn = (body: Record<string, unknown>): string | undefined => {
  for (const value of [
    body.token,
    (body.bot as { token?: unknown } | undefined)?.token,
    (body.agent as { token?: unknown } | undefined)?.token,
  ]) {
    if (typeof value === "string" && value !== "") return value
  }
  return undefined
}

/**
 * Makes the service know the bot and answers a fresh token: created when the
 * bot is new there, replaced when it already exists.
 */
async function freshToken(
  fetcher: Fetch,
  service: Service,
  collection: string,
  name: string,
): Promise<string> {
  const created = await admin(fetcher, service, "POST", `/${collection}`, { name })
  const made = created.status < 300 ? tokenIn(created.body) : undefined
  if (made) return made
  const rotated = await admin(
    fetcher,
    service,
    "POST",
    `/${collection}/${encodeURIComponent(name)}/token`,
  )
  const replaced = rotated.status < 300 ? tokenIn(rotated.body) : undefined
  if (!replaced) throw new ProvisionError(`could not get a token for ${name} (${rotated.status})`)
  return replaced
}

interface McpFile {
  mcpServers?: Record<string, Record<string, unknown>>
  [key: string]: unknown
}

const readMcp = async (path: string): Promise<McpFile> => {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"))
    return typeof value === "object" && value !== null ? (value as McpFile) : {}
  } catch {
    return {}
  }
}

export interface Connected {
  readonly parley: boolean
  readonly gate: boolean
  /** The ports of this machine a sandboxed bot must reach for what was connected. */
  readonly forwards: ReadonlyArray<number>
}

/**
 * Connects a bot to parley and gate, whichever are configured. An entry
 * that is already in the bot's `.mcp.json` is left as it is, so connecting
 * twice changes nothing and replaces no token. Every other entry of the
 * file is the bot's own and is kept.
 */
export async function connectBot(
  bot: BotSpec,
  settings: ProvisionSettings,
  fetcher: Fetch = fetch,
): Promise<Connected> {
  const path = join(bot.folder, ".mcp.json")
  const file = await readMcp(path)
  const servers = { ...file.mcpServers }
  const forwards: Array<number> = []
  // A sandbox sees this machine's loopback at the same ports, forwarded.
  const port = (url: string) => Number(new URL(url).port || 80)

  if (settings.parley) {
    const parley = settings.parley
    if (!servers.parley) {
      const token = await freshToken(fetcher, parley, "bots", bot.name)
      const granted = await admin(
        fetcher,
        parley,
        "PUT",
        `/grants/${encodeURIComponent(parley.owner)}/${encodeURIComponent(bot.name)}`,
        { owner: true },
      )
      if (granted.status >= 300)
        throw new ProvisionError(`could not grant ${bot.name} to its owner`)
      let command = parley.channel
      if (bot.sandbox) {
        // The sandbox holds only the bot's folder, so the channel travels in it.
        await mkdir(join(bot.folder, ".lasso"), { recursive: true })
        await copyFile(parley.channel, join(bot.folder, ".lasso", "parley-channel"))
        await chmod(join(bot.folder, ".lasso", "parley-channel"), 0o755)
        command = "/home/dev/bot/.lasso/parley-channel"
      }
      servers.parley = {
        command,
        args: [],
        env: { PARLEY_URL: parley.url, PARLEY_BOT_TOKEN: token },
      }
    }
    forwards.push(port(parley.url))
  }

  if (settings.gate) {
    const gate = settings.gate
    if (!servers.gate) {
      const token = await freshToken(fetcher, gate, "agents", bot.name)
      servers.gate = {
        type: "http",
        url: gate.url,
        headers: { Authorization: `Bearer ${token}` },
      }
    }
    forwards.push(port(gate.url))
  }

  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify({ ...file, mcpServers: servers }, null, 2)}\n`, {
    mode: 0o600,
  })
  await chmod(temporary, 0o600)
  await rename(temporary, path)
  return { parley: servers.parley !== undefined, gate: servers.gate !== undefined, forwards }
}
