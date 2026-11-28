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
import type { BotFolder } from "./folder.ts"

export interface ProvisionSettings {
  readonly chat?:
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
        /** `lasso-chat-relay` on this machine. */
        readonly relay: string
      }
    | undefined
  readonly tools?:
    | {
        /** The bot's token for lasso's tools: `keep` while it is still the bot's. */
        readonly token: (name: string, keep?: string) => string
        /** Where a bot on this machine reaches them, such as `http://127.0.0.1:8390/bot-mcp`. */
        readonly url: string
        /** Where a bot on another machine does, through its bots listener; absent when none. */
        readonly remoteUrl?: string | undefined
      }
    | undefined
}

export class ProvisionError extends Error {}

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
export const isToolsEntry = (entry: Record<string, unknown> | undefined): boolean =>
  typeof entry?.url === "string" && new URL(entry.url, "http://x").pathname === toolsPath

/** The entry's name: `lasso`, unless the bot has a `lasso` of its own. */
export const toolsServerName = (servers: Record<string, Record<string, unknown>>): string =>
  servers.lasso === undefined || isToolsEntry(servers.lasso) ? "lasso" : "lasso-tools"

export interface Connected {
  readonly chat: boolean
  readonly tools: boolean
}

/**
 * Connects a bot to chat and to lasso's tools, whichever are configured. Each
 * entry is written again with the token it holds, while that token is still
 * the bot's, so connecting twice replaces no token and points it at this
 * lasso. A `gate` entry, from when gate served a bot's tools, is removed.
 * Every other entry of the file is the bot's own and is kept.
 */
export async function connectBot(
  bot: BotSpec,
  settings: ProvisionSettings,
  folder: BotFolder,
): Promise<Connected> {
  const file = await readMcp(folder)
  const servers = { ...file.mcpServers }
  const remote = bot.machine !== null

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
    const token = chat.inbox(bot.name, held)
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

  // Gate served a bot's tools once; lasso serves them now.
  delete servers.gate

  let tools: string | undefined
  if (settings.tools) {
    const door = settings.tools
    const url = remote ? door.remoteUrl : door.url
    if (!url) {
      throw new ProvisionError(
        "a bot on another machine reaches lasso through its bots listener: set LASSO_LISTEN_BOTS",
      )
    }
    tools = toolsServerName(servers)
    const before = servers[tools] as { headers?: Record<string, unknown> } | undefined
    const bearer = isToolsEntry(servers[tools]) ? before?.headers?.Authorization : undefined
    const held = typeof bearer === "string" ? bearer.replace(/^Bearer\s+/i, "") : undefined
    servers[tools] = {
      type: "http",
      url,
      headers: { Authorization: `Bearer ${door.token(bot.name, held)}` },
    }
  }

  await folder.write(
    ".mcp.json",
    `${JSON.stringify({ ...file, mcpServers: servers }, null, 2)}\n`,
    0o600,
  )
  return { chat: servers[chatServer] !== undefined, tools: tools !== undefined }
}
