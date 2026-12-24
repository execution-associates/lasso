import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { spawn } from "node:child_process"
import { memoryStore } from "../src/store.ts"
import { CfAccounts } from "../src/cf-accounts.ts"
import { setup } from "../src/share-setup.ts"
import { Edge } from "../src/share-edge.ts"
import { Shares } from "../src/shares.ts"
import type { DurableWork } from "../src/durable.ts"
import { pageActions, pageEventsConfig } from "../src/pages.ts"
import { Files } from "../src/files.ts"
import { AgentAsks } from "../src/agent-asks.ts"
import { PageEvents } from "../src/page-events.ts"

import { PageState } from "../src/page-state.ts"
import { PageMessages } from "../src/page-messages.ts"
import { setSettings } from "../src/server-settings.ts"
export const cleanups: Array<() => unknown> = []
// Bun scopes hooks to the importing test file and caches this shared module.
export async function closeShares() {
  for (const fn of cleanups.splice(0).reverse()) await fn()
}
export const host = "share.example.test",
  email = "guest@example.test"
type Rule = {
  id: string
  ref?: string
  expression: string
  enabled?: boolean
  action_parameters?: { from_value: { target_url: { expression: string } } }
}
export async function fixture(now = Date.now) {
  const db = await memoryStore()
  cleanups.push(() => db.close())
  const calls: string[] = [],
    upload = { key: "", worker: "", metadata: "" },
    fake = {
      entry: false,
      delay: undefined as Promise<void> | undefined,
      redirects: true,
      rules: [] as Rule[],
      taken: false,
      dns: false,
      foreign: false,
      race: false,
      bucket: false,
      unreadable: false,
      mail: true,
      permissions: ["Workers Scripts Write", "Workers R2 Storage Write", "DNS Write"],
    }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      calls.push(req.method + " " + path)
      if (req.headers.get("Authorization") !== "Bearer test-only")
        return new Response(null, { status: 401 })
      const ok = (result: unknown) => Response.json({ success: true, result })
      if (path === "/accounts")
        return ok([
          { id: "a".repeat(32), name: "First" },
          { id: "b", name: "Second" },
        ])
      if (path.endsWith("/verify")) return ok({ id: "tok", status: "active" })
      if (path.endsWith("/tokens/tok") && fake.unreadable)
        return new Response(null, { status: 403 })
      if (path.endsWith("/tokens/tok"))
        return ok({
          policies: [
            {
              effect: "allow",
              resources: {
                ["com.cloudflare.api.account." + "a".repeat(32)]: {
                  "com.cloudflare.api.account.zone.*": "*",
                },
              },
              permission_groups: [
                { name: "DNS Write" },
                ...(fake.redirects ? [{ name: "Dynamic URL Redirects Write" }] : []),
              ],
            },
            {
              effect: "allow",
              resources: { "com.cloudflare.api.account.*": "*" },
              permission_groups: fake.permissions.map((name) => ({ name })),
            },
          ],
        })
      if (path.startsWith("/zones/zone/rulesets")) {
        if (fake.delay) await fake.delay
        if (!fake.redirects) return new Response(null, { status: 403 })
        const root = "/zones/zone/rulesets"
        const rules = fake.rules
        const result = () => ok({ id: "entry", rules })
        if (
          path === root + "/phases/http_request_dynamic_redirect/entrypoint" &&
          req.method === "GET"
        )
          return fake.entry ? result() : new Response(null, { status: 404 })
        if (path === root && req.method === "POST" && !fake.entry) {
          const body = (await req.json()) as { rules: Rule[]; phase: string; kind: string }
          if (body.phase !== "http_request_dynamic_redirect" || body.kind !== "zone")
            return new Response(null, { status: 400 })
          fake.entry = true
          rules.push(...body.rules.map((r) => ({ ...r, id: crypto.randomUUID() })))
          return result()
        }
        if (path === root + "/entry/rules" && req.method === "POST") {
          rules.push({ ...((await req.json()) as Rule), id: crypto.randomUUID() })
          return result()
        }
        const index = rules.findIndex((r) => path === root + "/entry/rules/" + r.id)
        if (index >= 0 && req.method === "PATCH") {
          const patch = (await req.json()) as Rule
          if (patch.ref !== rules[index]!.ref) return new Response(null, { status: 400 })
          Object.assign(rules[index]!, patch)
          return result()
        }
        if (index >= 0 && req.method === "DELETE") {
          rules.splice(index, 1)
          return result()
        }
      }
      if (path === "/zones") return ok([{ name: "example.test", id: "zone" }])
      if (path.endsWith("/subdomains"))
        return ok([{ name: "mail.example.test", enabled: fake.mail }])
      if (path.endsWith("/workers/domains"))
        return ok(fake.taken ? [{ hostname: host, service: "other" }] : [])
      if (path.endsWith("/dns_records")) return ok(fake.dns ? [{ type: "CNAME" }] : [])
      if (path.endsWith("/settings"))
        return fake.foreign
          ? ok({ bindings: [] })
          : upload.key
            ? ok(JSON.parse(upload.metadata))
            : new Response(null, { status: 404 })
      if (path.endsWith("/workers/scripts"))
        return ok(
          upload.key
            ? [
                {
                  id: JSON.parse(upload.metadata).bindings.find(
                    (b: { name: string }) => b.name === "FILES",
                  ).bucket_name,
                  migration_tag: "v1",
                },
              ]
            : [],
        )
      if (path.endsWith("/r2/buckets") && req.method === "POST") {
        fake.bucket = true
        return fake.race ? new Response(null, { status: 409 }) : ok({})
      }
      if (path.includes("/r2/buckets/"))
        return fake.bucket ? ok({}) : new Response(null, { status: 404 })
      if (/\/workers\/scripts\/throne-share-[a-f0-9]{8}$/.test(path)) {
        const f = await req.formData()
        upload.metadata = String(f.get("metadata"))
        upload.worker = await (f.get("worker.mjs") as File).text()
        upload.key = JSON.parse(upload.metadata).bindings.find(
          (b: { name: string }) => b.name === "ACCOUNT_KEY",
        ).text
        return ok({})
      }
      return new Response(null, { status: 404 })
    },
  })
  cleanups.push(() => server.stop(true))
  const accounts = new CfAccounts(db, server.url.origin, now)
  const route = (body: object, local = true) =>
    accounts.route(
      new Request("http://localhost/api/cloudflare", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      local,
    )
  await setSettings(
    db,
    {},
    {
      THRONE_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      THRONE_CLOUDFLARE_API_TOKEN: "test-only",
    },
  )
  return { db, accounts, route, calls, fake, upload }
}
export const wait = async (fn: () => Promise<boolean> | boolean, tries = 200) => {
  for (let n = 0; n < tries; n++) {
    if (await fn()) return
    await Bun.sleep(25)
  }
  throw Error("Local share timed out")
}
export const tls = { rejectUnauthorized: false }
export async function harness(work?: DurableWork, now = Date.now) {
  const { db, accounts, upload, fake, calls } = await fixture(now)
  await setup(db, accounts, "a".repeat(32), host, null)
  const child = spawn("node", ["test/server.mjs"], {
    cwd: join(import.meta.dir, "../../share"),
    stdio: ["pipe", "pipe", "inherit"],
  })
  cleanups.push(() => child.stdin.end())
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  child.stdin.write(JSON.stringify(upload) + "\n")
  const origin = String((await lines.next()).value)
  if (!origin.startsWith("https://127.0.0.1:")) throw Error("Missing local workerd origin")
  const mail = async () => {
    child.stdin.write("mail\n")
    return JSON.parse((await lines.next()).value!) as { text: string }[]
  }
  const dir = mkdtempSync(join(tmpdir(), "page-share-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, "index.html"), "<h1>Local</h1>")
  writeFileSync(join(dir, "style.css"), "h1{color:red}")
  const page = "agent",
    call = async <T>(): Promise<T> => {
      throw Error("Unexpected remote file")
    },
    asks = new AgentAsks(db, {}),
    state = new PageState(db),
    messages = new PageMessages(),
    events = new PageEvents({
      db,
      config: (p, id) => pageEventsConfig(db, p, id),
      title: () => "Board",
    })
  const actions = pageActions({
    store: db,
    files: new Files(call),
    ownerAt: () => ({ page, address: "t1", cwd: dir, machine: null }),
    sessionTerminal: async () => undefined,
  })
  const { tab } = (await actions
    .find((a) => a.name === "open_page")!
    .run({ path: dir, terminal: "t1", events: { fields: { pick: { label: 3 } } } } as never)) as {
    tab: string
  }
  const id = tab.slice(2),
    at = { page, id, scope: "shared" as const, viewer: "owner" }
  const fault = { after: "", hit: false, fail: "", attempts: 0 }
  let link: WebSocket | undefined
  class LocalEdge extends Edge {
    override async post<T>(action: string, input: object = {}) {
      const result = await super.post<T>(
        action,
        action === "access" ? { ...input, base: `${origin}/${this.slug}/` } : input,
      )
      if (action === fault.fail && fault.attempts++ === 0)
        throw Error("Interrupted after acceptance")
      if (action === fault.after) {
        fault.hit = true
        fault.after = ""
        return new Promise<T>(() => {})
      }
      return result
    }
    override socket() {
      return (link = super.socket())
    }
  }
  const create = () => {
    const s: Shares = new Shares(
      db,
      call,
      asks,
      events,
      state,
      messages,
      async () => work ?? ({ share: (job, text) => s.step(job, text) } as DurableWork),
      accounts,
      (slug, _, key) =>
        new LocalEdge(
          slug,
          new URL(origin).host,
          key,
          origin,
          (url, init) => fetch(url, { ...init, tls }),
          { tls },
        ),
    )
    return s
  }
  const shares = create()
  cleanups.push(() => shares.close())
  const tools = pageActions({
    store: db,
    shares,
    local: () => true,
    files: new Files(call),
    ownerAt: () => ({ page, address: "t1", cwd: dir, machine: null }),
    sessionTerminal: async () => undefined,
  })
  return {
    tools,
    fake,
    calls,
    db,
    origin,
    fault,
    mail,
    shares,
    create,
    asks,
    page,
    id,
    at,
    events,
    state,
    messages,
    drop: () => link?.close(),
    dir,
  }
}
