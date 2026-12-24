// Access against a fake Cloudflare API: nothing here reaches Cloudflare.
import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { serveAction } from "../src/actions.ts"
import { settingsActions } from "../src/api-settings.ts"
import { Access, publicHostname } from "../src/cloudflare.ts"
import { Projects } from "../src/projects.ts"
import { memoryStore } from "../src/store.ts"
import { Usage } from "../src/usage.ts"

interface App {
  id: string
  name: string
  domain: string
  aud: string
  session_duration: string
  policies: Array<{
    id: string
    name: string
    decision: string
    include: Array<{ email: { email: string } }>
  }>
}

/** The parts of the Cloudflare API throne uses, kept in memory. */
function fakeCloudflare(token = "cf-token") {
  const apps: Array<App> = []
  const requests: Array<string> = []
  let n = 0
  const ok = (result: unknown) => Response.json({ success: true, errors: [], result })
  const fetcher = async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET"
    const path = new URL(url).pathname.replace("/client/v4/accounts/acct-1", "")
    requests.push(`${method} ${path}`)
    if (new Headers(init.headers).get("authorization") !== `Bearer ${token}`) {
      return Response.json(
        { success: false, errors: [{ message: "Authentication error" }] },
        { status: 403 },
      )
    }
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    if (path === "/access/organizations") return ok({ auth_domain: "team.cloudflareaccess.com" })
    if (path === "/access/apps" && method === "GET")
      return ok(apps.map(({ policies: _p, ...app }) => app))
    if (path === "/access/apps" && method === "POST") {
      const app = { ...body, id: `app-${++n}`, aud: `aud-${n}`, policies: [] }
      apps.push(app)
      return ok(app)
    }
    const match = /^\/access\/apps\/([^/]+)(\/policies(?:\/([^/]+))?)?$/.exec(path)
    const app = apps.find((one) => one.id === match?.[1])
    if (!app)
      return Response.json({ success: false, errors: [{ message: "not found" }] }, { status: 404 })
    if (!match?.[2]) {
      Object.assign(app, body)
      return ok(app)
    }
    if (method === "GET") return ok(app.policies)
    if (method === "POST") {
      app.policies.push({ ...body, id: `pol-${++n}` })
      return ok(app.policies.at(-1))
    }
    const at = app.policies.findIndex((one) => one.id === match[3])
    if (method === "PUT") app.policies[at] = { ...body, id: match[3] }
    if (method === "DELETE") app.policies.splice(at, 1)
    return ok({})
  }
  return { apps, requests, fetch: fetcher as unknown as typeof fetch }
}

const opened: Array<Db> = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

async function world(
  options: { token?: string; account?: string; hostname?: string; envAdmins?: Array<string> } = {},
) {
  const cf = fakeCloudflare()
  const db = await memoryStore()
  opened.push(db)
  const bots = ["jess", "fitty"]
  const access = await Access.open(
    db,
    {
      token: options.token,
      account: options.account,
      hostname: options.hostname ?? "throne.example.com",
      envAdmins: options.envAdmins ?? ["me@example.com"],
      fetch: cf.fetch,
      now: () => Date.parse("2026-11-28T10:00:00Z"),
    },
    () => bots,
  )
  const actions = settingsActions({
    store: db,
    usage: new Usage({ credentials: async () => undefined }),
    projectList: new Projects(db, async () => []),
    access,
  })
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://throne.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent),
      actions,
    )
    return { status: answer?.status ?? 404, json: (await answer?.json()) as any }
  }
  return { cf, access, http }
}

test("without a token: not connected, nothing is asked of Cloudflare, and Cloudflare's writes are refused", async () => {
  const w = await world()
  const state = await w.http("GET", "access")
  expect(state.json).toMatchObject({
    connected: false,
    team: "",
    hostname: "throne.example.com",
    admins: ["me@example.com"],
    sessionHours: 336,
    bots: [
      { name: "jess", app: "", drifted: false, clients: 0 },
      { name: "fitty", app: "", drifted: false, clients: 0 },
    ],
  })
  const invited = await w.http("POST", "bots/jess/people", { email: "ann@example.com" })
  expect(invited.status).toBe(409)
  expect(invited.json.error).toContain("not connected")
  const fixed = await w.http("POST", "access/bots/jess/fix")
  expect(fixed.status).toBe(409)
  expect(fixed.json.error).toContain("THRONE_CLOUDFLARE_API_TOKEN")
  expect((await w.http("GET", "bots/jess/people")).json).toEqual({
    people: [],
    url: "https://throne.example.com/b/jess/",
    access: { app: "", drifted: false },
  })
  expect(w.cf.requests).toEqual([])
})

test("with a token: an invite makes the bot's app with one policy, and drift is reported until fixed", async () => {
  const w = await world({ token: "cf-token", account: "acct-1" })
  const state = (await w.http("GET", "access")).json
  expect(state).toMatchObject({
    connected: true,
    team: "team.cloudflareaccess.com",
    account: "acct-1",
  })
  expect(state.bots[0]).toMatchObject({ name: "jess", app: "", drifted: true })

  const invited = await w.http("POST", "bots/jess/people", { email: "Ann@Example.com" })
  expect(invited.json.people).toEqual([
    { email: "ann@example.com", invited_at: "2026-11-28T10:00:00.000Z" },
  ])
  expect(w.cf.apps).toHaveLength(1)
  const app = w.cf.apps[0]!
  expect(app).toMatchObject({
    domain: "throne.example.com/b/jess",
    type: "self_hosted",
    session_duration: "336h",
  })
  expect(app.policies.map((one) => one.include.map((rule) => rule.email.email))).toEqual([
    ["ann@example.com", "me@example.com"],
  ])
  expect((await w.http("GET", "bots/jess/people")).json.access).toEqual({
    app: "throne · jess",
    drifted: false,
  })

  // Someone edits it in Cloudflare: drift, and fix puts it back, one policy only.
  app.policies.push({
    id: "pol-x",
    name: "extra",
    decision: "allow",
    include: [{ email: { email: "eve@example.com" } }],
  })
  expect((await w.http("GET", "access")).json.bots[0]).toMatchObject({
    name: "jess",
    drifted: true,
    clients: 1,
  })
  await w.http("POST", "bots/jess/people/fix")
  expect(app.policies).toHaveLength(1)
  expect((await w.http("GET", "access")).json.bots[0].drifted).toBe(false)

  // Removing someone takes them off at once.
  await w.http("DELETE", `bots/jess/people/${encodeURIComponent("ann@example.com")}`)
  expect(app.policies[0]?.include.map((rule) => rule.email.email)).toEqual(["me@example.com"])
  expect((await w.http("DELETE", "bots/jess/people/nobody%40x.com")).status).toBe(404)
  expect((await w.http("POST", "bots/nobot/people", { email: "a@b.co" })).status).toBe(404)
  expect((await w.http("POST", "bots/jess/people", { email: "not an email" })).status).toBe(400)
})

test("the session length, two weeks unless set, reaches every bot's app", async () => {
  const w = await world({ token: "cf-token", account: "acct-1" })
  await w.http("POST", "access/bots/jess/fix")
  expect(w.cf.apps[0]?.session_duration).toBe("336h")
  expect((await w.http("PUT", "access", { sessionHours: 8 })).json).toEqual({ sessionHours: 8 })
  expect(w.cf.apps[0]?.session_duration).toBe("8h")
  expect((await w.http("PUT", "access", { sessionHours: 0 })).status).toBe(400)
})

test("a refused token says why, and reconnect checks again", async () => {
  const w = await world({ token: "wrong", account: "acct-1" })
  const state = (await w.http("POST", "access/reconnect")).json
  expect(state).toMatchObject({ connected: false })
  expect(state.reason).toContain("Authentication error")
  expect(JSON.stringify(state)).not.toContain("wrong")
})

test("the public hostname", () => {
  expect(publicHostname({ THRONE_PUBLIC_HOSTNAME: "Throne.Example.com" })).toBe(
    "throne.example.com",
  )
  expect(publicHostname({ THRONE_HOSTNAMES: "a.example.com,b.example.com" })).toBe("a.example.com")
  expect(publicHostname({ THRONE_PUBLIC_HOSTNAME: "evil.com/x" })).toBe("")
})

test("throne's own application: made at the public hostname, admitting the admins, and kept in step", async () => {
  const admins = ["me@example.com"]
  const w = await world({ token: "cf-token", account: "acct-1", envAdmins: admins })
  const door = await w.access.connectFrontDoor()
  expect(door).toEqual({ team: "team", aud: "aud-1", app: "throne", made: true })
  const app = w.cf.apps.find((one) => one.domain === "throne.example.com")
  expect(app?.policies.map((one) => one.include)).toEqual([
    [{ email: { email: "me@example.com" } }],
  ])
  // Again: the same application, not a second one.
  expect((await w.access.connectFrontDoor()).aud).toBe("aud-1")
  expect(w.cf.apps.filter((one) => one.domain === "throne.example.com")).toHaveLength(1)
  // A new admin: its one policy follows.
  admins.push("you@example.com")
  await w.access.adminsChanged()
  expect(app?.policies).toHaveLength(1)
  expect(app?.policies[0]?.include).toEqual([
    { email: { email: "me@example.com" } },
    { email: { email: "you@example.com" } },
  ])
})

test("an application already at the public hostname is adopted, its policies left alone", async () => {
  const w = await world({ token: "cf-token", account: "acct-1" })
  w.cf.apps.push({
    id: "theirs",
    name: "my throne",
    domain: "throne.example.com",
    aud: "aud-theirs",
    session_duration: "24h",
    policies: [
      {
        id: "p1",
        name: "mine",
        decision: "allow",
        include: [{ email: { email: "x@example.com" } }],
      },
    ],
  })
  expect(await w.access.connectFrontDoor()).toEqual({
    team: "team",
    aud: "aud-theirs",
    app: "my throne",
    made: false,
  })
  await w.access.adminsChanged()
  expect(w.cf.apps[0]?.policies).toEqual([
    { id: "p1", name: "mine", decision: "allow", include: [{ email: { email: "x@example.com" } }] },
  ])
  expect(w.cf.requests.some((one) => one.includes("/access/apps/theirs/policies"))).toBe(false)
})

test("throne's own application needs a token, a hostname and admins", async () => {
  await expect((await world()).access.connectFrontDoor()).rejects.toThrow("API token")
  await expect(
    (await world({ token: "cf-token", account: "acct-1", hostname: "" })).access.connectFrontDoor(),
  ).rejects.toThrow("public hostname")
  await expect(
    (
      await world({ token: "cf-token", account: "acct-1", envAdmins: [] })
    ).access.connectFrontDoor(),
  ).rejects.toThrow("no admins")
})
