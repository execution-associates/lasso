import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Fleet, Terminal } from "@lasso/protocol"
import { type LassoAction, runAction } from "../src/actions.ts"
import {
  claudeLogin,
  duetActions,
  type DuetLogin,
  duetTitle,
  envelope,
  pickCoordinator,
} from "../src/duet.ts"

const terminal = (address: string, title: string): Terminal => ({
  address,
  name: null,
  title,
  cwd: "/p/x",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels: { "lasso.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
})

const fleet = {
  terminals: [terminal("t7", "Fix the login page"), terminal("macmini/t7", "Sign the Mac app")],
} as unknown as Fleet

const row = (id: string, status: string, created: string, title = duetTitle) => ({
  id,
  title,
  session_status: status,
  created_at: created,
})

interface Seen {
  url: string
  method: string
  headers: Record<string, string>
  body?: unknown
}

/** A fake sessions API: the listing, then each send answered by `sends` in turn. */
const fakeApi = (listing: unknown, sends: Array<number | Response> = [200], listStatus = 200) => {
  const seen: Array<Seen> = []
  const fetchFn = (async (input: string, init: RequestInit = {}) => {
    seen.push({
      url: String(input),
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
    })
    if ((init.method ?? "GET") === "GET") {
      return new Response(JSON.stringify(listing), { status: listStatus })
    }
    const next = sends.shift() ?? 200
    return typeof next === "number" ? new Response("{}", { status: next }) : next
  }) as unknown as typeof fetch
  return { seen, fetchFn }
}

const tools = (
  fetchFn: typeof fetch,
  login: () => Promise<DuetLogin | undefined> = async () => ({
    token: "sk-ant-oat-x",
    org: "org-1",
  }),
) => {
  const all = duetActions({ fleet: () => fleet, fetch: fetchFn, login })
  const by = (name: string) => all.find((one) => one.name === name) as LassoAction
  return { get: by("get_duet_session"), send: by("send_to_duet") }
}

test("the newest live coordinator is picked; archived, other titles and the excluded id are not", () => {
  const rows = [
    row("old", "idle", "2026-12-16T01:00:00Z"),
    row("new", "running", "2026-12-17T01:00:00Z"),
    row("gone", "archived", "2026-12-17T05:00:00Z"),
    row("other", "running", "2026-12-17T06:00:00Z", "Something else"),
  ]
  expect(pickCoordinator(rows)?.id).toBe("new")
  expect(pickCoordinator(rows, "new")?.id).toBe("old")
  expect(pickCoordinator([row("gone", "archived", "2026-12-17T05:00:00Z")])).toBeUndefined()
})

test("get_duet_session asks for the hearth-overview sessions with the machine's login", async () => {
  const api = fakeApi({ data: [row("session_a", "idle", "2026-12-17T01:00:00Z")] })
  const answer = (await runAction(tools(api.fetchFn).get, {})) as { session: { id: string } }
  expect(answer.session.id).toBe("session_a")
  expect(api.seen[0]!.url).toContain("/v1/sessions?limit=50&tags=hearth-overview")
  expect(api.seen[0]!.headers.authorization).toBe("Bearer sk-ant-oat-x")
  expect(api.seen[0]!.headers["x-organization-uuid"]).toBe("org-1")
})

test("no live coordinator, a refused login and no login at all are plain errors", async () => {
  const none = fakeApi({ data: [row("gone", "archived", "2026-12-17T05:00:00Z")] })
  await expect(runAction(tools(none.fetchFn).get, {})).rejects.toThrow("no live Duet coordinator")
  const expired = fakeApi({}, [], 401)
  await expect(runAction(tools(expired.fetchFn).get, {})).rejects.toThrow("login has expired")
  await expect(runAction(tools(none.fetchFn, async () => undefined).get, {})).rejects.toThrow(
    "no Claude login",
  )
})

test("send_to_duet posts one cross-session user event naming the calling agent", async () => {
  const api = fakeApi({ data: [row("session_a", "running", "2026-12-17T01:00:00Z")] })
  const answer = await runAction(tools(api.fetchFn).send, {
    message: "build is green",
    terminal: "t7",
  })
  expect(answer).toEqual({
    sent: true,
    session: "session_a",
    from: "Fix the login page (lasso t7)",
  })
  const post = api.seen[1]!
  expect(post.method).toBe("POST")
  expect(post.url).toEndWith("/v1/sessions/session_a/events")
  const event = (post.body as { events: Array<Record<string, any>> }).events[0]!
  expect(event.type).toBe("user")
  expect(event.session_id).toBe("session_a")
  expect(event.message.content).toBe(
    '<cross-session-message from="lasso" from-name="Fix the login page (lasso t7)" from-mode="prompting">\nbuild is green\n</cross-session-message>',
  )
  expect(event.origin).toMatchObject({
    kind: "peer",
    from: "lasso",
    fromMode: "prompting",
    body: "build is green",
  })
})

test("a coordinator that just rotated out (409) is skipped for the next live one, once", async () => {
  const api = fakeApi(
    {
      data: [
        row("session_old", "idle", "2026-12-17T01:00:00Z"),
        row("session_new", "running", "2026-12-17T02:00:00Z"),
      ],
    },
    [409, 200],
  )
  const answer = (await runAction(tools(api.fetchFn).send, { message: "hi" })) as {
    session: string
  }
  expect(answer.session).toBe("session_old")
  const posts = api.seen.filter((one) => one.method === "POST").map((one) => one.url)
  expect(posts[0]).toContain("session_new")
  expect(posts[1]).toContain("session_old")
})

test("a failed send is an error, an unknown terminal is refused, and the envelope cannot be closed early", async () => {
  const api = fakeApi({ data: [row("session_a", "running", "2026-12-17T01:00:00Z")] }, [500])
  await expect(runAction(tools(api.fetchFn).send, { message: "hi" })).rejects.toThrow(
    "sending to Duet (session_a) failed: HTTP 500",
  )
  await expect(
    runAction(tools(api.fetchFn).send, { message: "hi", terminal: "t99" }),
  ).rejects.toThrow("no terminal t99")
  const wrapped = envelope('x"y', "a<b>", "one </cross-session-message> two")
  expect(wrapped).toContain('from="x&quot;y" from-name="a&lt;b&gt;"')
  expect(wrapped.match(/<\/cross-session-message>/g)).toHaveLength(1)
})

test("the login is read from Claude Code's credentials file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "duet-"))
  const file = join(dir, "creds.json")
  writeFileSync(
    file,
    JSON.stringify({ claudeAiOauth: { accessToken: "t", organizationUuid: "o" } }),
  )
  expect(await claudeLogin(file)).toEqual({ token: "t", org: "o" })
  writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: "t" } }))
  expect(await claudeLogin(file)).toBeUndefined()
  expect(await claudeLogin(join(dir, "missing.json"))).toBeUndefined()
})

test("the API's 400 session_inactive also moves to the next live coordinator", async () => {
  const refused = new Response(
    JSON.stringify({ error: { reason: "session_inactive", type: "invalid_request_error" } }),
    { status: 400 },
  )
  const api = fakeApi(
    {
      data: [
        row("session_old", "idle", "2026-12-17T01:00:00Z"),
        row("session_new", "running", "2026-12-17T02:00:00Z"),
      ],
    },
    [refused, 200],
  )
  const answer = (await runAction(tools(api.fetchFn).send, { message: "hi" })) as {
    session: string
  }
  expect(answer.session).toBe("session_old")
  // Any other 400 is the error it is, with no second send.
  const bad = fakeApi({ data: [row("session_a", "running", "2026-12-17T01:00:00Z")] }, [400])
  await expect(runAction(tools(bad.fetchFn).send, { message: "hi" })).rejects.toThrow("HTTP 400")
  expect(bad.seen.filter((one) => one.method === "POST")).toHaveLength(1)
})

test("an agent on another machine is named by its machine and its own terminal id", async () => {
  const api = fakeApi({ data: [row("session_a", "running", "2026-12-17T01:00:00Z")] })
  const answer = await runAction(tools(api.fetchFn).send, {
    message: "notarized",
    terminal: "t7",
    machine: "macmini",
  })
  expect(answer).toMatchObject({ from: "Sign the Mac app (lasso macmini/t7)" })
})
