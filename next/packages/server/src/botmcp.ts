// A bot's own MCP servers: the `mcpServers` of its folder's `.mcp.json`,
// which its session loads (and, with `ownMcpOnly`, only those). Lasso lists,
// adds, changes and removes entries; every other key of the file and every
// other entry is kept as it was. The entries lasso writes when a bot is
// connected (chat, lasso's tools) hold tokens and change only by connecting.
//
// A credential never goes into the file: an env or header value names an
// entry of the bot's environment as `${NAME}`, which Claude Code expands from
// the session's own environment, and the session runs under `fnox exec`, so
// NAME is there. `"Authorization": "Bearer ${ISB_TOKEN}"` with ISB_TOKEN in
// the bot's fnox store is the shape.
import type { BotMcpServer } from "@lasso/protocol"
import { ActionError } from "./actions.ts"
import type { BotFolder } from "./folder.ts"
import { chatServer, isToolsEntry } from "./provision.ts"

/** Whether an entry is one lasso writes when it connects a bot. */
export const isManaged = (name: string, entry?: Record<string, unknown>): boolean =>
  name === chatServer || isToolsEntry(entry)

export const serverNameRule = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/

interface McpFile {
  mcpServers?: Record<string, Record<string, unknown>>
  [key: string]: unknown
}

export async function readMcpFile(folder: BotFolder): Promise<McpFile> {
  const text = await folder.read(".mcp.json")
  if (text === undefined) return {}
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      return value as McpFile
  } catch {}
  throw new ActionError("the bot's .mcp.json is not a JSON object; fix it by hand first", 409)
}

/** Writes the file whole, through a temporary one, readable by its owner only. */
export async function writeMcpFile(folder: BotFolder, file: McpFile): Promise<void> {
  await folder.write(".mcp.json", `${JSON.stringify(file, null, 2)}\n`, 0o600)
}

const reference = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/g

/** The environment names a value refers to as `${NAME}`. */
export const referencesIn = (value: string): ReadonlyArray<string> =>
  [...value.matchAll(reference)].map((match) => match[1] as string)

/** A name that usually holds a credential. */
const credentialName = /token|secret|key|password|passwd|auth|cookie|credential|session/i

/** Only references, with at most a scheme word before them, such as `Bearer ${X}`. */
const onlyReferences =
  /^\s*(?:(?:Bearer|Basic|Token)\s+)?(?:\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}\s*)+$/

const shown = (name: string, value: unknown, managed: boolean): string => {
  const text = String(value)
  if (onlyReferences.test(text)) return text
  if (managed || credentialName.test(name)) return "(set)"
  return text
}

const strings = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** Every server of the bot's `.mcp.json`, with nothing secret in it. */
export async function listServers(folder: BotFolder): Promise<ReadonlyArray<BotMcpServer>> {
  const file = await readMcpFile(folder)
  return Object.entries(file.mcpServers ?? {}).map(([name, entry]) => {
    const managed = isManaged(name, entry)
    const type = typeof entry.type === "string" ? entry.type : entry.command ? "stdio" : "other"
    const kind = type === "stdio" || type === "http" || type === "sse" ? type : "other"
    const pairs = (record: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(record).map(([key, value]) => [key, shown(key, value, managed)]),
      )
    return {
      name,
      kind,
      command: typeof entry.command === "string" ? entry.command : null,
      args: Array.isArray(entry.args) ? entry.args.map(String) : [],
      url: typeof entry.url === "string" ? entry.url : null,
      env: pairs(strings(entry.env)),
      headers: pairs(strings(entry.headers)),
      managed,
    }
  })
}

export interface ServerInput {
  readonly server: string
  readonly type?: "stdio" | "http" | "sse" | undefined
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly url?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

/** The entry an input describes, refused when it would hold a credential. */
export function entryOf(input: ServerInput): {
  entry: Record<string, unknown>
  references: ReadonlyArray<string>
} {
  if (!serverNameRule.test(input.server)) {
    throw new ActionError("a server's name is letters, digits, and . _ - (at most 63)")
  }
  if (input.server === chatServer) {
    throw new ActionError(`${input.server} is lasso's own entry; connect_bot writes it`, 409)
  }
  const type = input.type ?? (input.url ? "http" : "stdio")
  const references: Array<string> = []
  const checked = (what: string, record: Readonly<Record<string, string>> | undefined) => {
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(record ?? {})) {
      if (key.trim() === "") throw new ActionError(`a ${what} needs a name`)
      const named = referencesIn(value)
      references.push(...named)
      if (named.length === 0 && credentialName.test(key)) {
        throw new ActionError(
          `${key} looks like a credential: put it in the bot's environment (set_bot_env) and write \${NAME} here, so the file holds no secret`,
        )
      }
      out[key] = value
    }
    return out
  }
  if (type === "stdio") {
    if (!input.command || input.command.trim() === "") {
      throw new ActionError("a stdio server needs a command")
    }
    if (input.url || input.headers) throw new ActionError("a stdio server has no url or headers")
    const env = checked("variable", input.env)
    return {
      entry: {
        type: "stdio",
        command: input.command,
        args: [...(input.args ?? [])],
        ...(Object.keys(env).length > 0 ? { env } : {}),
      },
      references,
    }
  }
  if (!input.url || !/^https?:\/\//.test(input.url)) {
    throw new ActionError(`a ${type} server needs an http or https url`)
  }
  if (input.command || input.args || input.env) {
    throw new ActionError(`a ${type} server has no command, args or env`)
  }
  const headers = checked("header", input.headers)
  references.push(...referencesIn(input.url))
  return {
    entry: { type, url: input.url, ...(Object.keys(headers).length > 0 ? { headers } : {}) },
    references,
  }
}

/** Adds or replaces one server; answers it as `listServers` shows it. */
export async function setServer(folder: BotFolder, input: ServerInput): Promise<BotMcpServer> {
  const { entry } = entryOf(input)
  const file = await readMcpFile(folder)
  if (isManaged(input.server, file.mcpServers?.[input.server])) {
    throw new ActionError(`${input.server} is lasso's own entry; connect_bot writes it`, 409)
  }
  await writeMcpFile(folder, {
    ...file,
    mcpServers: { ...file.mcpServers, [input.server]: entry },
  })
  const listed = (await listServers(folder)).find((one) => one.name === input.server)
  if (!listed) throw new ActionError("the server was not written", 500)
  return listed
}

export async function removeServer(folder: BotFolder, server: string): Promise<void> {
  const file = await readMcpFile(folder)
  if (isManaged(server, file.mcpServers?.[server])) {
    throw new ActionError(
      `${server} is lasso's own entry; it goes when the bot is disconnected`,
      409,
    )
  }
  if (!file.mcpServers?.[server]) throw new ActionError(`the bot has no server ${server}`, 404)
  const { [server]: _gone, ...rest } = file.mcpServers
  await writeMcpFile(folder, { ...file, mcpServers: rest })
}
