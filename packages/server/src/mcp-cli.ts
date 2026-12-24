// `throne mcp …`: an MCP server's tools as a command line, this throne's own
// /mcp unless --url names another. It lists the tools, prints one's
// definition, and calls one with flags made from its input schema; what it
// prints is JSON. A port of mcp2cli's MCP mode (its tool aliases, flags,
// coercion and output), over the MCP SDK's client.
//
//   throne mcp [--url URL] [--header "Name: value"]... [--search TEXT] [--compact] [--json]
//       the tools: name (the command), toolName, description; --json adds
//       each one's parameters
//   throne mcp [options] --schema TOOL       the tool's definition as the server gave it
//   throne mcp [options] TOOL --help         its flags
//   throne mcp [options] TOOL [--param value]... [--req-json JSON | --stdin] [--json]
//       calls it. A text answer that is JSON is printed as JSON, other text as
//       it is; --json prints the whole result. A tool's error exits 1.
//
// The default server is throne at $THRONE_URL, else this machine's
// (127.0.0.1:$THRONE_PORT, 8390 by default), as this terminal
// ($HC_TERMINAL_ID) when there is one. A header's value can be env:NAME or
// file:PATH, so a token stays out of the command line.
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { readFileSync } from "node:fs"
import { throneVersion } from "./version.ts"

type Env = Record<string, string | undefined>
type Json = Record<string, unknown>

/** A mistake on the command line (exit 2), or a failure (exit 1). */
export class McpCliError extends Error {
  constructor(
    message: string,
    readonly code = 1,
  ) {
    super(message)
  }
}

const usageError = (message: string) => new McpCliError(message, 2)

/** This throne's /mcp: $THRONE_URL, else 127.0.0.1:$THRONE_PORT (8390). */
export const localMcp = (env: Env = process.env): string => {
  const url = env.THRONE_URL?.trim()
  const base = url
    ? url.replace(/\/+$/, "")
    : `http://127.0.0.1:${env.THRONE_PORT?.trim() || "8390"}`
  return `${base}/mcp`
}

/** snake_case and camelCase to kebab-case, as mcp2cli names commands and flags. */
export function kebab(name: string): string {
  let out = ""
  for (let at = 0; at < name.length; at++) {
    let char = name[at]!
    if (char === "_") char = "-"
    if (at > 0 && char >= "A" && char <= "Z") {
      const prev = name[at - 1]!
      if ((prev >= "a" && prev <= "z") || (prev >= "0" && prev <= "9")) out += "-"
    }
    out += char
  }
  return out.toLowerCase()
}

export interface Tool {
  readonly name: string
  readonly description?: string | undefined
  readonly inputSchema?: unknown
  readonly [key: string]: unknown
}

export interface Parameter {
  /** The flag, without its dashes. */
  name: string
  /** The argument's key in the schema. */
  key: string
  kind: string
  item: string
  type: string
  required: boolean
  description: string
  choices?: ReadonlyArray<unknown> | undefined
}

/** Each tool's command: its name in kebab-case, numbered when two would share one. */
export function aliases(tools: ReadonlyArray<Tool>): string[] {
  const names = tools.map((tool) => kebab(tool.name))
  const groups = new Map<string, number[]>()
  names.forEach((name, at) => groups.set(name, [...(groups.get(name) ?? []), at]))
  for (const [name, ids] of groups) {
    if (ids.length < 2) continue
    ids.sort((a, b) =>
      tools[a]!.name < tools[b]!.name ? -1 : tools[a]!.name > tools[b]!.name ? 1 : 0,
    )
    let n = 2
    for (const id of ids.slice(1)) {
      for (;;) {
        const alias = `${name}-${n++}`
        if (!groups.has(alias)) {
          names[id] = alias
          break
        }
      }
    }
  }
  return names
}

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** The schema a property means: local $refs followed, a single non-null anyOf/oneOf/allOf taken. */
function resolveSchema(root: Json, schema: Json): Json {
  let s = schema
  for (let step = 0; step < 16; step++) {
    const ref = typeof s.$ref === "string" ? s.$ref : ""
    if (ref.startsWith("#/")) {
      let target: unknown = root
      for (const part of ref.slice(2).split("/")) {
        const key = part.replaceAll("~1", "/").replaceAll("~0", "~")
        target = isObject(target) ? target[key] : undefined
      }
      if (!isObject(target)) return s
      s = target
      continue
    }
    let branch: Json | undefined
    for (const key of ["anyOf", "oneOf", "allOf"]) {
      const alternatives = Array.isArray(s[key]) ? (s[key] as unknown[]) : []
      if (alternatives.length === 0) continue
      for (const one of alternatives) {
        const a = isObject(one) ? one : {}
        if (a.type !== "null") {
          if (branch) return s
          branch = a
        }
      }
      break
    }
    if (!branch || s.type !== undefined) return s
    s = branch
  }
  return s
}

/** The JSON type a flag's value is read as: "", a type, or "integer|str" / "number|str". */
function kindOf(s: Json): string {
  if (typeof s.type === "string") return s.type
  if (Array.isArray(s.type)) {
    const found = s.type.find((one) => typeof one === "string" && one !== "null")
    if (typeof found === "string") return found
  }
  if (Array.isArray(s.enum) && s.enum.length > 0) {
    let kind = "integer"
    for (const value of s.enum) {
      if (typeof value !== "number") return ""
      if (!Number.isInteger(value)) kind = "number"
    }
    return kind
  }
  for (const key of ["anyOf", "oneOf"]) {
    const branches = Array.isArray(s[key]) ? (s[key] as unknown[]) : []
    let numeric = ""
    let other = false
    for (const one of branches) {
      const type = isObject(one) ? one.type : undefined
      if (type === "integer") numeric ||= "integer"
      else if (type === "number") numeric = "number"
      else if (type !== "null") other = true
    }
    if (numeric) return other ? `${numeric}|str` : numeric
  }
  return ""
}

/** A tool's flags, one per property of its input schema, in the server's order. */
export function parameters(tool: Tool): Parameter[] {
  const root = isObject(tool.inputSchema) ? tool.inputSchema : undefined
  if (!root) return []
  const schema = resolveSchema(root, root)
  const props = isObject(schema.properties) ? schema.properties : {}
  const required = new Set(
    (Array.isArray(schema.required) ? schema.required : []).filter(
      (one): one is string => typeof one === "string",
    ),
  )
  const params: Parameter[] = []
  for (const key of Object.keys(props)) {
    const source = isObject(props[key]) ? props[key] : {}
    const s = resolveSchema(root, source)
    const kind = kindOf(s)
    const p: Parameter = {
      name: kebab(key),
      key,
      kind,
      item: kindOf(resolveSchema(root, isObject(s.items) ? s.items : {})),
      type: "str",
      required: required.has(key),
      description:
        (typeof source.description === "string" && source.description) ||
        (typeof s.description === "string" && s.description) ||
        key,
      choices: Array.isArray(s.enum) ? s.enum : undefined,
    }
    if (kind.startsWith("integer")) p.type = `int${kind.slice("integer".length)}`
    else if (kind.startsWith("number")) p.type = `float${kind.slice("number".length)}`
    else if (kind === "boolean") p.type = "boolean"
    else if (kind === "array" || kind === "object") p.description += ` (JSON ${kind})`
    params.push(p)
  }
  // A property named like one of the call's own flags is --arg-<name>.
  const natural = new Set(params.map((p) => p.name))
  const used = new Set(["help", "stdin", "req-json"])
  for (const p of params) {
    let name = p.name
    if (used.has(name)) {
      const stem = `arg-${name}`
      name = stem
      for (let n = 2; used.has(name) || natural.has(name); n++) name = `${stem}-${n}`
    }
    used.add(name)
    p.name = name
  }
  return params
}

const parseJson = (text: string): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

/** A list given as comma-separated items, each read as the items' type. */
const listOf = (value: string, item: string): unknown[] =>
  value.split(",").map((part) => coerce(part.trim(), item, ""))

/** A flag's text as its property's JSON type. */
export function coerce(value: string, kind: string, item: string): unknown {
  switch (kind) {
    case "integer":
    case "number":
    case "integer|str":
    case "number|str": {
      const parsed = value.startsWith('"') ? { ok: false as const } : parseJson(value)
      if (
        parsed.ok &&
        typeof parsed.value === "number" &&
        (!kind.startsWith("integer") || !/[.eE]/.test(value))
      ) {
        return parsed.value
      }
      if (kind.endsWith("|str")) return value
      throw new McpCliError(`expected ${kind}`)
    }
    case "boolean":
      if (["true", "1", "yes"].includes(value.toLowerCase())) return true
      if (["false", "0", "no"].includes(value.toLowerCase())) return false
      throw new McpCliError("expected boolean")
    case "object": {
      const parsed = parseJson(value)
      if (!parsed.ok || !isObject(parsed.value)) throw new McpCliError("expected JSON object")
      return parsed.value
    }
    case "array": {
      const parsed = parseJson(value)
      if (parsed.ok && Array.isArray(parsed.value)) return parsed.value
      if (value.trim().startsWith("[")) throw new McpCliError("invalid JSON array")
      return listOf(value, item)
    }
    case "": {
      const trimmed = value.trim()
      if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
        const parsed = parseJson(trimmed)
        if (parsed.ok) return parsed.value
      }
      return value
    }
    default:
      return value
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A call's arguments from its flags: --name value, --name=value, --flag, --no-flag, --req-json, --stdin. */
export function callArguments(
  params: ReadonlyArray<Parameter>,
  args: ReadonlyArray<string>,
  stdin: () => string = () => readFileSync(0, "utf8"),
): Json {
  const flags = new Map(params.map((p) => [p.name, p]))
  const values: Json = {}
  let source = ""
  const rest = [...args]
  while (rest.length > 0) {
    const arg = rest.shift()!
    const at = arg.indexOf("=")
    const option = at === -1 ? arg : arg.slice(0, at)
    const has = at !== -1
    let inline = has ? arg.slice(at + 1) : ""
    if (!option.startsWith("--")) throw usageError("expected --parameter flag")
    const name = option.slice(2)
    let p = flags.get(name)
    let negative = false
    if (!p && name.startsWith("no-")) {
      const flag = flags.get(name.slice(3))
      if (flag?.kind === "boolean") {
        p = flag
        negative = true
      }
    }
    if (!p && name !== "req-json" && name !== "stdin") {
      throw usageError(`unknown parameter ${option}`)
    }
    if (name === "stdin" || negative) {
      if (has) throw usageError(`${option} does not accept a value`)
    } else if (p?.kind === "boolean" && !has && (rest.length === 0 || rest[0]!.startsWith("--"))) {
      inline = "true"
    } else if (!has) {
      if (rest.length === 0 || rest[0]!.startsWith("--")) {
        throw usageError(`${option} requires a value`)
      }
      inline = rest.shift()!
    }
    if (name === "req-json" || name === "stdin") {
      if (source) throw usageError(`${option} not allowed with ${source}`)
      source = option
      const parsed = parseJson(name === "stdin" ? stdin() : inline)
      if (!parsed.ok) throw new McpCliError(`invalid JSON in ${option}`)
      if (!isObject(parsed.value)) throw new McpCliError(`${option} expects a JSON object`)
      for (const [key, value] of Object.entries(parsed.value)) {
        if (key in values && !same(values[key], value)) {
          const flag = params.find((one) => one.key === key)?.name ?? kebab(key)
          throw new McpCliError(`--${flag} conflicts with the ${source} JSON`)
        }
        values[key] = value
      }
      continue
    }
    const param = p!
    let value: unknown
    try {
      value = coerce(negative ? "false" : inline, param.kind, param.item)
    } catch (error) {
      throw new McpCliError(`${option}: ${(error as Error).message}`)
    }
    if (param.choices && param.choices.length > 0 && !param.choices.some((c) => same(c, value))) {
      throw new McpCliError(`invalid choice for ${option}`)
    }
    if (param.key in values && !same(values[param.key], value)) {
      throw new McpCliError(
        source
          ? `--${param.name} conflicts with the ${source} JSON`
          : `conflicting values for --${param.name}`,
      )
    }
    values[param.key] = value
  }
  for (const p of params) {
    if (p.required && !(p.key in values)) throw new McpCliError(`missing required --${p.name}`)
  }
  return values
}

/** A header's value as given, env:NAME or file:PATH read. */
function resolveValue(value: string, env: Env): string {
  if (value.startsWith("env:")) {
    const got = env[value.slice(4)]
    if (got === undefined) throw usageError(`environment variable ${value.slice(4)} is not set`)
    return got
  }
  if (value.startsWith("file:")) {
    try {
      return readFileSync(value.slice(5), "utf8").trim()
    } catch {
      throw usageError(`cannot read ${value.slice(5)}`)
    }
  }
  return value
}

export function headerPair(pair: string, env: Env = process.env): [string, string] {
  const at = pair.indexOf(":")
  const name = at === -1 ? "" : pair.slice(0, at).trim()
  if (!name) throw usageError("invalid header format: expected Name:Value")
  const value = resolveValue(pair.slice(at + 1).trim(), env)
  if (/[\r\n\0]/.test(value)) throw usageError("invalid header value")
  return [name, value]
}

interface Options {
  url: string
  headers: Record<string, string>
  search?: string
  schema?: string
  compact: boolean
  json: boolean
  pretty: boolean
}

/** The options before the tool's name, and what follows it. */
export function parseOptions(
  args: ReadonlyArray<string>,
  env: Env = process.env,
): { options: Options; rest: string[] } {
  const options: Options = { url: "", headers: {}, compact: false, json: false, pretty: false }
  const given: string[] = []
  let at = 0
  const value = (flag: string): string => {
    const next = args[++at]
    if (next === undefined) throw usageError(`${flag} needs a value`)
    return next
  }
  for (; at < args.length; at++) {
    const arg = args[at]!
    if (!arg.startsWith("--")) break
    const eq = arg.indexOf("=")
    const flag = eq === -1 ? arg : arg.slice(0, eq)
    const take = () => (eq === -1 ? value(flag) : arg.slice(eq + 1))
    switch (flag) {
      case "--url":
        options.url = resolveValue(take(), env)
        break
      case "--header":
      case "--auth-header":
        given.push(take())
        break
      case "--search":
        options.search = take()
        break
      case "--schema":
        options.schema = take()
        break
      case "--list":
        break
      case "--compact":
        options.compact = true
        break
      case "--json":
        options.json = true
        break
      case "--pretty":
        options.pretty = true
        break
      default:
        throw usageError(`unknown option ${flag}`)
    }
  }
  if (!options.url) {
    options.url = localMcp(env)
    // This throne hears who is calling: the terminal, as its other commands say it.
    if (env.HC_TERMINAL_ID) options.headers["X-Throne-Terminal"] = env.HC_TERMINAL_ID
  }
  for (const pair of given) {
    const [name, header] = headerPair(pair, env)
    options.headers[name] = header
  }
  return { options, rest: args.slice(at) }
}

/** What the command does once connected: what it prints, and its exit status. */
export interface McpSession {
  listTools(): Promise<Tool[]>
  callTool(name: string, args: Json): Promise<Json>
}

async function connect(options: Options): Promise<{ session: McpSession; close(): Promise<void> }> {
  const client = new Client({ name: "throne mcp", version: throneVersion })
  const transport = new StreamableHTTPClientTransport(new URL(options.url), {
    requestInit: { headers: options.headers },
  })
  try {
    await client.connect(transport)
  } catch (error) {
    throw new McpCliError(`no MCP server answers at ${options.url}: ${(error as Error).message}`)
  }
  return {
    session: {
      async listTools() {
        const tools: Tool[] = []
        const seen = new Set<string>()
        let cursor: string | undefined
        for (;;) {
          const page = await client.listTools(cursor === undefined ? {} : { cursor })
          tools.push(...(page.tools as Tool[]))
          cursor = page.nextCursor
          if (!cursor) return tools
          if (seen.has(cursor) || seen.size >= 1024) {
            throw new McpCliError("invalid or excessive pagination")
          }
          seen.add(cursor)
        }
      },
      async callTool(name, args) {
        return (await client.callTool({ name, arguments: args })) as Json
      },
    },
    close: () => client.close(),
  }
}

interface Out {
  out(text: string): void
  err(text: string): void
  pretty: boolean
}

const emit = (io: Out, value: unknown) =>
  io.out(`${JSON.stringify(value, null, io.pretty ? 2 : undefined)}\n`)

/** A text answer that is JSON as JSON, other text as it is. */
const writeResult = (io: Out, data: unknown) => {
  if (typeof data === "string") {
    const parsed = parseJson(data)
    if (!parsed.ok) return io.out(`${data}\n`)
    data = parsed.value
  }
  emit(io, data)
}

/** The result as mcp2cli's --json prints it: _meta as meta, every field there. */
function envelope(result: Json): Json {
  const meta = (node: Json) => {
    const { _meta, ...rest } = node
    return { ...rest, meta: _meta ?? rest.meta ?? null }
  }
  const content = Array.isArray(result.content)
    ? result.content.map((block) =>
        isObject(block) ? { ...meta(block), annotations: block.annotations ?? null } : block,
      )
    : result.content
  return {
    ...meta(result),
    content,
    structuredContent: result.structuredContent ?? null,
    isError: result.isError ?? false,
  }
}

function help(io: Out, alias: string, tool: Tool, params: ReadonlyArray<Parameter>) {
  const lines = [`usage: throne mcp ${alias} [options]`, tool.description ?? "", ""]
  if (!params.some((p) => p.name === "schema")) {
    lines.push("  --schema  Print the raw tool definition")
  }
  if (params.length > 0) lines.push("  --req-json JSON | --stdin")
  for (const p of params) {
    let label = `--${p.name} ${p.type}`
    if (p.kind === "boolean") {
      label = `--${p.name}`
      if (!params.some((one) => one.name === `no-${p.name}`)) label += ` | --no-${p.name}`
    }
    if (p.required) label += " (required)"
    const choices = p.choices?.length ? ` [${p.choices.map(String).join(" ")}]` : ""
    lines.push(`  ${label.padEnd(35)} ${p.description}${choices}`)
  }
  io.out(`${lines.join("\n")}\n`)
}

/** The command against a connected server: what it prints, and its exit status. */
export async function mcpCommand(
  options: Options,
  rest: ReadonlyArray<string>,
  session: () => Promise<McpSession>,
  io: Out,
  stdin?: () => string,
): Promise<number> {
  const mcp = await session()
  const tools = await mcp.listTools()
  const names = aliases(tools)
  if (options.schema === undefined && rest.length === 0) {
    const needle = options.search?.toLowerCase()
    const rows = tools
      .map((tool, at) => ({ name: names[at]!, toolName: tool.name, tool }))
      .filter(
        (row) =>
          needle === undefined ||
          row.name.toLowerCase().includes(needle) ||
          (row.tool.description ?? "").toLowerCase().includes(needle),
      )
    if (options.compact)
      emit(
        io,
        rows.map((row) => row.name),
      )
    else {
      emit(
        io,
        rows.map((row) => ({
          name: row.name,
          description: row.tool.description ?? "",
          toolName: row.toolName,
          ...(options.json ? { parameters: parameters(row.tool) } : {}),
        })),
      )
    }
    return 0
  }
  const query = options.schema ?? rest[0]!
  let at = names.indexOf(query)
  if (at < 0 || options.schema !== undefined) {
    const exact = tools.findIndex((tool) => tool.name === query)
    if (exact >= 0) at = exact
  }
  if (at < 0) throw new McpCliError(`no tool named '${query}'; run throne mcp for the list`)
  const tool = tools[at]!
  if (options.schema !== undefined) {
    emit(io, tool)
    return 0
  }
  const params = parameters(tool)
  const flags = rest.slice(1)
  if (flags.includes("--schema") && !params.some((p) => p.name === "schema")) {
    emit(io, tool)
    return 0
  }
  if (flags.includes("--help") || flags.includes("-h")) {
    help(io, names[at]!, tool, params)
    return 0
  }
  const values = callArguments(params, flags, stdin)
  const result = await mcp.callTool(tool.name, values)
  const failed = result.isError === true
  if (options.json) {
    emit(io, envelope(result))
    return failed ? 1 : 0
  }
  const parts: string[] = []
  for (const block of Array.isArray(result.content) ? result.content : []) {
    if (!isObject(block)) continue
    if (typeof block.text === "string") parts.push(block.text)
    else if (typeof block.data === "string") parts.push(block.data)
    else if (typeof block.uri === "string") {
      parts.push(
        typeof block.name === "string" && block.name ? `${block.name}: ${block.uri}` : block.uri,
      )
    }
  }
  let text = parts.join("\n")
  if (text === "" && result.structuredContent != null) {
    if (!failed) {
      writeResult(io, result.structuredContent)
      return 0
    }
    text = JSON.stringify(result.structuredContent)
  }
  if (failed) {
    io.err(`throne mcp: ${text || "tool reported an error"}\n`)
    return 1
  }
  writeResult(io, text)
  return 0
}

/** `throne mcp …`: its exit status. */
export async function runMcpCli(
  args: ReadonlyArray<string>,
  env: Env = process.env,
): Promise<number> {
  let closing: (() => Promise<void>) | undefined
  const chunks: string[] = []
  const errors: string[] = []
  const io: Out = {
    out: (text) => chunks.push(text),
    err: (text) => errors.push(text),
    pretty: Boolean(process.stdout.isTTY),
  }
  let code: number
  try {
    const { options, rest } = parseOptions(args, env)
    io.pretty ||= options.pretty
    code = await mcpCommand(
      options,
      rest,
      async () => {
        const connected = await connect(options)
        closing = connected.close
        return connected.session
      },
      io,
    )
  } catch (error) {
    errors.push(`throne mcp: ${(error as Error).message}\n`)
    code = error instanceof McpCliError ? error.code : 1
  } finally {
    await closing?.().catch(() => {})
  }
  const write = (stream: NodeJS.WriteStream, text: string) =>
    new Promise<void>((done) => (text ? stream.write(text, () => done()) : done()))
  await write(process.stdout, chunks.join(""))
  await write(process.stderr, errors.join(""))
  return code
}
