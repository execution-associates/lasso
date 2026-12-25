// Everything throne's UI can do is an action: a name, what it does in a
// sentence, the `/api` route it is served at, the schema of its arguments,
// and a plain function. The same table is served as `/api` routes and as
// throne's MCP tools, so a tool does exactly what the route does: the same
// checks, the same refusals. Chat's actions are its own table
// (`@throne/chat-server`'s `personActions`), served the same two ways.
//
// A route's arguments are its path parameters, its query and its JSON body,
// as one object; a tool's are that object. Streams and file bytes are not
// actions (they are not one answer to one call) and stay routes of their own,
// each named in `notActions` with the reason.
import { personActions } from "@throne/chat-server"
import { Schema } from "effect"
import type { Tool, ToolAnswer } from "./mcp.ts"

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

/** A refusal with the HTTP status it is served with. */
export class ActionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly reason?: string,
    /** Current state supplied by a failed optimistic write, safe to return to the caller. */
    readonly current?: unknown,
  ) {
    super(message)
  }
}

export interface ThroneAction {
  /** The tool's name. */
  readonly name: string
  readonly description: string
  readonly method: Method
  /** Below `/api/`; `:name` is a parameter. */
  readonly path: string
  /** Every argument, path parameters included. None means it takes none. */
  readonly input?: Schema.Top
  /** Reject unknown fields instead of silently discarding them. */
  readonly strict?: boolean
  /** Names the UI sends for an argument over HTTP, mapped to the input's own. */
  readonly aliases?: Readonly<Record<string, string>>
  readonly status?: number
  /** Its result is already an MCP tool answer (an upstream's), passed on whole over MCP. */
  readonly answer?: boolean
  readonly run: (args: never) => unknown
}

/** One action, with its arguments typed by its schema. */
export function action<S extends Schema.Top>(spec: {
  name: string
  description: string
  method: Method
  path: string
  input: S
  strict?: boolean
  aliases?: Record<string, string>
  status?: number
  answer?: boolean
  run: (args: S["Type"]) => unknown
}): ThroneAction
export function action(spec: {
  name: string
  description: string
  method: Method
  path: string
  status?: number
  run: () => unknown
}): ThroneAction
export function action(spec: ThroneAction): ThroneAction {
  return spec
}

/**
 * Routes under `/api` that are not actions, each with why. The parity test
 * fails on any other route that no action serves.
 */
export const notActions: ReadonlyArray<{ readonly path: string; readonly why: string }> = [
  {
    path: "shares",
    why: "direct changes by the person in the Share dialog bypass the agent approval flow",
  },
  { path: "cloudflare", why: "only local Settings may discover accounts or change their tokens" },
  {
    path: "job-sdk",
    why: "a job's script asking throne for its steps (jobs/runner.ts): local only, with its run's own token, never a tool",
  },
  { path: "fleet", why: "with Accept: text/event-stream it is the fleet's live stream" },
  {
    path: "files/opened",
    why: "open_file's and open_page's requests, live, for the pages that show them",
  },
  { path: "themes/stream", why: "the themes folder, live, for the theme editor" },
  { path: "file/raw", why: "a file's bytes for the viewer, with Range" },
  {
    path: "jobs/:name/ui",
    why: "a job's HTML UI as a document for its UI tab's sandboxed frame (jobs/ui.ts), not JSON",
  },
  { path: "chat/stream", why: "chat's live stream of events" },
  {
    path: "agent-asks",
    why: "agents' asks: the asker is the calling session (the mod's headers), and the waits hold a request open (agent-asks-http.ts)",
  },
  {
    path: "draft",
    why: "unsent editor text stays between the person's view and the local session's long poll (x-throne-terminal), never an MCP tool (drafts.ts)",
  },
  {
    path: "chat-queue/mine/take",
    why: "the agent's side of its chat's queue: the taker is the calling session (the mod's x-throne-terminal header), never an argument (chat-queue.ts)",
  },
  {
    path: "chat-queue/mine/turn",
    why: "the mod's word that its own turn ended or began, for the queue's delivery: the caller is the calling session (the mod's x-throne-terminal header), never an argument (chat-queue.ts)",
  },
  { path: "chat/attachments", why: "a file's bytes, up or down" },
  {
    path: "secrets/values",
    why: "secrets' values, for agents and scripts on this machine through `throne secret`: the local listener only, never a tool, whose answer a transcript keeps (agent-secrets.ts)",
  },
  { path: "paste-file", why: "a pasted or dropped file's bytes in, its path out" },
  {
    path: "pages",
    why: "sandboxed pages, assets and the bridge between a frame and its viewer (pages.ts)",
  },
  {
    path: "terminals/:address/transcript/image",
    why: "one image of a chat, as bytes",
  },
  { path: "parked/:id/transcript/image", why: "one image of an archived chat, as bytes" },
  { path: "bots/:name/avatar", why: "a bot's picture, as bytes in and out" },
]

export const fields = <F extends Schema.Struct.Fields>(f: F) => Schema.Struct(f)

/** An argument's text, required. */
export const text = Schema.String

/**
 * An `/api/…` path as the router reads it: its segments, empty ones dropped
 * and each percent-decoded; undefined for one that is not under /api/ or
 * does not decode. Whatever decides by action (refusals) reads it the same way.
 */
export function apiSegments(pathname: string): Array<string> | undefined {
  if (!pathname.startsWith("/api/")) return undefined
  try {
    return pathname
      .slice("/api/".length)
      .split("/")
      .filter((part) => part !== "")
      .map(decodeURIComponent)
  } catch {
    return undefined
  }
}

/** The action a request names, and its path parameters. */
export function matchAction(
  actions: ReadonlyArray<ThroneAction>,
  method: string,
  segments: ReadonlyArray<string>,
): { action: ThroneAction; params: Record<string, string> } | undefined {
  for (const one of actions) {
    if (one.method !== method) continue
    const want = one.path.split("/")
    if (want.length !== segments.length) continue
    const params: Record<string, string> = {}
    let ok = true
    for (let i = 0; i < want.length; i++) {
      const w = want[i] as string
      const got = segments[i] as string
      if (w.startsWith(":")) params[w.slice(1)] = got
      else if (w !== got) ok = false
    }
    if (ok) return { action: one, params }
  }
  return undefined
}

/** Decodes an action's arguments, refusing what does not fit its schema. */
export function decodeArgs(one: ThroneAction, raw: Record<string, unknown>): unknown {
  if (!one.input) return {}
  try {
    // oxlint-disable-next-line typescript/no-explicit-any -- every action schema is context-free
    return Schema.decodeUnknownSync(
      one.input as any,
      one.strict ? { onExcessProperty: "error" } : undefined,
    )(raw)
  } catch (error) {
    // A schema failure quotes what was given, which here can be a credential or a sign-in code.
    if (one.name === "set_gateway_server")
      throw new ActionError("invalid gateway server arguments", 400)
    if (one.name === "complete_gateway_server")
      throw new ActionError("invalid sign-in callback arguments", 400)
    const why = error instanceof Error ? error.message.split("\n").slice(0, 4).join(" ") : ""
    throw new ActionError(`invalid arguments for ${one.name}: ${why}`, 400)
  }
}

export async function runAction(one: ThroneAction, raw: Record<string, unknown>): Promise<unknown> {
  return (one.run as (args: unknown) => unknown)(decodeArgs(one, raw))
}

const statusOf = (error: unknown): number => {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === "number" && status >= 400 && status < 600 ? status : 502
}

/**
 * `/api/<segments>` through the table: undefined when no action is there.
 * The arguments are the query, then the body, then the path's parameters,
 * which nothing else can override.
 */
export async function serveAction(
  request: Request,
  url: URL,
  segments: ReadonlyArray<string>,
  actions: ReadonlyArray<ThroneAction>,
): Promise<Response | undefined> {
  const found = matchAction(actions, request.method, segments)
  if (!found) return undefined
  return serveMatchedAction(request, url, found.action, found.params)
}

/** The same argument precedence and error envelope for both path spellings. */
export async function serveMatchedAction(
  request: Request,
  url: URL,
  one: ThroneAction,
  params: Readonly<Record<string, string | undefined>>,
): Promise<Response> {
  const raw: Record<string, unknown> = {}
  for (const [key, value] of url.searchParams) raw[key] = value
  if (request.method !== "GET") {
    const body = await request.text()
    if (body.trim() !== "") {
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch {
        return Response.json({ error: "expected JSON" }, { status: 400 })
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return Response.json({ error: "expected a JSON object" }, { status: 400 })
      }
      Object.assign(raw, parsed)
    }
  }
  applyAliases(one, raw)
  Object.assign(raw, params)
  try {
    const out = await runAction(one, raw)
    return Response.json(out ?? { ok: true }, { status: one.status ?? 200 })
  } catch (error) {
    return Response.json(
      {
        error: error instanceof Error ? error.message : "failed",
        reason: error instanceof ActionError ? error.reason : undefined,
        current: error instanceof ActionError ? error.current : undefined,
      },
      { status: statusOf(error) },
    )
  }
}

/**
 * An action's other names for its arguments (`host` for `machine`, `to` for
 * `agent`), moved onto the names its schema takes; the schema's own name wins.
 */
export function applyAliases(one: ThroneAction, raw: Record<string, unknown>): void {
  for (const [from, to] of Object.entries(one.aliases ?? {})) {
    if (raw[from] !== undefined && raw[to] === undefined) raw[to] = raw[from]
    delete raw[from]
  }
}

/** A tool input's JSON Schema, closed to unknown properties. */
export function inputSchema(
  schema: Schema.Top | undefined,
  aliases?: Readonly<Record<string, string>>,
): Record<string, unknown> {
  if (!schema) return { type: "object", properties: {}, additionalProperties: false }
  const doc = Schema.toJsonSchemaDocument(schema).schema as Record<string, unknown>
  if (doc.type !== "object") return { type: "object", properties: {}, additionalProperties: false }
  const properties = { ...(doc.properties as Record<string, Record<string, unknown>> | undefined) }
  // Each other name is offered as a property of its own, typed as the one it stands for.
  for (const [from, to] of Object.entries(aliases ?? {})) {
    const target = properties[to]
    if (!target || properties[from]) continue
    const { description: _d, ...shape } = target
    properties[from] = { ...shape, description: `The same as ${to}.` }
  }
  return { ...doc, properties, additionalProperties: false }
}

const textOf = (out: unknown): string =>
  typeof out === "string" ? out : JSON.stringify(out ?? { ok: true }, null, 2)

/** The table as MCP tools: one per action, its schema its input. */
export function actionTools(actions: ReadonlyArray<ThroneAction>): ReadonlyArray<Tool> {
  return actions.map((one) => ({
    name: one.name,
    description: one.description,
    inputSchema: inputSchema(one.input, one.aliases),
    run: async (args) => {
      const raw = { ...args }
      applyAliases(one, raw)
      try {
        return textOf(await runAction(one, raw))
      } catch (error) {
        if (error instanceof ActionError && error.current !== undefined) {
          throw new Error(
            textOf({ error: error.message, status: error.status, current: error.current }),
            { cause: error },
          )
        }
        throw error
      }
    },
    ...(one.answer
      ? {
          answer: async (args: Record<string, unknown>) => {
            const raw = { ...args }
            applyAliases(one, raw)
            return (await runAction(one, raw)) as ToolAnswer
          },
        }
      : {}),
  }))
}

/** Chat's People API, below `/api/chat/`, as throne's administrator. */
export type ChatDoor = (request: Request, rest: string) => Promise<Response>

/** The tool name of one of chat's actions. */
export const chatToolName = (name: string): string => `chat_${name}`

/**
 * Chat's person actions as tools, each served through `/api/chat` itself,
 * so a tool and the route are one code path. A tool's arguments are the
 * route's path parameters, its query and its body's fields.
 */
export function chatTools(door: ChatDoor): ReadonlyArray<Tool> {
  return personActions.map((one) => {
    const params = one.path
      .split("/")
      .filter((part) => part.startsWith(":"))
      .map((part) => part.slice(1))
    const query = one.query ?? []
    const body = one.input as (Schema.Top & { fields?: Schema.Struct.Fields }) | undefined
    const bodyFields: Schema.Struct.Fields = body?.fields ?? (body ? { body } : {})
    const input = Schema.Struct({
      ...Object.fromEntries(params.map((name) => [name, Schema.String])),
      ...Object.fromEntries(query.map((name) => [name, Schema.optionalKey(Schema.String)])),
      ...bodyFields,
    })
    return {
      name: chatToolName(one.name),
      description: `Chat, as throne's administrator: ${one.description}`,
      inputSchema: inputSchema(input),
      run: async (args) => {
        const path = one.path
          .split("/")
          .map((part) =>
            part.startsWith(":") ? encodeURIComponent(String(args[part.slice(1)] ?? "")) : part,
          )
          .join("/")
        const search = new URLSearchParams()
        for (const name of query) {
          if (args[name] !== undefined) search.set(name, String(args[name]))
        }
        const sent: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(args)) {
          if (!params.includes(key) && !query.includes(key)) sent[key] = value
        }
        const payload = body && !body.fields ? sent.body : sent
        const url = `http://throne.internal/api/chat/${path}${search.size > 0 ? `?${search}` : ""}`
        const answer = await door(
          new Request(url, {
            method: one.method,
            ...(one.input
              ? {
                  body: JSON.stringify(payload ?? {}),
                  headers: { "content-type": "application/json" },
                }
              : {}),
          }),
          `/${path}`,
        )
        const parsed = (await answer.json().catch(() => ({}))) as {
          error?: { message?: string } | string
        }
        if (!answer.ok) {
          const error = parsed.error
          throw new Error(
            typeof error === "string" ? error : (error?.message ?? `failed (${answer.status})`),
          )
        }
        return JSON.stringify(parsed, null, 2)
      },
    }
  })
}
