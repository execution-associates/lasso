import { afterEach, expect, test } from "bun:test"
import { generateKeyPairSync, verify } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Subscription, Transport } from "@throne/chat-server"
import type { Db } from "@throne/chat-server/pg"
import { serveAction } from "../src/actions.ts"
import { Apns, apnsRequest, pemOf } from "../src/apns.ts"
import { settingsActions } from "../src/api-settings.ts"
import { Chat } from "../src/chat.ts"
import { Access } from "../src/cloudflare.ts"
import { Projects } from "../src/projects.ts"
import { AdminPush } from "../src/push.ts"
import { memoryStore } from "../src/store.ts"
import { Usage } from "../src/usage.ts"

const token = "a1".repeat(32)
const sub: Subscription = { endpoint: token, p256dh: "production", auth: "https://throne.example" }

const made: Array<{ chat: Chat; dir: string; db: Db }> = []
afterEach(async () => {
  for (const one of made.splice(0)) {
    await one.chat.close()
    await one.db.close()
    rmSync(one.dir, { recursive: true, force: true })
  }
})

test("a notice, a bot's ask and a close, as APNs requests", () => {
  const notice = apnsRequest(
    JSON.stringify({ title: "t3 asks", body: "Ship it?", tag: "ask:a1", url: "/agent/t3" }),
    "https://throne.example",
  )
  expect(notice).toEqual({
    type: "alert",
    tag: "ask:a1",
    body: {
      aps: {
        alert: { title: "t3 asks", body: "Ship it?" },
        sound: "default",
        "thread-id": "ask:a1",
      },
      url: "/agent/t3",
      origin: "https://throne.example",
      tag: "ask:a1",
    },
  })
  // chat's notifier sends a bot's ask in its own shape, read as throne's service worker reads it.
  const ask = apnsRequest(
    JSON.stringify({ type: "ask", bot: "jessica", ask_id: "q9", title: "jessica", body: "Which?" }),
    "https://throne.example",
  )
  expect(ask).toMatchObject({ type: "alert", tag: "ask:q9", body: { url: "/now?ask=q9" } })
  expect(apnsRequest(JSON.stringify({ close: ["ask:a1", 3] }), "")).toEqual({
    type: "background",
    body: { aps: { "content-available": 1 }, close: ["ask:a1"] },
  })
  expect(apnsRequest("not json", "")).toBeUndefined()
})

test("send: a signed provider token, the topic, the collapse id; Apple's answers", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const seen: Array<{ host: string; headers: Record<string, string>; body: string }> = []
  let answer: { status: number; reason?: string } = { status: 200 }
  const apns = new Apns({
    settings: () => ({ keyId: "KEY1234567", teamId: "TEAM123456", key: pem }),
    request: async (host, headers, body) => {
      seen.push({ host, headers, body })
      return answer
    },
  })
  const notice = JSON.stringify({ title: "a", body: "b", tag: "agent:t3", url: "/agent/t3" })
  expect(await apns.send(sub, notice, { ttl: 600, urgent: true })).toBe("sent")
  const [first] = seen
  expect(first?.host).toBe("https://api.push.apple.com")
  expect(first?.headers).toMatchObject({
    ":method": "POST",
    ":path": `/3/device/${token}`,
    "apns-topic": "com.orangecountyai.Lasso.ios",
    "apns-push-type": "alert",
    "apns-priority": "10",
    "apns-collapse-id": "agent:t3",
  })
  const jwt = (first?.headers.authorization ?? "").replace(/^bearer /, "")
  const [head, claims, signature] = jwt.split(".")
  expect(JSON.parse(Buffer.from(head ?? "", "base64url").toString())).toEqual({
    alg: "ES256",
    kid: "KEY1234567",
  })
  expect(JSON.parse(Buffer.from(claims ?? "", "base64url").toString()).iss).toBe("TEAM123456")
  expect(
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature ?? "", "base64url"),
    ),
  ).toBe(true)

  // A close is a background push, at priority 5, to the sandbox for a development build.
  await apns.send({ ...sub, p256dh: "development" }, JSON.stringify({ close: ["agent:t3"] }), {
    ttl: 60,
    urgent: false,
  })
  expect(seen[1]?.host).toBe("https://api.sandbox.push.apple.com")
  expect(seen[1]?.headers).toMatchObject({ "apns-push-type": "background", "apns-priority": "5" })
  expect(seen[1]?.headers["apns-collapse-id"]).toBeUndefined()

  answer = { status: 410, reason: "Unregistered" }
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("gone")
  answer = { status: 400, reason: "BadDeviceToken" }
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("gone")
  answer = { status: 429, reason: "TooManyRequests" }
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("retry")
  expect(await apns.send({ ...sub, endpoint: "nope" }, notice, { ttl: 60, urgent: true })).toBe(
    "gone",
  )
})

test("a key pasted on one line, or with literal \\n, is a usable key again", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim()
  expect(pemOf(pem.replaceAll("\n", ""))).toBe(pem)
  expect(pemOf(pem.replaceAll("\n", " "))).toBe(pem)
  expect(pemOf(pem.replaceAll("\n", "\\n"))).toBe(pem)
  expect(pemOf(pem)).toBe(pem)
})

test("send: a reference is read once, not on every push", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  process.env.THRONE_APNS_TEST_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const apns = new Apns({
    settings: () => ({
      keyId: "KEY1234567",
      teamId: "TEAM123456",
      key: "env:THRONE_APNS_TEST_KEY",
    }),
    request: async () => ({ status: 200 }),
  })
  const notice = JSON.stringify({ title: "a", body: "b", tag: "t", url: "/" })
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("sent")
  // Read again, this would sign with a broken key and fail: it is not, until the token is due.
  process.env.THRONE_APNS_TEST_KEY = "not a key"
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("sent")
  delete process.env.THRONE_APNS_TEST_KEY
})

test("send: nothing goes while the key is not set", async () => {
  let asked = 0
  const apns = new Apns({
    settings: () => ({ keyId: "KEY1234567", teamId: "", key: "" }),
    request: async () => {
      asked++
      return { status: 200 }
    },
  })
  expect(apns.configured()).toBe(false)
  expect(await apns.send(sub, "{}", { ttl: 60, urgent: true })).toBe("retry")
  expect(asked).toBe(0)
})

test("the iPhone app: added from its token, the same token is the same device, pushed and closed through APNs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-apns-"))
  const db = await memoryStore()
  const sent: Array<{ sub: Subscription; payload: string }> = []
  const fake: Transport = {
    send: async (one, payload) => {
      sent.push({ sub: one, payload })
      return "sent"
    },
  }
  const chat = new Chat({ db, dataDir: dir, runnerTickMs: 0, transports: { apns: fake } })
  made.push({ chat, dir, db })
  const push = new AdminPush(chat)
  const actions = settingsActions({
    store: db,
    usage: new Usage({ credentials: async () => undefined }),
    projectList: new Projects(db, async () => []),
    push,
    access: new Access(
      db,
      { token: undefined, account: undefined, hostname: "", envAdmins: [] },
      () => [],
    ),
  })
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://throne.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent),
      actions,
    )
    return { status: answer?.status ?? 404, text: (await answer?.text()) ?? "" }
  }

  const register = {
    token: token.toUpperCase(),
    environment: "production",
    origin: "https://throne.example/now",
    name: "iPhone",
  }
  const added = await http("POST", "push/apns", register)
  expect(added.status).toBe(200)
  const id = JSON.parse(added.text).device.id
  // Each launch registers again: still one device.
  await http("POST", "push/apns", { ...register, name: "Stephan's iPhone" })
  const listed = JSON.parse((await http("GET", "push")).text)
  expect(listed.devices).toHaveLength(1)
  expect(listed.devices[0]).toMatchObject({ id, name: "Stephan's iPhone" })
  expect((await http("GET", "push")).text).not.toContain(token)

  expect((await http("POST", "push/apns", { ...register, token: "zz" })).status).toBe(400)
  expect((await http("POST", "push/apns", { ...register, origin: "javascript:1" })).status).toBe(
    400,
  )

  const notice = { title: "t3 asks", body: "Ship it?", tag: "ask:a1", url: "/agent/t3" }
  expect(await push.send("agent_question", notice)).toBe(1)
  expect(sent[0]?.sub).toMatchObject({
    endpoint: token,
    p256dh: "production",
    auth: "https://throne.example",
  })
  expect(JSON.parse(sent[0]?.payload ?? "{}")).toEqual(notice)
  expect(await push.close(["ask:a1"])).toBe(1)
  expect(JSON.parse(sent[1]?.payload ?? "{}")).toEqual({ close: ["ask:a1"] })
})
