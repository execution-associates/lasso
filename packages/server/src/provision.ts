// Connecting a bot: its inbox in chat (lasso's own, in-process), its token
// for lasso's tools (`bot-tools.ts`), and the two entries in its folder's
// `.mcp.json` that make its session use them. A token is given once, at creation; lasso writes it into
// the bot's own `.mcp.json` (mode 600) and keeps no copy. When the entry is
// missing the token is replaced, since the old one cannot be read back.
//
// A bot on another machine gets the relay copied into its folder there, and
// reaches lasso at 127.0.0.1:<the bots listener's port> on that machine: its
// ssh connection carries that port back here (a RemoteForward in the Host's
// ~/.ssh/config block). Lasso opens no port for it.
import { readFile } from "node:fs/promises"
import type { BotSpec } from "@lasso/protocol"
import { ActionError } from "./actions.ts"
import type { Gateway } from "./gateway/catalog.ts"
import { entries, gatewayPath, handoff, skillsPath } from "./gateway-handoff.ts"
import type { BotFolder } from "./folder.ts"

export interface ProvisionSettings {
  readonly chat?:
    | {
        /**
         * Makes the bot's inbox, owned by lasso's administrator, and answers
         * the token its relay presents: `keep` while it is still the bot's.
         */
        readonly inbox: (name: string, keep?: string) => Promise<string>
        /** Where a bot on this machine reaches lasso's bot API, such as `http://127.0.0.1:8390`. */
        readonly url: string
        /**
         * Where a bot on another machine reaches it, on that machine: lasso's
         * bots-only listener, which its ssh connection forwards back here.
         * Absent when there is none.
         */
        readonly remoteUrl?: string | undefined
        /** `lasso-chat-relay` on this machine. */
        readonly relay: string
      }
    | undefined
  readonly tools?:
    | {
        /** The bot's token for lasso's tools: `keep` while it is still the bot's. */
        readonly token: (name: string, keep?: string) => Promise<string>
        /** Where a bot on this machine reaches them, such as `http://127.0.0.1:8390/bot-mcp`. */
        readonly url: string
        /** Where a bot on another machine does, through its bots listener; absent when none. */
        readonly remoteUrl?: string | undefined
      }
    | undefined
}

export class ProvisionError extends Error {}

export interface McpFile {
  mcpServers?: Record<string, Record<string, unknown>>
  lassoGateway?: string[]
  [key: string]: unknown
}

/** A user who replaces one of our entries owns it again, even if the old marker remains. */
export function gatewayEntry(file: McpFile, name: string) {
  if (!Array.isArray(file.lassoGateway) || !file.lassoGateway.includes(name)) return false
  const entry = file.mcpServers?.[name]
  const url = typeof entry?.url === "string" ? URL.parse(entry.url) : null
  const auth = (entry?.headers as Record<string, unknown> | undefined)?.Authorization
  return (
    entry?.type === "http" &&
    url?.hostname === "127.0.0.1" &&
    (url.pathname === gatewayPath(name) ||
      (/^(lasso-)*skills$/.test(name) && url.pathname === skillsPath)) &&
    typeof auth === "string" &&
    auth.startsWith("Bearer lbt_")
  )
}

export class InvalidMcpFile extends ActionError {}

export async function readMcpFile(
  folder: BotFolder,
  repair?: (text: string) => Promise<void>,
): Promise<McpFile> {
  const text = await folder.read(".mcp.json")
  if (text === undefined) return {}
  let repaired: McpFile = {}
  try {
    const value: McpFile = JSON.parse(text)
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      if (
        value.mcpServers === undefined ||
        (value.mcpServers !== null &&
          typeof value.mcpServers === "object" &&
          !Array.isArray(value.mcpServers))
      )
        return value
      repaired = { ...value, mcpServers: {} }
    }
  } catch {}
  if (repair) {
    await repair(text)
    return repaired
  }
  throw new InvalidMcpFile(
    "The bot's .mcp.json and its mcpServers must be JSON objects. Fix the file by hand first.",
    409,
  )
}

export async function writeMcpFile(folder: BotFolder, file: McpFile): Promise<void> {
  await folder.write(".mcp.json", `${JSON.stringify(file, null, 2)}\n`, 0o600)
}

/** The MCP server a bot's chat is in its `.mcp.json`, and the channel its session loads. */
export const chatServer = "lasso-chat"
/**
 * The name the same server had before it was lasso-chat. An entry of that
 * name that lasso wrote (its relay, its token) is moved over on the next
 * connect, keeping its token; anything else of that name is the bot's own.
 */
const formerChatServer = "parley"
const formerTokenVar = "PARLEY_BOT_TOKEN"

/** The path lasso's tools are served at, which marks an entry as lasso's. */
export const toolsPath = "/bot-mcp"

/** Whether an entry of a bot's `.mcp.json` is lasso's tools, which lasso wrote. */
export const isToolsEntry = (entry: Record<string, unknown> | undefined): boolean => {
  const url = typeof entry?.url === "string" ? URL.parse(entry.url) : null
  const auth = (entry?.headers as Record<string, unknown> | undefined)?.Authorization
  return (
    entry?.type === "http" &&
    url?.hostname === "127.0.0.1" &&
    url.pathname === toolsPath &&
    typeof auth === "string" &&
    auth.startsWith("Bearer lbt_")
  )
}

/** The entry's name: `lasso`, unless the bot has a `lasso` of its own. */
export const toolsServerName = (servers: Record<string, Record<string, unknown>>): string =>
  servers.lasso === undefined || isToolsEntry(servers.lasso) ? "lasso" : "lasso-tools"

export interface Connected {
  readonly backup?: string
  readonly chat: boolean
  readonly tools: boolean
}

/**
 * Connects a bot to chat and to lasso's tools, whichever are configured. Each
 * entry is written again with the token it holds, while that token is still
 * the bot's, so connecting twice replaces no token and points it at this
 * lasso. Only recognized managed entries change. Other servers are the bot's own.
 */
export async function connectBot(
  bot: BotSpec,
  settings: ProvisionSettings,
  folder: BotFolder,
  gateway?: Gateway,
): Promise<Connected> {
  let backup: string | undefined
  const file = await readMcpFile(folder, async (text) => {
    backup = `.mcp.json.bak.${Date.now()}.${crypto.randomUUID()}`
    await folder.write(backup, text, 0o600)
  })
  const servers = { ...file.mcpServers }
  const remote = bot.machine !== null

  const slot = toolsServerName(servers)
  if (
    settings.tools &&
    Object.hasOwn(servers, slot) &&
    !isToolsEntry(servers[slot]) &&
    !gatewayEntry(file, slot)
  )
    throw new ProvisionError("Both lasso and lasso-tools are in use")
  if (settings.chat) {
    const chat = settings.chat
    const url = remote ? chat.remoteUrl : chat.url
    if (!url) {
      throw new ProvisionError(
        "a bot on another machine reaches lasso through its bots listener: set LASSO_LISTEN_BOTS",
      )
    }
    // An entry already there keeps its token while that is still the bot's,
    // and is pointed at this lasso: connecting again is how a relay moves.
    const former = servers[formerChatServer] as { command?: unknown; env?: unknown } | undefined
    const formerIsOurs =
      typeof former?.command === "string" && /(parley|lasso-chat)-relay$/.test(former.command)
    const had = (servers[chatServer]?.env ?? (formerIsOurs ? former?.env : undefined)) as
      | Record<string, unknown>
      | undefined
    const heldToken = had?.LASSO_CHAT_TOKEN ?? had?.[formerTokenVar]
    const held = typeof heldToken === "string" ? heldToken : undefined
    if (formerIsOurs) delete servers[formerChatServer]
    const token = await chat.inbox(bot.name, held)
    let command = chat.relay
    if (remote) {
      // The relay is this machine's build; on another machine it travels in the bot's folder.
      await folder.write(
        ".lasso/lasso-chat-relay",
        new Uint8Array(await readFile(chat.relay)),
        0o755,
      )
      command = `${folder.path.replace(/\/+$/, "")}/.lasso/lasso-chat-relay`
    }
    servers[chatServer] = {
      command,
      args: [],
      env: { LASSO_CHAT_URL: url, LASSO_CHAT_TOKEN: token },
    }
  }

  // The managed gate URL distinguishes it from an upstream named gate.
  if (servers.gate?.url === "http://127.0.0.1:8730/mcp") delete servers.gate

  let tools: string | undefined
  if (settings.tools) {
    const door = settings.tools
    const url = remote ? door.remoteUrl : door.url
    if (!url) {
      throw new ProvisionError(
        "a bot on another machine reaches lasso through its bots listener: set LASSO_LISTEN_BOTS",
      )
    }
    tools = await writeTools(
      file,
      servers,
      bot.name,
      door,
      url,
      gateway && handoff(gateway, `bot:${bot.name}`),
    )
  }
  await writeMcpFile(folder, { ...file, mcpServers: servers })
  return {
    ...(backup ? { backup } : {}),
    chat: servers[chatServer] !== undefined,
    tools: tools !== undefined,
  }
}

async function writeTools(
  file: McpFile,
  servers: NonNullable<McpFile["mcpServers"]>,
  name: string,
  door: NonNullable<ProvisionSettings["tools"]>,
  url: string,
  granted?: ReturnType<typeof handoff>,
) {
  if (granted)
    for (const key of Object.keys(servers)) if (gatewayEntry(file, key)) delete servers[key]
  const tools = toolsServerName(servers)
  const before = servers[tools] as { headers?: Record<string, unknown> } | undefined
  const bearer = isToolsEntry(servers[tools]) ? before?.headers?.Authorization : undefined
  const held = typeof bearer === "string" ? bearer.replace(/^Bearer\s+/i, "") : undefined
  const Authorization = `Bearer ${await door.token(name, held)}`
  servers[tools] = { type: "http", url, headers: { Authorization } }
  if (granted) {
    const names: string[] = []
    for (const [id, entry] of Object.entries(
      entries(granted, new URL(url).origin, Authorization),
    )) {
      if (Object.hasOwn(servers, id) || id === chatServer) continue
      servers[id] = entry
      names.push(id)
    }
    if (names.length) file.lassoGateway = names
    else delete file.lassoGateway
  }
  return tools
}

/** Reconcile on every start, including supervisor starts. A bot without
 * grants needs no tools token merely to remove a revoked entry. */
export async function startBotGateway(
  bot: BotSpec,
  folder: BotFolder,
  gateway: Gateway,
  door: NonNullable<ProvisionSettings["tools"]>,
) {
  const file = await readMcpFile(folder)
  const granted = handoff(gateway, `bot:${bot.name}`)
  const servers = { ...file.mcpServers }
  const before = { ...file }
  if (granted.servers.length || granted.hasSkills) {
    // Only an explicit connect can replace the fallback tools slot.
    const slot = toolsServerName(servers)
    if (servers[slot] && !isToolsEntry(servers[slot]) && !gatewayEntry(file, slot))
      throw new ProvisionError("Both lasso and lasso-tools are in use")
    const url = bot.machine === null ? door.url : door.remoteUrl
    if (!url) throw new ProvisionError("Remote gateway servers require the bots listener")
    await writeTools(file, servers, bot.name, door, url, granted)
  } else if (Array.isArray(file.lassoGateway)) {
    for (const key of file.lassoGateway) if (gatewayEntry(file, key)) delete servers[key]
    delete file.lassoGateway
  } else return []
  file.mcpServers = servers
  if (!Bun.deepEquals(file, before)) await writeMcpFile(folder, file)
  return file.lassoGateway ?? []
}
