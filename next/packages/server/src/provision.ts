// Connecting a bot: its inbox in parley (lasso's own, in-process), its agent
// in gate, and the two entries in its folder's `.mcp.json` that make its
// session use them. A token is given once, at creation; lasso writes it into
// the bot's own `.mcp.json` (mode 600) and keeps no copy. When the entry is
// missing the token is replaced, since the old one cannot be read back.
//
// A bot on another machine gets the relay copied into its folder there, and
// reaches lasso at 127.0.0.1:<the bots listener's port> on that machine: its
// ssh connection carries that port back here (a RemoteForward in the Host's
// ~/.ssh/config block). Lasso opens no port for it.
import { readFile } from "node:fs/promises"
import type { BotSpec } from "@lasso/protocol"
import type { BotFolder } from "./folder.ts"

export interface Service {
  /** The admin API's base, such as `http://127.0.0.1:8788/admin/v1`. */
  readonly admin: string
  readonly token: string
}

export interface ProvisionSettings {
  readonly parley?:
    | {
        /**
         * Makes the bot's inbox, owned by lasso's administrator, and answers
         * the token its relay presents: `keep` while it is still the bot's.
         */
        readonly inbox: (name: string, keep?: string) => string
        /** Where a bot on this machine reaches lasso's bot API, such as `http://127.0.0.1:8390`. */
        readonly url: string
        /**
         * Where a bot on another machine reaches it, on that machine: lasso's
         * bots-only listener, which its ssh connection forwards back here.
         * Absent when there is none.
         */
        readonly remoteUrl?: string | undefined
        /** `parley-relay` on this machine. */
        readonly relay: string
      }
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

const readMcp = async (folder: BotFolder): Promise<McpFile> => {
  try {
    const value: unknown = JSON.parse((await folder.read(".mcp.json")) ?? "{}")
    return typeof value === "object" && value !== null ? (value as McpFile) : {}
  } catch {
    return {}
  }
}

export interface Connected {
  readonly parley: boolean
  readonly gate: boolean
}

/**
 * Connects a bot to parley and gate, whichever are configured. A gate entry
 * already in the bot's `.mcp.json` is left as it is; a parley entry is
 * written again with the token it holds, while that token is still the bot's,
 * so connecting twice replaces no token and moves a relay to this lasso.
 * Every other entry of the file is the bot's own and is kept.
 */
export async function connectBot(
  bot: BotSpec,
  settings: ProvisionSettings,
  folder: BotFolder,
  fetcher: Fetch = fetch,
): Promise<Connected> {
  const file = await readMcp(folder)
  const servers = { ...file.mcpServers }
  const remote = bot.machine !== null

  if (settings.parley) {
    const parley = settings.parley
    const url = remote ? parley.remoteUrl : parley.url
    if (!url) {
      throw new ProvisionError(
        "a bot on another machine reaches lasso through its bots listener: set LASSO_LISTEN_BOTS",
      )
    }
    // An entry already there keeps its token while that is still the bot's,
    // and is pointed at this lasso: connecting again is how a relay moves.
    const had = servers.parley?.env as Record<string, unknown> | undefined
    const held = typeof had?.PARLEY_BOT_TOKEN === "string" ? had.PARLEY_BOT_TOKEN : undefined
    const token = parley.inbox(bot.name, held)
    let command = parley.relay
    if (remote) {
      // The relay is this machine's build; on another machine it travels in the bot's folder.
      await folder.write(".lasso/parley-relay", new Uint8Array(await readFile(parley.relay)), 0o755)
      command = `${folder.path.replace(/\/+$/, "")}/.lasso/parley-relay`
    }
    servers.parley = {
      command,
      args: [],
      env: { PARLEY_URL: url, PARLEY_BOT_TOKEN: token },
    }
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
  }

  await folder.write(
    ".mcp.json",
    `${JSON.stringify({ ...file, mcpServers: servers }, null, 2)}\n`,
    0o600,
  )
  return { parley: servers.parley !== undefined, gate: servers.gate !== undefined }
}
