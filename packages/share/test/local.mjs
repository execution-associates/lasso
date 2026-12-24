import assert from "node:assert/strict"
import { hkdfSync, randomBytes, createHash, createHmac } from "node:crypto"
import { Miniflare, Response } from "miniflare"
import { readFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { docShareProtocol } from "@throne/docs"
export const sha = (body) => createHash("sha256").update(body).digest("hex")
export const email = "guest@example.test"
export async function local(t, upload) {
  const key = upload ? Buffer.from(upload.key, "hex") : randomBytes(32),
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
        contents: readFileSync("test/runtime.mjs", "utf8"),
      },
      {
        type: "ESModule",
        path: "worker.mjs",
        contents: upload?.worker ?? readFileSync("dist/worker.mjs", "utf8"),
      },
    ],
    bindings: {
      ACCOUNT_KEY: key.toString("hex"),
      HOSTS: {
        "shared.test": { slug: null, from: null },
        "solo.test": { slug: "solo", from: "share@mail.solo.test" },
      },
      INSTALL_ID: "01234567",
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
  function signed(
    path,
    body,
    time = (last = Math.max(last + 1, Date.now())),
    method = body === undefined ? "GET" : "POST",
  ) {
    const sig = createHmac("sha256", hkdfSync("sha256", key, "lasso-share-v1", "admin", 32))
      .update([method, new URL(origin).host, path, time, sha(body ?? "")].join("\n"))
      .digest("hex")
    return {
      method,
      body,
      headers: {
        "x-lasso-sha256": sha(body ?? ""),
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
    const response = await api(slug, "access", config)
    if (config.kind === "doc") assert.equal((await response.json()).protocol, docShareProtocol)
    else assert.equal(response.status, 204)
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
  const guest = (base, cookie, ip = "192.0.2.1") =>
    socket(
      fetch(base + "_ws", {
        headers: {
          upgrade: "websocket",
          origin: new URL(base).origin,
          cookie,
          "cf-connecting-ip": ip,
        },
      }),
    )
  async function invite(slug, to = email) {
    const n = mail.length
    assert.equal((await api(slug, "invite", { email: to })).status, 204)
    await until(() => mail.length > n)
    return mail[n].text.match(/https:\/\/\S+/)[0]
  }
  async function login(slug, to = email) {
    const url = await invite(slug, to)
    const res = await fetch(url, {
      method: "POST",
      headers: { origin: new URL(url).origin },
      redirect: "manual",
    })
    assert.equal(res.status, 303)
    return res.headers.get("set-cookie").split(";")[0]
  }
  const mac = (purpose, payload) =>
    createHmac("sha256", hkdfSync("sha256", key, "lasso-share-v1", purpose, 32))
      .update(payload)
      .digest("hex")
  return { origin, mail, api, fetch, signed, setup, publish, link, guest, invite, login, mac }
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
    send: (m) => ws.send(JSON.stringify({ throne: 1, ...m })),
    close: () => ws.close(),
    next: (type, match = () => true) =>
      until(() => {
        const i = queue.findIndex((m) => m.type === type && match(m))
        return i < 0 ? null : queue.splice(i, 1)[0]
      }),
  }
}
