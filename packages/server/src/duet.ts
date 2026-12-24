// Stephan's Duet coordinator: a claude.ai cloud session whose id changes every
// few hours. get_duet_session finds the current one and send_to_duet writes to
// it, so an agent reaches it without knowing about the rotations. The lookup is
// the relay's (~/bots/relay/resolve-duet.py): the sessions tagged
// hearth-overview, the newest live one titled `Project coordinator ("Claude")`.
// Each Duet channel (ticket-500, orange-county-ai) has a coordinator of its own,
// titled `Project coordinator ("<channel>")`; `channel` picks one, "Claude" by
// default. Should a channel's coordinator not carry the tag, the untagged
// listing is searched for its title as well; the main one is found only among
// the tagged sessions, as the relay finds it.
// A message goes in as the same cross-session user event the coordinator
// already receives from the relay, with its sender named.
//
// Every message is marked from-mode="prompting", whatever mode the sending
// agent runs in: throne vouches for the agents it runs, which are Stephan's, so
// the coordinator delivers them. A "bypass" mark would have it hold each one
// (cause mode-mismatch) until Stephan approved it.
//
// Auth is this machine's own Claude Code login (~/.claude/.credentials.json,
// which Claude Code keeps refreshed). The token goes in the request and
// nowhere else: never logged, never in an answer.
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { Schema } from "effect"
import type { Fleet } from "@throne/protocol"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { agentEntry, machineArg } from "./agents-find.ts"

const S = Schema
const optional = Schema.optionalKey

export const duetChannel = "Claude"
/** The title of a channel's coordinator session. */
export const coordinatorTitle = (channel: string) => `Project coordinator ("${channel}")`
export const duetTitle = coordinatorTitle(duetChannel)

/** A channel name as Duet spells it (ticket-500, orange-county-ai); "Claude" when none is given. */
export function channelName(given: string | undefined): string {
  const channel = given?.trim() || duetChannel
  // It goes into an exact title match, so nothing that could not be a channel's name.
  if (channel.length > 80 || /["\r\n\t]/.test(channel)) {
    throw new ActionError(`not a Duet channel name: ${JSON.stringify(channel.slice(0, 80))}`)
  }
  return channel
}
const api = "https://api.anthropic.com"
const maxMessage = 20_000

export interface DuetLogin {
  readonly token: string
  readonly org: string
}

export interface DuetDeps {
  readonly fleet: () => Fleet
  readonly fetch?: typeof fetch
  /** The Claude Code login, or undefined when there is none. */
  readonly login?: () => Promise<DuetLogin | undefined>
}

export interface DuetSession {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly created_at: string
}

/** Claude Code's login on this machine: its OAuth token and organization. */
export async function claudeLogin(
  file = join(homedir(), ".claude", ".credentials.json"),
): Promise<DuetLogin | undefined> {
  try {
    const oauth = (JSON.parse(await readFile(file, "utf8")) as { claudeAiOauth?: unknown })
      .claudeAiOauth as { accessToken?: unknown; organizationUuid?: unknown } | undefined
    const token = oauth?.accessToken
    const org = oauth?.organizationUuid
    return typeof token === "string" && token !== "" && typeof org === "string" && org !== ""
      ? { token, org }
      : undefined
  } catch {
    return undefined
  }
}

const loginExpired =
  "titan's Claude login has expired or was refused: sign in again with `claude /login` on titan"

/** A live coordinator, newest first, skipping `exclude`; undefined when none is live. */
export function pickCoordinator(
  rows: ReadonlyArray<Record<string, unknown>>,
  exclude?: string,
  title = duetTitle,
): DuetSession | undefined {
  const live = rows
    .filter(
      (one) =>
        one.title === title &&
        (one.session_status === "running" || one.session_status === "idle") &&
        typeof one.id === "string" &&
        one.id !== exclude,
    )
    .map((one) => ({
      id: String(one.id),
      title: String(one.title),
      status: String(one.session_status),
      created_at: String(one.created_at ?? ""),
    }))
  live.sort((a, b) => b.created_at.localeCompare(a.created_at))
  return live[0]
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

export interface Duet {
  readonly find: (channel: string, exclude?: string) => Promise<DuetSession>
  readonly send: (channel: string, body: string, name: string) => Promise<string>
}

/** Duet's coordinators: finding a channel's, and writing to it past its rotations. */
export function duet(deps: Omit<DuetDeps, "fleet">): Duet {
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
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "ccr-byoc-2025-07-29",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        signal: AbortSignal.timeout(20_000),
      })
    } catch (err) {
      throw new DuetAway(
        `Claude's sessions API could not be reached: ${err instanceof Error ? err.message : String(err)}`,
        502,
      )
    }
    if (answer.status === 401 || answer.status === 403) throw new DuetAway(loginExpired, 503)
    return answer
  }

  const apiError = async (what: string, answer: Response) => {
    const detail = (await answer.text().catch(() => "")).slice(0, 300)
    return new ActionError(`${what}: HTTP ${answer.status}${detail ? ` ${detail}` : ""}`, 502)
  }

  const listed = async (path: string, title: string, exclude?: string) => {
    const answer = await call(path)
    if (!answer.ok) throw await apiError("the Duet coordinator lookup failed", answer)
    const rows = ((await answer.json()) as { data?: unknown }).data
    return pickCoordinator(Array.isArray(rows) ? rows : [], exclude, title)
  }

  const find = async (channel: string, exclude?: string): Promise<DuetSession> => {
    const title = coordinatorTitle(channel)
    const tagged = await listed("/v1/sessions?limit=50&tags=hearth-overview", title, exclude)
    const found =
      tagged ??
      (channel === duetChannel ? undefined : await listed("/v1/sessions?limit=50", title, exclude))
    if (!found) {
      throw new DuetAway(
        `no live Duet coordinator: no running or idle session titled ${title}${exclude ? ` other than ${exclude}` : ""}`,
        404,
      )
    }
    return found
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

  return {
    find,
    async send(channel, body, name) {
      // One sender for every agent, so the coordinator can let throne through once.
      const from = "throne"
      const content = envelope(from, name, body)
      let target = await find(channel)
      let answer = await post(target.id, content, from, name, body)
      // A coordinator that just rotated out can still be listed as live for a
      // few minutes and refuses the send: send to the next one, once.
      if (await inactive(answer)) {
        target = await find(channel, target.id)
        answer = await post(target.id, content, from, name, body)
      }
      if (!answer.ok) throw await apiError(`sending to Duet (${target.id}) failed`, answer)
      return target.id
    },
  }
}

export function duetActions(deps: DuetDeps): ReadonlyArray<ThroneAction> {
  const { find, send } = duet(deps)
  const channelArg = optional(
    S.String.annotate({
      description:
        "Which Duet channel's coordinator, as Duet names the channel (such as ticket-500 or orange-county-ai); default: Claude, Stephan's main one.",
    }),
  )

  return [
    action({
      name: "get_duet_session",
      description:
        "Stephan's current Duet coordinator: the claude.ai session that runs his day, found fresh on each call since its id rotates every few hours. Answers its session id, title, status and when it started. Pass channel for a Duet channel's own coordinator (such as ticket-500). To message it, use send_to_duet.",
      method: "GET",
      path: "duet/session",
      input: S.Struct({ channel: channelArg }),
      run: async ({ channel }) => ({ session: await find(channelName(channel)) }),
    }),
    action({
      name: "send_to_duet",
      description:
        "Send a message to Stephan's current Duet coordinator (his day-running claude.ai session), found fresh so its rotations do not matter; channel sends to a Duet channel's coordinator (such as ticket-500) instead. It arrives as a cross-session message naming you as the sender. Pass your $HC_TERMINAL_ID as terminal (and on another machine, machine) so it says who you are. Keep it short: what happened and where the details are.",
      method: "POST",
      path: "duet/send",
      input: S.Struct({
        message: S.String.annotate({ description: "What to tell the coordinator." }),
        terminal: optional(
          S.String.annotate({
            description: "Your $HC_TERMINAL_ID (such as t7), so the coordinator knows who sent it.",
          }),
        ),
        machine: optional(
          S.String.annotate({
            description:
              "On a machine other than throne's: your machine's name as list_hosts shows it.",
          }),
        ),
        from: optional(
          S.String.annotate({
            description: "Who is sending, when you are not a throne terminal; default: throne.",
          }),
        ),
        channel: channelArg,
      }),
      aliases: { pane_id: "terminal", text: "message", host: "machine" },
      run: async ({ message, terminal, machine, from: named, channel: given }) => {
        const channel = channelName(given)
        const body = message.trim()
        if (body === "") throw new ActionError("message is required")
        if (body.length > maxMessage) {
          throw new ActionError(`a message to Duet is at most ${maxMessage} characters`)
        }
        const id = terminal?.trim() || undefined
        // An agent elsewhere knows itself as t2; throne lists it as macmini/t2.
        const on = machineArg(machine)
        const address = id && on !== null && on !== "" && !id.includes("/") ? `${on}/${id}` : id
        const sender = address
          ? deps.fleet().terminals.find((one) => one.address === address)
          : undefined
        if (address && !sender) {
          throw new ActionError(
            `no terminal ${address} in throne; pass your $HC_TERMINAL_ID, and on another machine your machine too`,
            404,
          )
        }
        const name = sender
          ? `${agentEntry(sender).title} (throne ${address})`
          : named?.trim() || "throne"
        const session = await send(channel, body, name)
        return { sent: true, session, channel, from: name }
      },
    }),
  ]
}
