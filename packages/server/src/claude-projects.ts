// Stephan's Claude projects (claude.ai/code/project/chan_…), and writing to the
// session that coordinates one. A project says itself which session that is now
// (`overview_session_id`), so it is found by the project's id, never by a title:
// a Duet channel can have the same name but for its capitals, and has the same
// form of id. `caller_own_project` tells the two apart.
import { ActionError } from "./actions.ts"
import { type ClaudeSessions, DuetAway, envelope } from "./claude-sessions.ts"

export interface ClaudeProject {
  readonly id: string
  readonly name: string
  /** Its coordinator now; null while it has none. */
  readonly session: string | null
}

export interface ClaudeProjects {
  /** Those that are not archived. */
  readonly list: () => Promise<ReadonlyArray<ClaudeProject>>
  /** The one with that id or exactly that name. */
  readonly resolve: (given: string) => Promise<ClaudeProject>
  /** Writes to the project's coordinator, and answers its session. */
  readonly send: (id: string, body: string, name: string) => Promise<string>
}

type Row = Readonly<Record<string, unknown>>
const isId = (text: string) => /^chan_[A-Za-z0-9]+$/.test(text)
const closed = (row: Row) => row.archived_at != null || row.disabled_at != null

/** The API names a session `cse_…` here and `session_…` where it is written to. */
const projectOf = (row: Row): ClaudeProject => ({
  id: String(row.id),
  name: String(row.name),
  session:
    typeof row.overview_session_id === "string" && row.overview_session_id !== ""
      ? row.overview_session_id.replace(/^cse_/, "session_")
      : null,
})

export function claudeProjects({ call, apiError, post, inactive }: ClaudeSessions): ClaudeProjects {
  const list = async () => {
    const answer = await call("/v1/code/channels?scope=all")
    if (!answer.ok) throw await apiError("Claude's projects could not be listed", answer)
    const { data } = (await answer.json()) as { data?: unknown }
    return (Array.isArray(data) ? (data as ReadonlyArray<Row>) : [])
      .filter((row) => row.caller_own_project === true && !closed(row))
      .map(projectOf)
  }

  const read = async (id: string): Promise<ClaudeProject> => {
    const answer = await call(`/v1/code/channels/${encodeURIComponent(id)}`)
    if (answer.status === 404) throw new ActionError(`the Claude project ${id} is gone`, 404)
    if (!answer.ok) throw await apiError(`the Claude project ${id} could not be read`, answer)
    const row = ((await answer.json()) as { channel?: Row }).channel ?? {}
    if (row.id !== id || row.caller_own_project !== true)
      throw new ActionError(`${id} is not one of your Claude projects`, 404)
    if (closed(row))
      throw new ActionError(`the Claude project ${String(row.name)} is archived or turned off`, 409)
    return projectOf(row)
  }

  /** Its coordinator now, other than one that has just refused. */
  const coordinator = async (id: string, not?: string): Promise<string> => {
    const { name, session } = await read(id)
    if (session === null || session === not)
      throw new DuetAway(`the Claude project ${name} has no live coordinator now`, 404)
    return session
  }

  return {
    list,
    async resolve(given) {
      const wanted = given.trim()
      if (wanted === "") throw new ActionError("project is required: its id or its exact name")
      const all = await list()
      const named = (some: ReadonlyArray<ClaudeProject>) =>
        some.map((one) => `${one.name} (${one.id})`).join(", ") || "none"
      const found = all.filter((one) => (isId(wanted) ? one.id : one.name) === wanted)
      if (found.length > 1)
        throw new ActionError(`several Claude projects have that name, pass an id: ${named(found)}`)
      if (found.length === 0)
        throw new ActionError(
          `no Claude project ${isId(wanted) ? "has the id" : "is named exactly"} ${JSON.stringify(wanted.slice(0, 80))}. There are: ${named(all)}. A Duet channel is not a project: send_to_duet, or {"duet": "<channel>"}.`,
          404,
        )
      return found[0]!
    },
    async send(id, body, name) {
      const from = "throne"
      const content = envelope(from, name, body)
      let target = await coordinator(id)
      let answer = await post(target, content, from, name, body)
      // It has just rotated out: the project names its next one, or will in a while.
      if (await inactive(answer)) {
        target = await coordinator(id, target)
        answer = await post(target, content, from, name, body)
      }
      if (!answer.ok)
        throw await apiError(`sending to the Claude project ${id} (${target}) failed`, answer)
      return target
    },
  }
}
