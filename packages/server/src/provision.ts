// Connecting a bot: its inbox in chat (throne's own, in-process), its token
// for throne's tools (`bot-tools.ts`), and the two entries in its folder's
// `.mcp.json` that make its session use them, both MCP over HTTP with the
// token as a bearer. A token is given once, at creation; throne writes it into
// the bot's own `.mcp.json` (mode 600) and keeps no copy. When the entry is
// missing the token is replaced, since the old one cannot be read back.
//
// A bot on another machine reaches throne at 127.0.0.1:<the bots listener's
// port> on that machine: its ssh connection carries that port back here (a
// RemoteForward in the Host's ~/.ssh/config block). Throne opens no port for it.
import type { BotSpec } from "@throne/protocol"
import { ActionError } from "./actions.ts"
import type { Gateway } from "./gateway/catalog.ts"
import { entries, gatewayPath, handoff, skillsPath } from "./gateway-handoff.ts"
import { mcpFilesOf } from "./channel-push.ts"
import type { BotFolder } from "./folder.ts"
import { FORMER_NAME, formerName, presentName } from "@throne/protocol"

export interface ProvisionSettings {
  readonly chat?:
    | {
        /**
         * Makes the bot's inbox, owned by throne's administrator, and answers
         * the token its session presents: `keep` while it is still the bot's.
         */
        readonly inbox: (name: string, keep?: string) => Promise<string>
        /** Where a bot on this machine reaches throne's bot API, such as `http://127.0.0.1:8390`. */
        readonly url: string
        /**
         * Where a bot on another machine reaches it, on that machine: throne's
         * bots-only listener, which its ssh connection forwards back here.
         * Absent when there is none.
         */
        readonly remoteUrl?: string | undefined
      }
    | undefined
  readonly tools?:
    | {
        /** The bot's token for throne's tools: `keep` while it is still the bot's. */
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
  throneGateway?: string[]
  [key: string]: unknown
}

/** A user who replaces one of our entries owns it again, even if the old marker remains. */
export function gatewayEntry(file: McpFile, name: string) {
  if (!Array.isArray(file.throneGateway) || !file.throneGateway.includes(name)) return false
  const entry = file.mcpServers?.[name]
  const url = typeof entry?.url === "string" ? URL.parse(entry.url) : null
  const auth = (entry?.headers as Record<string, unknown> | undefined)?.Authorization
  return (
    entry?.type === "http" &&
    url?.hostname === "127.0.0.1" &&
    (url.pathname === gatewayPath(name) ||
      (/^(?:[a-z]+-)*skills$/.test(name) && url.pathname === skillsPath)) &&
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
        return presentEntries(value)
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
export const chatServer = "throne-chat"
/**
 * The name the same server had before it was throne-chat. An entry of that
 * name that throne wrote (its relay, its token) is moved over on the next
 * connect, keeping its token; anything else of that name is the bot's own.
 */
const formerChatServer = "parley"
const formerTokenVar = "PARLEY_BOT_TOKEN"
const CHAT_RELAY = new RegExp(`(parley|throne-chat|${FORMER_NAME}-chat)-relay$`)

/**
 * The chat token a `throne-chat` entry holds: its bearer, or the relay's
 * environment an entry throne wrote before bots spoke MCP over HTTP.
 */
export function heldChatToken(entry: Record<string, unknown> | undefined): string | undefined {
  const auth = (entry?.headers as Record<string, unknown> | undefined)?.Authorization
  if (typeof auth === "string" && /^Bearer\s+pb_/i.test(auth))
    return auth.replace(/^Bearer\s+/i, "")
  const env = entry?.env as Record<string, unknown> | undefined
  const token = env?.THRONE_CHAT_TOKEN ?? env?.[formerName("THRONE_CHAT_TOKEN")] ?? env?.[formerTokenVar]
  return typeof token === "string" ? token : undefined
}

/** Whether an entry is one throne wrote for chat: its token, or its relay as the command. */
const isChatEntry = (entry: Record<string, unknown> | undefined): boolean =>
  heldChatToken(entry) !== undefined ||
  (typeof entry?.command === "string" && CHAT_RELAY.test(entry.command))

/**
 * A bot's MCP file as throne reads it: the entries throne wrote under its
 * former name are its own, by their tokens, and take their present names. An
 * entry of such a name that is not throne's stays the bot's.
 */
export function presentEntries(file: McpFile): McpFile {
  const next: McpFile = { ...file }
  const marker = formerName("throneGateway")
  if (Array.isArray(next[marker])) {
    next.throneGateway ??= next[marker] as string[]
    delete next[marker]
  }
  if (!file.mcpServers) return next
  next.mcpServers = Object.fromEntries(
    Object.entries(file.mcpServers).map(([name, entry]) => {
      const now = presentName(name)
      const ours =
        now === chatServer
          ? isChatEntry(entry)
          : (now === "throne" || now === "throne-tools") && isToolsEntry(entry)
      return [now !== name && ours && !Object.hasOwn(file.mcpServers!, now) ? now : name, entry]
    }),
  )
  return next
}

/**
 * The throne-chat entry of `servers` written as this throne serves it, keeping
 * its token while that is still the bot's. An entry of the former name that is
 * throne's moves over.
 */
async function writeChat(
  servers: NonNullable<McpFile["mcpServers"]>,
  bot: BotSpec,
  chat: NonNullable<ProvisionSettings["chat"]>,
): Promise<void> {
  const url = bot.machine === null ? chat.url : chat.remoteUrl
  if (!url) {
    throw new ProvisionError(
      "a bot on another machine reaches throne through its bots listener: set THRONE_LISTEN_BOTS",
    )
  }
  // An entry already there keeps its token while that is still the bot's,
  // and is pointed at this throne: connecting again is how a bot moves.
  const former = servers[formerChatServer] as Record<string, unknown> | undefined
  const formerIsOurs =
    typeof former?.command === "string" && CHAT_RELAY.test(former.command)
  const held =
    heldChatToken(servers[chatServer]) ?? heldChatToken(formerIsOurs ? former : undefined)
  if (formerIsOurs) delete servers[formerChatServer]
  const token = await chat.inbox(bot.name, held)
  servers[chatServer] = {
    type: "http",
    url: `${url.replace(/\/+$/, "")}/mcp`,
    headers: { Authorization: `Bearer ${token}` },
  }
}

/**
 * Before a bot starts: each MCP file its harness reads that holds throne's chat
 * entry (a relay's included) gets the one that reaches throne over HTTP, with
 * the same token. A bot never connected is left alone. Answers whether the
 * entry the session is to read is that one.
 */
export async function refreshChat(
  bot: BotSpec,
  chat: ProvisionSettings["chat"],
  folder: BotFolder,
): Promise<boolean> {
  if (!chat) return false
  let reads: boolean | undefined
  for (const path of mcpFilesOf(bot.harness === "omp" ? "omp" : "claude")) {
    const text = await folder.read(path).catch(() => undefined)
    if (text === undefined) continue
    let file: McpFile
    try {
      file = JSON.parse(text) as McpFile
    } catch {
      if (path === ".mcp.json") {
        throw new InvalidMcpFile(
          "The bot's .mcp.json is not JSON. Fix the file by hand first.",
          409,
        )
      }
      continue
    }
    const present = presentEntries(file)
    const servers = { ...present.mcpServers }
    const ours =
      isChatEntry(servers[chatServer]) ||
      CHAT_RELAY.test(String(servers[formerChatServer]?.command ?? ""))
    if (ours) {
      await writeChat(servers, bot, chat)
      const next = { ...present, mcpServers: servers }
      if (!Bun.deepEquals(file, next)) {
        await folder.write(path, `${JSON.stringify(next, null, 2)}\n`, 0o600)
      }
    }
    // The first file that names it is the one the harness reads it from.
    if (reads === undefined && servers[chatServer] !== undefined) reads = ours
  }
  return reads ?? false
}

/** The path throne's tools are served at, which marks an entry as throne's. */
export const toolsPath = "/bot-mcp"

/** Whether an entry of a bot's `.mcp.json` is throne's tools, which throne wrote. */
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

/** The entry's name: `throne`, unless the bot has a `throne` of its own. */
export const toolsServerName = (servers: Record<string, Record<string, unknown>>): string =>
  servers.throne === undefined || isToolsEntry(servers.throne) ? "throne" : "throne-tools"

export interface Connected {
  readonly backup?: string
  readonly chat: boolean
  readonly tools: boolean
}

/**
 * Connects a bot to chat and to throne's tools, whichever are configured. Each
 * entry is written again with the token it holds, while that token is still
 * the bot's, so connecting twice replaces no token and points it at this
 * throne. Only recognized managed entries change. Other servers are the bot's own.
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
    throw new ProvisionError("Both throne and throne-tools are in use")
  if (settings.chat) await writeChat(servers, bot, settings.chat)

  // The managed gate URL distinguishes it from an upstream named gate.
  if (servers.gate?.url === "http://127.0.0.1:8730/mcp") delete servers.gate

  let tools: string | undefined
  if (settings.tools) {
    const door = settings.tools
    const url = remote ? door.remoteUrl : door.url
    if (!url) {
      throw new ProvisionError(
        "a bot on another machine reaches throne through its bots listener: set THRONE_LISTEN_BOTS",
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
    if (names.length) file.throneGateway = names
    else delete file.throneGateway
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
      throw new ProvisionError("Both throne and throne-tools are in use")
    const url = bot.machine === null ? door.url : door.remoteUrl
    if (!url) throw new ProvisionError("Remote gateway servers require the bots listener")
    await writeTools(file, servers, bot.name, door, url, granted)
  } else if (Array.isArray(file.throneGateway)) {
    for (const key of file.throneGateway) if (gatewayEntry(file, key)) delete servers[key]
    delete file.throneGateway
  } else return []
  file.mcpServers = servers
  if (!Bun.deepEquals(file, before)) await writeMcpFile(folder, file)
  return file.throneGateway ?? []
}
