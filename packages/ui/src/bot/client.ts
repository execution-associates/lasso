// The bot page's requests that the shared client does not make: saving a
// bot's settings, connecting it to chat, restarting it, and the Setup
// sections the server does not serve yet. Functions marked OWED call an
// endpoint the server will have; until it does they answer `absent` (a 404)
// and the section says "not available yet".
import { BotConnection, BotEnvEntry, BotMcpServer, BotSpec } from "@lasso/protocol"

export { BotConnection, BotEnvEntry, BotMcpServer }
import { Schema } from "effect"
import { type Answer, request } from "../api.ts"
import { BotsAnswer } from "../domain/chat.ts"

/** What a request came back as: its value, nothing because the endpoint is not there, or why not. */
export type Reply<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly absent: boolean; readonly reason: string }

const nonsense = "lasso's answer made no sense"

const refused = (answer: Answer & { readonly ok: false }) => ({
  ok: false as const,
  absent: answer.status === 404,
  reason: answer.status === 404 ? "not available yet" : answer.reason,
})

const call =
  <A>(decode: (body: unknown) => A) =>
  async (method: string, path: string, body?: unknown): Promise<Reply<A>> => {
    const answer = await request(method, path, body)
    if (!answer.ok) return refused(answer)
    try {
      return { ok: true, value: decode(answer.body) }
    } catch {
      return { ok: false, absent: false, reason: nonsense }
    }
  }

const ignore = () => undefined

const bot = (name: string) => `/api/bots/${encodeURIComponent(name)}`

// ------------------------------------------------------------- the bot itself

/** POST /api/bots with a whole BotSpec: saves a bot's settings. Answers nothing worth reading. */
export const saveBot = (spec: BotSpec) => call(ignore)("POST", "/api/bots", spec)

/** The spec of a listed bot: what `POST /api/bots` takes, without what the list adds. */
export const specOf = (listed: BotSpec): BotSpec => {
  const fields = BotSpec.fields
  return Object.fromEntries(
    Object.keys(fields)
      .filter((key) => key in listed)
      .map((key) => [key, (listed as Record<string, unknown>)[key]]),
  ) as BotSpec
}

/** POST /api/bots/:name/start. */
export const startBot = (name: string) => call(ignore)("POST", `${bot(name)}/start`)

/** POST /api/bots/:name/restart (restart_bot); a lasso without it stops and starts the bot instead. */
export const restartBot = async (name: string): Promise<Reply<undefined>> => {
  const restarted = await call(ignore)("POST", `${bot(name)}/restart`)
  if (restarted.ok || !restarted.absent) return restarted
  const stopped = await call(ignore)("POST", `${bot(name)}/stop`)
  return stopped.ok ? startBot(name) : stopped
}

/** POST /api/bots/:name/stop: stops it, and lasso leaves it stopped until it is started. */
export const stopBot = (name: string) => call(ignore)("POST", `${bot(name)}/stop`)

const Connected = Schema.Struct({
  connected: Schema.Struct({ chat: Schema.Boolean, gate: Schema.Boolean }),
})

/**
 * POST /api/bots/:name/connect -> {connected: {chat, gate}}: lasso makes
 * the bot's chat inbox and writes it into the folder's `.mcp.json`.
 */
export const connectBot = (name: string) =>
  call((body) => Schema.decodeUnknownSync(Connected)(body).connected)(
    "POST",
    `${bot(name)}/connect`,
  )

/** GET /api/chat/bots -> {bots: [{name, connected, last_seen_at?}]}: the bots with an inbox. 404 when lasso has no chat. */
export const loadChatBots = () =>
  call((body) => Schema.decodeUnknownSync(BotsAnswer)(body).bots)("GET", "/api/chat/bots")

// ------------------------------------------------------------ environment

const envPath = (name: string, key: string) => `${bot(name)}/env/${encodeURIComponent(key)}`

/** GET /api/bots/:name/env (list_bot_env) -> {env: BotEnvEntry[]}: the bot's fnox store, names only. */
export const loadEnv = (name: string) =>
  call(
    (body) => Schema.decodeUnknownSync(Schema.Struct({ env: Schema.Array(BotEnvEntry) }))(body).env,
  )("GET", `${bot(name)}/env`)

/** GET /api/bots/:name/env/:key (reveal_bot_env) -> {name, value}: one value, shown to the admin for a moment. */
export const revealEnv = (name: string, key: string) =>
  call((body) => Schema.decodeUnknownSync(Schema.Struct({ value: Schema.String }))(body).value)(
    "GET",
    envPath(name, key),
  )

/** PUT /api/bots/:name/env/:key {value, secret} (set_bot_env): the value in the body, never the URL. */
export const putEnv = (name: string, key: string, value: string, secret: boolean) =>
  call(ignore)("PUT", envPath(name, key), { value, secret })

/** DELETE /api/bots/:name/env/:key (remove_bot_env). */
export const removeEnv = (name: string, key: string) => call(ignore)("DELETE", envPath(name, key))

// ----------------------------------------------------------------- people

export const Person = Schema.Struct({ email: Schema.String, invited_at: Schema.String })
export type Person = typeof Person.Type

export const People = Schema.Struct({
  people: Schema.Array(Person),
  /** Where an invited person opens the bot: its own page behind its Access app. */
  url: Schema.String,
  access: Schema.Struct({ app: Schema.String, drifted: Schema.Boolean }),
})
export type People = typeof People.Type

/**
 * OWED. GET /api/bots/:name/people -> {people: [{email, invited_at}], url,
 * access: {app, drifted}}: who may use the bot besides its admin.
 */
export const loadPeople = (name: string) =>
  call(Schema.decodeUnknownSync(People))("GET", `${bot(name)}/people`)

/** OWED. POST /api/bots/:name/people {email}: invites someone; lasso adds them to the bot's Access app. */
export const invitePerson = (name: string, email: string) =>
  call(ignore)("POST", `${bot(name)}/people`, { email })

/** OWED. DELETE /api/bots/:name/people/:email: they lose the bot at once. */
export const removePerson = (name: string, email: string) =>
  call(ignore)("DELETE", `${bot(name)}/people/${encodeURIComponent(email)}`)

/** OWED. POST /api/bots/:name/people/fix: puts the bot's Access app back in step with the list. */
export const fixAccess = (name: string) => call(ignore)("POST", `${bot(name)}/people/fix`)

// ------------------------------------------------------------ MCP servers

/** GET /api/bots/:name/mcp (list_bot_mcp_servers) -> {servers: BotMcpServer[]}: its folder's `.mcp.json`. */
/**
 * GET /api/bots/:name/connections -> {connections}: its servers sorted into
 * channels (launched as one, or able to be) and tool servers, each with
 * whether it runs now.
 */
export const loadConnections = (name: string) =>
  call(
    (body) =>
      Schema.decodeUnknownSync(Schema.Struct({ connections: Schema.Array(BotConnection) }))(body)
        .connections,
  )("GET", `${bot(name)}/connections`)

export const loadMcp = (name: string) =>
  call(
    (body) =>
      Schema.decodeUnknownSync(Schema.Struct({ servers: Schema.Array(BotMcpServer) }))(body)
        .servers,
  )("GET", `${bot(name)}/mcp`)

// ----------------------------------------------------------------- skills

export const Skill = Schema.Struct({ name: Schema.String, description: Schema.String })
export type Skill = typeof Skill.Type

/** OWED. GET /api/bots/:name/skills -> {skills: [{name, description}]}: the skill folders in the bot. */
export const loadSkills = (name: string) =>
  call(
    (body) => Schema.decodeUnknownSync(Schema.Struct({ skills: Schema.Array(Skill) }))(body).skills,
  )("GET", `${bot(name)}/skills`)

export const changeGatewayServer = (
  name: string,
  server: string,
  tools: readonly string[] | null | undefined,
) =>
  call(ignore)(
    tools === undefined ? "DELETE" : "PUT",
    `${bot(name)}/mcp/${encodeURIComponent(server)}`,
    { gateway: true, tools },
  )
