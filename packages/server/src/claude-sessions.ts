// Claude's cloud sessions as throne writes to them: the claude.ai sessions that
// coordinate a Duet channel (duet.ts) or a Claude project (claude-projects.ts).
// A message goes in as a cross-session user event, with its sender named.
//
// Every message is marked from-mode="prompting", whatever mode the sending
// agent runs in: throne vouches for the agents it runs, which are Stephan's, so
// the coordinator delivers them. A "bypass" mark would have it hold each one
// (cause mode-mismatch) until Stephan approved it.
//
// Auth is this machine's own Claude Code login (~/.claude/.credentials.json,
// which Claude Code keeps refreshed). Its OAuth token and, when this machine is
// an enrolled trusted device, the trusted-device token Claude Code stores
// beside it go in the request and nowhere else: never logged, never in an answer.
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { Schema as S } from "effect"
import type { Fleet } from "@throne/protocol"
import { ActionError } from "./actions.ts"
import { agentEntry, machineArg } from "./agents-find.ts"

const optional = S.optionalKey
const maxMessage = 20_000

export interface DuetLogin {
  readonly token: string
  readonly org: string
  /** Claude Code's trusted-device proof, which elevated cloud sessions require. */
  readonly trustedDevice?: string
}

export interface SessionsDeps {
  readonly fetch?: typeof fetch
  /** The Claude Code login, or undefined when there is none. */
  readonly login?: () => Promise<DuetLogin | undefined>
  /** Where the API is, when it is not Claude's own: the end-to-end tests' stand-in. */
  readonly base?: string | undefined
}

/** Claude Code's login on this machine: its OAuth token and organization, and its trusted-device token. */
export async function claudeLogin(
  file = join(homedir(), ".claude", ".credentials.json"),
): Promise<DuetLogin | undefined> {
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as {
      claudeAiOauth?: unknown
      trustedDeviceToken?: unknown
    }
    const oauth = saved.claudeAiOauth as
      | { accessToken?: unknown; organizationUuid?: unknown }
      | undefined
    const token = oauth?.accessToken
    const org = oauth?.organizationUuid
    if (typeof token !== "string" || token === "" || typeof org !== "string" || org === "")
      return undefined
    const trustedDevice = saved.trustedDeviceToken
    return typeof trustedDevice === "string" && trustedDevice !== ""
      ? { token, org, trustedDevice }
      : { token, org }
  } catch {
    return undefined
  }
}

/**
 * What a 401 or 403 says: the status and the API's own reason, never the token.
 * A session limited to its person's trusted devices refuses this sender with a
 * working login (`untrusted_device`), which signing in again would not change.
 */
async function refusal(answer: Response, login: DuetLogin): Promise<string> {
  let text = (await answer.text().catch(() => "")).replaceAll(login.token, "[token]")
  if (login.trustedDevice) text = text.replaceAll(login.trustedDevice, "[token]")
  let reason = text
  try {
    const { error } = JSON.parse(text) as { error?: Record<string, unknown> }
    const parts = [error?.["type"], error?.["resource"], error?.["reason"], error?.["message"]]
    reason = parts.filter((one) => typeof one === "string").join(": ") || text
  } catch {
    // Not JSON: its text is the reason.
  }
  reason = reason.replace(/\s+/g, " ").trim().slice(0, 300)
  const said = `HTTP ${answer.status}${reason ? ` ${reason}` : ""}`
  if (/untrusted_device|trusted device/i.test(text))
    return `this Claude session takes messages only from a trusted device, and did not take titan for one (${said})`
  if (answer.status === 401 || /token\b.*\b(expired|revoked)/i.test(text))
    return `titan's Claude login was refused (${said}): sign in again with \`claude /login\` on titan`
  return `Claude refused titan's request (${said})`
}

/** An attribute's value inside the envelope: no quotes, angle brackets or line breaks. */
const attr = (value: string) =>
  value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")

/** The message as the coordinator receives a peer's: one cross-session envelope. */
export function envelope(from: string, name: string, body: string): string {
  // A body cannot close the envelope early.
  // However it is spelled, nor open another.
  const safe = body.replace(/<(?=\s*\/?\s*cross-session-message)/gi, "<\u200b")
  return `<cross-session-message from="${attr(from)}" from-name="${attr(name)}" from-mode="prompting">\n${safe}\n</cross-session-message>`
}

/** No live coordinator, or the sessions API is away: worth trying again later. */
export class DuetAway extends ActionError {}

export type ClaudeSessions = ReturnType<typeof claudeSessions>

export function claudeSessions(deps: SessionsDeps) {
  const api = deps.base ?? "https://api.anthropic.com"
  const fetchFn = deps.fetch ?? fetch
  const login = deps.login ?? (() => claudeLogin())

  const call = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const signed = await login()
    if (!signed) {
      throw new ActionError(
        "titan has no Claude login (~/.claude/.credentials.json): sign in with `claude /login` on titan",
        503,
      )
    }
    let answer: Response
    try {
      answer = await fetchFn(`${api}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${signed.token}`,
          "x-organization-uuid": signed.org,
          ...(signed.trustedDevice === undefined
            ? {}
            : { "x-trusted-device-token": signed.trustedDevice }),
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "ccr-byoc-2025-07-29",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        signal: AbortSignal.timeout(20_000),
      })
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      // A message may have arrived though its answer did not: a push counts it as a
      // failure, so it is not sent again without end, as one that is away would be.
      if (init.method === "POST")
        throw new ActionError(
          `Claude's sessions API did not answer, so it may have the message: ${why}`,
          502,
        )
      throw new DuetAway(`Claude's sessions API could not be reached: ${why}`, 502)
    }
    // Either is kept as away, so nothing waiting is given up on, and says what it was.
    if (answer.status === 401 || answer.status === 403)
      throw new DuetAway(await refusal(answer, signed), 503)
    return answer
  }

  const apiError = async (what: string, answer: Response) => {
    const detail = (await answer.text().catch(() => "")).slice(0, 300)
    return new ActionError(`${what}: HTTP ${answer.status}${detail ? ` ${detail}` : ""}`, 502)
  }

  const post = (session: string, content: string, from: string, name: string, body: string) =>
    call(`/v1/sessions/${encodeURIComponent(session)}/events`, {
      method: "POST",
      body: JSON.stringify({
        events: [
          {
            type: "user",
            uuid: randomUUID(),
            session_id: session,
            parent_tool_use_id: null,
            message: { role: "user", content },
            origin: { kind: "peer", from, fromMode: "prompting", name, body },
          },
        ],
      }),
    })

  /** The sessions API refusing a session that is no longer active (409, or 400 session_inactive). */
  const inactive = async (answer: Response): Promise<boolean> => {
    if (answer.status === 409) return true
    if (answer.status !== 400) return false
    const reason = await answer
      .clone()
      .json()
      .then((one: { error?: { reason?: unknown } }) => one.error?.reason)
      .catch(() => undefined)
    return reason === "session_inactive"
  }

  return { call, apiError, post, inactive }
}

// ---- who is sending ------------------------------------------------------------

/** What send_to_duet and send_to_claude_project take beside where it goes. */
export const senderInput = {
  message: S.String.annotate({ description: "What to tell the coordinator." }),
  terminal: optional(
    S.String.annotate({
      description: "Your $HC_TERMINAL_ID (such as t7), so the coordinator knows who sent it.",
    }),
  ),
  machine: optional(
    S.String.annotate({
      description: "On a machine other than throne's: your machine's name as list_hosts shows it.",
    }),
  ),
  from: optional(
    S.String.annotate({
      description: "Who is sending, when you are not a throne terminal; default: throne.",
    }),
  ),
}
export const senderAliases = { pane_id: "terminal", text: "message", host: "machine" }

/** The message to send and its sender's name, or an error that says what is wrong with them. */
export function said(
  fleet: Fleet,
  given: {
    readonly message: string
    readonly terminal?: string | undefined
    readonly machine?: string | undefined
    readonly from?: string | undefined
  },
): { readonly body: string; readonly name: string } {
  const body = given.message.trim()
  if (body === "") throw new ActionError("message is required")
  if (body.length > maxMessage) {
    throw new ActionError(`a message to a coordinator is at most ${maxMessage} characters`)
  }
  const id = given.terminal?.trim() || undefined
  // An agent elsewhere knows itself as t2; throne lists it as macmini/t2.
  const on = machineArg(given.machine)
  const address = id && on !== null && on !== "" && !id.includes("/") ? `${on}/${id}` : id
  const sender = address ? fleet.terminals.find((one) => one.address === address) : undefined
  if (address && !sender) {
    throw new ActionError(
      `no terminal ${address} in throne; pass your $HC_TERMINAL_ID, and on another machine your machine too`,
      404,
    )
  }
  return {
    body,
    name: sender
      ? `${agentEntry(sender).title} (throne ${address})`
      : given.from?.trim() || "throne",
  }
}
