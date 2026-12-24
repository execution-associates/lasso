// Stephan's Duet coordinator: a claude.ai cloud session whose id changes every
// few hours. get_duet_session finds the current one and send_to_duet writes to
// it, so an agent reaches it without knowing about the rotations. The lookup is
// among the sessions tagged hearth-overview: the newest live one titled
// `Project coordinator ("Claude")`. Each Duet channel (ticket-500,
// orange-county-ai) has a coordinator of its own, titled
// `Project coordinator ("<channel>")`; `channel` picks one, "Claude" by default.
//
// A Claude project's coordinator (claude-projects.ts) has the same tag and the
// same form of title, and its name can be a channel's but for its capitals. Only
// Duet's carry `config:aibo`, so only those are looked at: a message for a
// channel never reaches a project.
import { Schema } from "effect"
import type { Fleet } from "@throne/protocol"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import type { ClaudeProjects } from "./claude-projects.ts"
import {
  type ClaudeSessions,
  DuetAway,
  envelope,
  said,
  senderAliases,
  senderInput,
} from "./claude-sessions.ts"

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

export interface DuetSession {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly created_at: string
}

type Row = Readonly<Record<string, unknown>>
const duetTag = "config:aibo"
const live = (one: Row) =>
  (one.session_status === "running" || one.session_status === "idle") &&
  typeof one.id === "string" &&
  Array.isArray(one.tags) &&
  one.tags.includes(duetTag)

const sessionOf = (one: Row): DuetSession => ({
  id: String(one.id),
  title: String(one.title),
  status: String(one.session_status),
  created_at: String(one.created_at ?? ""),
})

/** A live Duet coordinator, newest first, skipping `exclude`; undefined when none is live. */
export function pickCoordinator(
  rows: ReadonlyArray<Row>,
  exclude?: string,
  title = duetTitle,
): DuetSession | undefined {
  return rows
    .filter((one) => one.title === title && live(one) && one.id !== exclude)
    .map(sessionOf)
    .toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0]
}

export interface Duet {
  readonly find: (channel: string, exclude?: string) => Promise<DuetSession>
  readonly send: (channel: string, body: string, name: string) => Promise<string>
  /** Every channel with a live coordinator. */
  readonly channels: () => Promise<ReadonlyArray<{ channel: string; session: DuetSession }>>
}

/** Pages of a hundred, newest first. Most are archived, and a quiet channel's may be months old. */
const pagesMost = 10

/** Duet's coordinators: finding a channel's, and writing to it past its rotations. */
export function duet({ call, apiError, post, inactive }: ClaudeSessions): Duet {
  async function* pages(): AsyncGenerator<ReadonlyArray<Row>> {
    let after = ""
    for (let page = 0; page < pagesMost; page++) {
      const answer = await call(`/v1/sessions?limit=100&tags=hearth-overview${after}`)
      if (!answer.ok) throw await apiError("the Duet coordinator lookup failed", answer)
      const got = (await answer.json()) as { data?: unknown; has_more?: unknown; last_id?: unknown }
      yield Array.isArray(got.data) ? got.data : []
      if (got.has_more !== true || typeof got.last_id !== "string") return
      after = `&after_id=${encodeURIComponent(got.last_id)}`
    }
  }

  const find = async (channel: string, exclude?: string): Promise<DuetSession> => {
    const title = coordinatorTitle(channel)
    // Newest first: the first page that has one has the newest.
    for await (const rows of pages()) {
      const found = pickCoordinator(rows, exclude, title)
      if (found) return found
    }
    throw new DuetAway(
      `no live Duet coordinator: no running or idle session titled ${title}${exclude ? ` other than ${exclude}` : ""}`,
      404,
    )
  }

  return {
    find,
    async channels() {
      const found = new Map<string, DuetSession>()
      for await (const rows of pages())
        for (const row of rows) {
          const channel = /^Project coordinator \("(.+)"\)$/.exec(String(row.title))?.[1]
          if (channel !== undefined && live(row) && !found.has(channel))
            found.set(channel, sessionOf(row))
        }
      return [...found]
        .map(([channel, session]) => ({ channel, session }))
        .toSorted(
          (a, b) =>
            Number(b.channel === duetChannel) - Number(a.channel === duetChannel) ||
            a.channel.localeCompare(b.channel),
        )
    },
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

export function duetActions(deps: {
  readonly fleet: () => Fleet
  readonly duet: Duet
  readonly projects: ClaudeProjects
}): ReadonlyArray<ThroneAction> {
  const { find, send, channels } = deps.duet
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
        "Send a message to Stephan's current Duet coordinator (his day-running claude.ai session), found fresh so its rotations do not matter; channel sends to a Duet channel's coordinator (such as ticket-500) instead. A Claude project's coordinator is send_to_claude_project's, never this one's, however alike the names. It arrives as a cross-session message naming you as the sender. Pass your $HC_TERMINAL_ID as terminal (and on another machine, machine) so it says who you are. Keep it short: what happened and where the details are.",
      method: "POST",
      path: "duet/send",
      input: S.Struct({ ...senderInput, channel: channelArg }),
      aliases: senderAliases,
      run: async ({ channel: given, ...rest }) => {
        const channel = channelName(given)
        const { body, name } = said(deps.fleet(), rest)
        const session = await send(channel, body, name)
        return { sent: true, session, channel, from: name }
      },
    }),
    action({
      name: "send_to_claude_project",
      description:
        "Send a message to the coordinator of one of Stephan's Claude projects (claude.ai/code/project/…), whichever session that is now. project is its id (chan_…) or its exact name, capitals included; list_coordinators has them. A Duet channel is send_to_duet's, never this one's: the project Ticket 500 is not the Duet channel ticket-500. It arrives as a cross-session message naming you as the sender. Pass your $HC_TERMINAL_ID as terminal (and on another machine, machine) so it says who you are. Keep it short: what happened and where the details are.",
      method: "POST",
      path: "claude-projects/send",
      input: S.Struct({
        ...senderInput,
        project: S.String.annotate({
          description: "The project's id (chan_…), or its exact name, capitals included.",
        }),
      }),
      aliases: senderAliases,
      run: async ({ project: given, ...rest }) => {
        const { body, name } = said(deps.fleet(), rest)
        const project = await deps.projects.resolve(given)
        const session = await deps.projects.send(project.id, body, name)
        return { sent: true, session, project: project.name, id: project.id, from: name }
      },
    }),
    action({
      name: "list_coordinators",
      description:
        "The claude.ai coordinators throne can write to: duet, Stephan's Duet channels (send_to_duet, or a push to {duet: channel}), and projects, his Claude projects (send_to_claude_project, or a push to {project: id}). Their names can be alike but for capitals; they are different sessions. When one of the two lists could not be read it is null, and problem says why.",
      method: "GET",
      path: "coordinators",
      input: S.Struct({}),
      run: async () => {
        const [duet, projects] = await Promise.allSettled([channels(), deps.projects.list()])
        const problems = [duet, projects].flatMap((one) =>
          one.status === "rejected"
            ? [one.reason instanceof Error ? one.reason.message : String(one.reason)]
            : [],
        )
        return {
          duet:
            duet.status === "rejected"
              ? null
              : duet.value.map(({ channel, session }) => ({
                  channel,
                  session: session.id,
                  status: session.status,
                })),
          projects:
            projects.status === "rejected"
              ? null
              : projects.value.map(({ id, name, session }) => ({
                  id,
                  name,
                  session,
                  url: `https://claude.ai/code/project/${id}`,
                })),
          ...(problems.length === 0 ? {} : { problem: [...new Set(problems)].join("; ") }),
        }
      },
    }),
  ]
}
