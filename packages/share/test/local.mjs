import assert from "node:assert/strict"
import { randomBytes, createHash, createHmac } from "node:crypto"
import { Miniflare, Response } from "miniflare"
import { readFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
export const sha = (body) => createHash("sha256").update(body).digest("hex")
export const email = "guest@example.test"
export async function local(t) {
  const key = randomBytes(32),
    mail = []
  const mf = new Miniflare({
    host: "127.0.0.1",
    https: true,
    cf: false,
    compatibilityDate: "2026-07-30",
    modules: [
      {
        type: "ESModule",
        path: "test.mjs",
        contents: `import worker,{Share as Base} from './worker.mjs'; export default worker;
 export class Share extends Base { async fetch(req){const now=Date.now;try{if(req.headers.has("test-expired"))Date.now=()=>now()+8*86400000;return await super.fetch(req)}finally{Date.now=now}} constructor(ctx,env){super(ctx,{...env,MAIL:{send:message=>env.SINK.fetch('https://sink.invalid/',{method:'POST',body:JSON.stringify(message)})}})}}`,
      },
      { type: "ESModule", path: "worker.mjs", contents: readFileSync("dist/worker.mjs", "utf8") },
    ],
    bindings: {
      ACCOUNT_KEY: key.toString("hex"),
      HOSTS: { "solo.test": "solo" },
      FROM: "share@mail.example.test",
    },
    durableObjects: { SHARES: { className: "Share", useSQLite: true } },
    r2Buckets: ["FILES"],
    serviceBindings: {
      SINK: async (req) => {
        mail.push(await req.json())
        return new Response(null, { status: 204 })
      },
    },
  })
  t.after(() => mf.dispose())
  const origin = (await mf.ready).origin
  let last = 0
  const fetch = (url, options) => mf.dispatchFetch(new URL(url, origin).href, options)
  function signed(path, body, time = (last = Math.max(last + 1, Date.now()))) {
    const method = body === undefined ? "GET" : "POST",
      sig = createHmac("sha256", key)
        .update([method, path, time, sha(body ?? "")].join("\n"))
        .digest("hex")
    return {
      method,
      body,
      headers: {
        "x-lasso-time": String(time),
        "x-lasso-signature": sig,
        ...(method === "GET" ? { upgrade: "websocket" } : {}),
      },
    }
  }
  const api = (slug, path, value = {}) => {
    const url = `/_lasso/api/${slug}/${path}`
    return fetch(url, signed(url, Buffer.isBuffer(value) ? value : JSON.stringify(value)))
  }
  async function setup(slug, extra = {}) {
    const config = {
      base: `${origin}/${slug}/`,
      title: "Example",
      owner: "Owner",
      visibility: "people",
      people: { [email]: "edit" },
      ...extra,
    }
    assert.equal((await api(slug, "access", config)).status, 204)
    return config
  }
  async function publish(
    slug,
    folder = { "index.html": "<!doctype html><p>Example</p>", "app.js": "void 0" },
  ) {
    const items = new Map(),
      files = Object.entries(folder).map(([path, value]) => {
        const body = Buffer.from(value),
          sha256 = sha(body)
        items.set(sha256, body)
        return { path, size: body.length, sha256 }
      })
    const response = await api(slug, "manifest", {
      files,
      events: { fields: { pick: { label: 3 } } },
    })
    assert.equal(response.status, 200)
    const { version, missing } = await response.json()
    for (const hash of missing)
      assert.equal((await api(slug, "blob/" + hash, items.get(hash))).status, 204)
    assert.equal((await api(slug, "publish", { version })).status, 204)
    return missing.length
  }
  const link = (slug) => {
    const path = "/_lasso/link/" + slug
    return socket(fetch(path, signed(path)))
  }
  const guest = (base, cookie) =>
    socket(
      fetch(base + "_ws", {
        headers: { upgrade: "websocket", origin: new URL(base).origin, cookie },
      }),
    )
  async function invite(slug, to = email) {
    const n = mail.length
    assert.equal((await api(slug, "invite", { email: to })).status, 204)
    await until(() => mail.length > n)
    return mail[n].text.match(/https:\/\/\S+/)[0]
  }
  async function login(slug, to = email) {
    const res = await fetch(await invite(slug, to), { redirect: "manual" })
    assert.equal(res.status, 303)
    return res.headers.get("set-cookie").split(";")[0]
  }
  return { origin, mail, api, fetch, signed, setup, publish, link, guest, invite, login }
}
export async function until(fn) {
  for (let n = 0; n < 500; n++) {
    const value = fn()
    if (value) return value
    await delay(10)
  }
  throw new Error("Timed out waiting for local worker")
}
export async function socket(promise) {
  const r = await promise
  assert.equal(r.status, 101)
  const ws = r.webSocket,
    queue = []
  ws.addEventListener("message", (e) => queue.push(JSON.parse(e.data)))
  ws.addEventListener("close", (e) => queue.push({ type: "close", code: e.code }))
  ws.accept()
  return {
    queue,
    send: (m) => ws.send(JSON.stringify({ lasso: 1, ...m })),
    close: () => ws.close(),
    next: (type) =>
      until(() => {
        const i = queue.findIndex((m) => m.type === type)
        return i < 0 ? null : queue.splice(i, 1)[0]
      }),
  }
}
