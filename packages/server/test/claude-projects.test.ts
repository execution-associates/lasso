import { expect, test } from "bun:test"
import type { Fleet } from "@throne/protocol"
import { runAction, type ThroneAction } from "../src/actions.ts"
import { claudeProjects } from "../src/claude-projects.ts"
import { claudeSessions, DuetAway } from "../src/claude-sessions.ts"
import { duet, duetActions } from "../src/duet.ts"

const ticket = "chan_018Ticket"
const channel = "chan_017ticket"
const project = (id: string, name: string, more: object = {}) => ({
  id,
  name,
  caller_own_project: true,
  archived_at: null,
  disabled_at: null,
  overview_session_id: `cse_${name.replaceAll(" ", "")}`,
  ...more,
})

/** Claude's API over these projects; a send to a session in `refuses` is refused as inactive. */
const world = (rows: Array<ReturnType<typeof project>>, refuses: ReadonlyArray<string> = []) => {
  const posts: Array<{ session: string; content: string }> = []
  const refused = (session: string) => refuses.includes(session)
  let onRefused = () => {}
  const fetchFn = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    if (init.method === "POST") {
      const session = url.pathname.split("/")[3]!
      if (refused(session)) {
        onRefused()
        return Response.json({ error: { reason: "session_inactive" } }, { status: 400 })
      }
      const { events } = JSON.parse(String(init.body))
      posts.push({ session, content: events[0].message.content })
      return Response.json({})
    }
    if (url.pathname === "/v1/sessions")
      return Response.json({
        data: [
          {
            id: "session_duet",
            title: 'Project coordinator ("ticket-500")',
            session_status: "idle",
            created_at: "2026-12-24T01:00:00Z",
            tags: ["config:aibo", "hearth-overview"],
          },
        ],
      })
    if (url.pathname === "/v1/code/channels") return Response.json({ data: rows })
    const one = rows.find((row) => row.id === url.pathname.split("/")[4])
    return one ? Response.json({ channel: one }) : Response.json({}, { status: 404 })
  }) as unknown as typeof fetch
  const sessions = claudeSessions({
    fetch: fetchFn,
    login: async () => ({ token: "t", org: "o" }),
  })
  const projects = claudeProjects(sessions)
  const all = duetActions({
    fleet: () => ({ terminals: [] }) as unknown as Fleet,
    duet: duet(sessions),
    projects,
  })
  return {
    posts,
    projects,
    whenRefused: (then: () => void) => (onRefused = then),
    call: (name: string, args: object) =>
      runAction(all.find((one) => one.name === name) as ThroneAction, args),
  }
}

test("a project is reached by its id or its exact name, never by a Duet channel's", async () => {
  const w = world([
    project(ticket, "Ticket 500"),
    project(channel, "ticket-500", { caller_own_project: false }),
  ])
  for (const given of ["Ticket 500", ticket])
    expect(await w.call("send_to_claude_project", { project: given, message: "hi" })).toEqual({
      sent: true,
      session: "session_Ticket500",
      project: "Ticket 500",
      id: ticket,
      from: "throne",
    })
  expect(w.posts).toHaveLength(2)
  for (const given of ["ticket-500", "ticket 500", "Ticket", channel])
    await expect(
      w.call("send_to_claude_project", { project: given, message: "hi" }),
    ).rejects.toThrow(`There are: Ticket 500 (${ticket})`)
  await expect(w.projects.send(channel, "hi", "x")).rejects.toThrow("not one of your")
  expect(w.posts).toHaveLength(2)
})

test("two projects of one name are told apart by id alone", async () => {
  const w = world([project("chan_1", "Axel"), project("chan_2", "Axel")])
  await expect(w.projects.resolve("Axel")).rejects.toThrow("Axel (chan_1), Axel (chan_2)")
  expect((await w.projects.resolve("chan_2")).id).toBe("chan_2")
})

test("a coordinator that rotated out is followed to the project's next one, once", async () => {
  const axel = project("chan_1", "Axel")
  const w = world([axel], ["session_Axel"])
  // Not replaced yet: away, to be tried again.
  await expect(w.projects.send("chan_1", "hi", "x")).rejects.toBeInstanceOf(DuetAway)
  w.whenRefused(() => (axel.overview_session_id = "cse_next"))
  expect(await w.projects.send("chan_1", "hi", "x")).toBe("session_next")
  expect(w.posts).toHaveLength(1)
})

test("one with no coordinator is away; an archived or a deleted one is an error", async () => {
  const w = world([
    project("chan_1", "New", { overview_session_id: "" }),
    project("chan_2", "Old", { archived_at: "2026-12-01T00:00:00Z" }),
  ])
  await expect(w.projects.send("chan_1", "hi", "x")).rejects.toBeInstanceOf(DuetAway)
  for (const id of ["chan_2", "chan_3"]) {
    const error = await w.projects.send(id, "hi", "x").catch((one: unknown) => one)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(DuetAway)
  }
  expect((await w.projects.list()).map((one) => one.name)).toEqual(["New"])
})

test("list_coordinators keeps Duet's and the projects apart", async () => {
  const w = world([project(ticket, "Ticket 500")])
  expect(await w.call("list_coordinators", {})).toEqual({
    duet: [{ channel: "ticket-500", session: "session_duet", status: "idle" }],
    projects: [
      {
        id: ticket,
        name: "Ticket 500",
        session: "session_Ticket500",
        url: `https://claude.ai/code/project/${ticket}`,
      },
    ],
  })
})

test("a send that was not answered is a failure, not a coordinator that is away", async () => {
  const sessions = (fails: "GET" | "POST") =>
    claudeProjects(
      claudeSessions({
        login: async () => ({ token: "t", org: "o" }),
        fetch: (async (_input: string, init: RequestInit = {}) => {
          if ((init.method ?? "GET") === fails) throw new Error("timed out")
          return Response.json({ channel: project("chan_1", "Axel") })
        }) as unknown as typeof fetch,
      }),
    )
  const caught = (fails: "GET" | "POST") =>
    sessions(fails)
      .send("chan_1", "hi", "x")
      .catch((one: unknown) => one)
  expect(await caught("GET")).toBeInstanceOf(DuetAway)
  const unsure = await caught("POST")
  expect(unsure).toBeInstanceOf(Error)
  expect(unsure).not.toBeInstanceOf(DuetAway)
})
