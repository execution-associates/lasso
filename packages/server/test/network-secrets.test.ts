import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThroneAction } from "../src/actions.ts"
import { AgentSecrets } from "../src/agent-secrets.ts"
import { agentSecretActions } from "../src/api-agent-secrets.ts"
import { refusedRoute, toolsFor } from "../src/api-server-settings.ts"
import { botAccess } from "../src/bot-tools.ts"
import { foldNetworkSecrets, maskMin, NetworkSecretsSync } from "../src/network-secrets.ts"
import { readSecret, writeSecret } from "../src/secrets.ts"
import { memoryStore } from "../src/store.ts"
import { type TapMask, tapEnv } from "../src/tap-client.ts"
import { forwardInjected, injected, rulesByHost, type TapRule } from "../src/tap-inject.ts"
import {
  ensureCertificates,
  hostDir,
  NetworkHosts,
  rulesOf,
  type TapStatus,
  writeTrust,
} from "../src/tap-proxy.ts"
import { maskText, Tap } from "../src/tap.ts"

const key = "sk-live-0123456789abcdef"

const opened: Array<Db> = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  opened.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

/**
 * `p` once settled, as a function that answers or throws: bun's
 * expect(p).rejects on a database call still pending waits up to seconds.
 */
const settled = <T>(p: Promise<T>): Promise<() => T> =>
  p.then(
    (value) => () => value,
    (error: unknown) => () => {
      throw error
    },
  )

const named = (actions: ReadonlyArray<ThroneAction>, name: string) => {
  const found = actions.find((one) => one.name === name)
  if (!found) throw new Error(`no ${name}`)
  return (args: Record<string, unknown> = {}) => (found.run as (a: unknown) => unknown)(args)
}

interface Pushed {
  readonly rules: ReadonlyArray<TapRule>
  readonly masks: ReadonlyArray<TapMask>
  readonly unmasked: Readonly<Record<string, ReadonlyArray<string>>>
}

/** A tap that remembers what it was handed. */
const fakeTap = () => {
  let generation: string | null = null
  const pushes: Array<Pushed> = []
  const status = (): TapStatus => ({
    proxy: "http://127.0.0.1:8380",
    ca: "/t/trust.pem",
    generation,
  })
  return {
    pushes,
    restart: () => (generation = null),
    tap: {
      status: async () => status(),
      push: async (
        next: string,
        rules: ReadonlyArray<TapRule>,
        masks: ReadonlyArray<TapMask> = [],
        unmasked: Readonly<Record<string, ReadonlyArray<string>>> = {},
      ) => {
        generation = next
        pushes.push({ rules, masks, unmasked })
        return status()
      },
    },
  }
}

describe("one kind of secret", () => {
  test("a secret may be sent to one exact host as a header; a bad host, header or clash is refused", async () => {
    const db = await fresh()
    const secrets = new AgentSecrets(db)
    const refused = async (send: Record<string, unknown>, name = "EXAMPLE_KEY") =>
      await settled(secrets.set({ name, value: key, send: send as never }))
    for (const [send, why] of [
      [{ host: "https://api.example.com", header: "Authorization" }, "one exact host name"],
      [{ host: "*.example.com", header: "Authorization" }, "one exact host name"],
      [{ host: "api.anthropic.com", header: "x-api-key" }, "the tap's own"],
      [{ host: "api.example.com", header: "Content-Length" }, "belongs to the connection"],
      [{ host: "api.example.com", header: "Authorization", template: "Bearer" }, "{secret}"],
    ] as const) {
      expect(await refused(send)).toThrow(why)
    }
    const made = await secrets.set({
      name: "EXAMPLE_KEY",
      value: key,
      send: { host: "API.Example.com.", header: "Authorization", template: "Bearer {secret}" },
    })
    expect(made.send).toEqual({
      host: "api.example.com",
      header: "Authorization",
      template: "Bearer {secret}",
    })
    expect(await refused({ host: "api.example.com", header: "authorization" }, "OTHER")).toThrow(
      "EXAMPLE_KEY is already sent to api.example.com",
    )
    // null stops sending; the secret stays.
    const kept = await secrets.set({ name: "EXAMPLE_KEY", send: null })
    expect(kept.send).toBeUndefined()
    expect((await secrets.values(["EXAMPLE_KEY"])).values.EXAMPLE_KEY).toBe(key)
  })

  test("the tap gets each send rule with its value and every value long enough as a mask, again after a change", async () => {
    const db = await fresh()
    let rotated: string | undefined
    let clock = 0
    const secrets = new AgentSecrets(
      db,
      async (one) => rotated ?? `read:${one}`,
      () => clock,
    )
    const fake = fakeTap()
    const sync = new NetworkSecretsSync(secrets, fake.tap, () => clock)
    await sync.tick()
    expect(fake.pushes).toEqual([{ rules: [], masks: [], unmasked: {} }])
    await sync.tick()
    expect(fake.pushes).toHaveLength(1)
    await secrets.set({
      name: "STRIPE",
      value: "sk_$1_dollar_key",
      send: { host: "api.stripe.com", header: "Authorization", template: "Bearer {secret}" },
    })
    await secrets.set({ name: "SHORT", value: "abc" })
    await secrets.set({ name: "VAULTED", value: "op://titan/vaulted/key" })
    await sync.tick()
    const last = fake.pushes.at(-1)!
    // A $ in a key is the key's own, never a replacement pattern.
    expect(last.rules).toEqual([
      { host: "api.stripe.com", header: "Authorization", value: "Bearer sk_$1_dollar_key" },
    ])
    expect(last.masks.map((one) => one.name).sort()).toEqual(["STRIPE", "VAULTED"])
    expect("abc".length < maskMin).toBe(true)
    // The tap's reads are not reads by anyone: the read log stays empty.
    expect((await secrets.list()).every((one) => one.served === 0)).toBe(true)
    // The tap restarted: it is handed them again.
    fake.restart()
    await sync.tick()
    expect(fake.pushes).toHaveLength(3)
    // An hour on a rotated 1Password value is handed over.
    rotated = "rotated-value-123"
    clock += 3600_000
    await sync.tick()
    expect(fake.pushes.at(-1)!.masks.find((one) => one.name === "VAULTED")?.value).toBe(
      "rotated-value-123",
    )
    // A session unmasks one: the tap is told at once.
    await sync.unmask("session-1", "STRIPE")
    expect(fake.pushes.at(-1)!.unmasked).toEqual({ "session-1": ["STRIPE"] })
    expect(sync.unmaskedIn("session-1")).toEqual(["STRIPE"])
  })

  test("network secrets from before are folded in once: sent where they were, an env: reference read", async () => {
    const db = await fresh()
    const secrets = new AgentSecrets(db)
    await db.run(
      "INSERT INTO kv (key, value) VALUES ('network_secrets', ?)",
      JSON.stringify({
        revision: "r",
        rules: [
          { id: "a1", host: "api.example.com", header: "x-api-key", template: "{secret}" },
          {
            id: "b2",
            host: "hooks.example.org",
            header: "Authorization",
            template: "Bearer {secret}",
          },
        ],
      }),
    )
    await writeSecret(db, "network-secret:a1", key)
    await writeSecret(db, "network-secret:b2", "env:HOOK_KEY")
    const made = await foldNetworkSecrets(db, secrets, { HOOK_KEY: "hook-key-from-env" })
    expect(made).toEqual(["API_EXAMPLE_COM_X_API_KEY", "HOOKS_EXAMPLE_ORG_AUTHORIZATION"])
    const entries = await secrets.entries()
    expect(entries.map((one) => [one.name, one.send?.host, one.send?.template])).toEqual([
      ["API_EXAMPLE_COM_X_API_KEY", "api.example.com", "{secret}"],
      ["HOOKS_EXAMPLE_ORG_AUTHORIZATION", "hooks.example.org", "Bearer {secret}"],
    ])
    expect((await secrets.values(["HOOKS_EXAMPLE_ORG_AUTHORIZATION"])).values).toEqual({
      HOOKS_EXAMPLE_ORG_AUTHORIZATION: "hook-key-from-env",
    })
    // The old rows are gone, so it happens once.
    expect(await db.get("SELECT 1 FROM kv WHERE key = 'network_secrets'")).toBeUndefined()
    expect(await readSecret(db, "network-secret:a1")).toBeFalsy()
    expect(await foldNetworkSecrets(db, secrets)).toEqual([])
  })

  test("read_secret answers ⟨secret NAME⟩ unless revealed, and a reveal unmasks it in the caller's session", async () => {
    const db = await fresh()
    const secrets = new AgentSecrets(db)
    await secrets.set({ name: "DEPLOY_KEY", value: key })
    const unmasked: Array<[string, string]> = []
    const actions = agentSecretActions({
      secrets,
      sessionOf: async (terminal) => (terminal === "t7" ? "session-7" : undefined),
      unmask: async (session, name) => {
        unmasked.push([session, name])
      },
      caller: () => "owner",
    })
    const read = named(actions, "read_secret")
    expect(await read({ name: "DEPLOY_KEY" })).toEqual({
      name: "DEPLOY_KEY",
      value: "⟨secret DEPLOY_KEY⟩",
      masked: true,
    })
    expect(await settled(read({ name: "NOPE" }) as Promise<unknown>)).toThrow("no secret NOPE")
    expect(await read({ name: "DEPLOY_KEY", reveal: true, terminal: "t7" })).toEqual({
      name: "DEPLOY_KEY",
      value: key,
      masked: false,
      unmaskedHere: true,
    })
    expect(unmasked).toEqual([["session-7", "DEPLOY_KEY"]])
    // claude.ai has no tap: the value is answered, nothing to unmask.
    expect(await read({ name: "DEPLOY_KEY", reveal: true })).toMatchObject({ unmaskedHere: false })
    const unmask = named(actions, "unmask_secret")
    expect(
      await settled(unmask({ name: "DEPLOY_KEY", terminal: "elsewhere/t1" }) as Promise<unknown>),
    ).toThrow("nothing masks it there")
    const list = (await secrets.list()).find((one) => one.name === "DEPLOY_KEY")!
    expect(list.served).toBe(2)
    expect(list.readBy).toBe("owner")
    // Reading is every session's, a bot's too; changing is the person's, locally.
    expect(botAccess.read_secret).toBe("open")
    expect(botAccess.unmask_secret).toBe("open")
    expect(botAccess.list_secrets).toBe("open")
    expect(botAccess.set_secret).toBe("admin")
    for (const path of ["/api/secrets", "/api//secrets", "/api/%73ecrets"]) {
      expect(refusedRoute("access", "PUT", path, actions)).toBe("set_secret")
      expect(refusedRoute("bots", "PUT", path, actions)).toBe("set_secret")
      expect(refusedRoute("local", "PUT", path, actions)).toBeUndefined()
    }
    expect(refusedRoute("access", "POST", "/api/secrets/read", actions)).toBeUndefined()
    const tools = ["list_secrets", "read_secret", "set_secret", "remove_secret"].map((name) => ({
      name,
    }))
    expect(toolsFor("access", tools).map((one) => one.name)).toEqual([
      "list_secrets",
      "read_secret",
    ])
  })
})

describe("masking", () => {
  const masks = [
    { name: "LONG", value: "abcdefgh-ijkl" },
    { name: "INNER", value: "abcdefgh" },
    { name: "QUOTED", value: 'pa"ss\\word' },
  ]

  test("every value is replaced as typed and as JSON writes it, the longest first, but those kept", () => {
    expect(maskText("x abcdefgh-ijkl y abcdefgh", masks)).toBe("x ⟨secret LONG⟩ y ⟨secret INNER⟩")
    const json = JSON.stringify({ out: 'key is pa"ss\\word' })
    expect(maskText(json, masks)).toBe(JSON.stringify({ out: "key is ⟨secret QUOTED⟩" }))
    expect(maskText("abcdefgh", masks, new Set(["INNER"]))).toBe("abcdefgh")
  })

  test("what a session sends Anthropic goes on masked, but in a session that unmasked it", async () => {
    const seen: string[] = []
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        seen.push(await request.text())
        return Response.json({ ok: true })
      },
    })
    try {
      const tap = new Tap(`http://127.0.0.1:${upstream.port}`)
      tap.setMasks([{ name: "DEPLOY_KEY", value: key }], { "session-b": ["DEPLOY_KEY"] })
      const send = (session: string) =>
        tap.serve(
          new Request("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "content-type": "application/json", "x-claude-code-session-id": session },
            body: JSON.stringify({
              messages: [{ role: "user", content: `cat .env -> KEY=${key}` }],
            }),
          }),
          "/v1/messages",
        )
      await send("session-a")
      await send("session-b")
      expect(seen[0]).toContain("KEY=⟨secret DEPLOY_KEY⟩")
      expect(seen[0]).not.toContain(key)
      expect(seen[1]).toContain(`KEY=${key}`)
    } finally {
      upstream.stop(true)
    }
  })

  test("the tap takes masks and unmasked sessions with its rules, and refuses them malformed", () => {
    expect(
      rulesOf({
        generation: "g",
        rules: [],
        masks: [{ name: "A", value: "v" }],
        unmasked: { s: ["A"] },
      }),
    ).toEqual({
      generation: "g",
      rules: [],
      masks: [{ name: "A", value: "v" }],
      unmasked: { s: ["A"] },
    })
    expect(rulesOf({ generation: "g", rules: [], masks: [{ name: 1 }] })).toBeUndefined()
    expect(rulesOf({ generation: "g", rules: [], unmasked: { s: [2] } })).toBeUndefined()
    // An older throne hands no masks: none.
    expect(rulesOf({ generation: "g", rules: [] })).toEqual({
      generation: "g",
      rules: [],
      masks: [],
      unmasked: {},
    })
  })
})

describe("the tap's side", () => {
  const rule: TapRule = { host: "api.example.com", header: "Authorization", value: `Bearer ${key}` }

  test("the client's own value of the header is dropped and the rule's set; the hop's headers go", () => {
    const headers = injected(
      new Headers({
        authorization: "Bearer guessed",
        host: "evil.example",
        "proxy-authorization": "x",
        "content-type": "application/json",
      }),
      [rule],
    )
    expect(headers.get("authorization")).toBe(`Bearer ${key}`)
    expect(headers.has("host")).toBe(false)
    expect(headers.has("proxy-authorization")).toBe(false)
    expect(headers.get("content-type")).toBe("application/json")
  })

  test("only rules it can act on are kept, by host in lower case", () => {
    const byHost = rulesByHost([
      { ...rule, host: "API.example.com" },
      { host: "api.anthropic.com", header: "x-api-key", value: "k" },
      { host: "*.example.com", header: "x-api-key", value: "k" },
      { host: "api.example.com", header: "Host", value: "k" },
      { host: "api.example.com", header: "x-split", value: "a\r\nb: c" },
    ])
    expect([...byHost.keys()]).toEqual(["api.example.com"])
    expect(byHost.get("api.example.com")).toHaveLength(1)
    expect(rulesOf({ generation: "g", rules: [rule] })).toEqual({
      generation: "g",
      rules: [rule],
      masks: [],
      unmasked: {},
    })
    expect(rulesOf({ generation: "", rules: [] })).toBeUndefined()
    expect(rulesOf({ generation: "g", rules: [{ host: 1 }] })).toBeUndefined()
  })

  const seen: Array<{ url: string; authorization: string | null; host: string | null }> = []
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      seen.push({
        url: request.url,
        authorization: request.headers.get("authorization"),
        host: request.headers.get("host"),
      })
      return new Response("ok", { status: 201, headers: { "x-up": "1" } })
    },
  })
  afterAll(() => upstream.stop(true))
  beforeEach(() => {
    seen.length = 0
  })

  test("a request goes on to its host with the credential, and the answer comes back as it came", async () => {
    const answer = await forwardInjected(
      new Request("https://api.example.com/v1/things?a=1", {
        method: "POST",
        headers: { authorization: "Bearer guessed", host: "elsewhere.example" },
        body: "{}",
      }),
      "api.example.com",
      [rule],
      `http://127.0.0.1:${upstream.port}`,
    )
    expect(answer.status).toBe(201)
    expect(answer.headers.get("x-up")).toBe("1")
    expect(await answer.text()).toBe("ok")
    expect(seen).toHaveLength(1)
    expect(seen[0]?.authorization).toBe(`Bearer ${key}`)
    expect(new URL(seen[0]!.url).pathname + new URL(seen[0]!.url).search).toBe("/v1/things?a=1")
  })

  test("a rule whose secret could not be read answers why and sends nothing", async () => {
    const answer = await forwardInjected(
      new Request("https://api.example.com/v1"),
      "api.example.com",
      [{ host: "api.example.com", header: "Authorization", error: "op could not read it" }],
      `http://127.0.0.1:${upstream.port}`,
    )
    expect(answer.status).toBe(502)
    expect(await answer.text()).toContain("op could not read it")
    expect(seen).toHaveLength(0)
  })

  test("a session's environment trusts the system's authorities with throne's only while a host is listed", () => {
    const plain = tapEnv({ proxy: "http://127.0.0.1:8380", ca: "/t/trust.pem" })
    expect(plain.NODE_EXTRA_CA_CERTS).toBe("/t/trust.pem")
    expect(plain.SSL_CERT_FILE).toBeUndefined()
    const listed = tapEnv({
      proxy: "http://127.0.0.1:8380",
      ca: "/t/trust.pem",
      bundle: "/t/system-trust.pem",
    })
    expect(listed).toMatchObject({
      HTTPS_PROXY: "http://127.0.0.1:8380",
      SSL_CERT_FILE: "/t/system-trust.pem",
      REQUESTS_CA_BUNDLE: "/t/system-trust.pem",
      CURL_CA_BUNDLE: "/t/system-trust.pem",
    })
  })
})

const hasOpenssl = Bun.which("openssl") !== null
const openssl = (args: Array<string>) =>
  Bun.spawnSync(["openssl", ...args], { stdout: "pipe", stderr: "pipe" })

describe.if(hasOpenssl)("the tap's authorities", () => {
  test("an allow-listed host's authority signs for exactly that host", () => {
    const root = mkdtempSync(join(tmpdir(), "tap-"))
    try {
      const dir = join(root, "hosts", "api.example.com")
      const certs = ensureCertificates(dir, "api.example.com")
      const constraints = openssl(["x509", "-in", certs.ca, "-noout", "-ext", "nameConstraints"])
        .stdout.toString()
        .replace(/\s+/g, " ")
      expect(constraints).toContain("Permitted: DNS:api.example.com")
      expect(constraints).toContain("Excluded: DNS:.api.example.com")
      expect(constraints).not.toContain("anthropic")
      expect(openssl(["verify", "-CAfile", certs.ca, certs.cert]).exitCode).toBe(0)
      // A certificate it signed for a name under the host, or another host, does not verify.
      for (const name of ["sub.api.example.com", "api.other.com"]) {
        const out = join(root, name)
        openssl(
          ["req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"].concat([
            "-keyout",
            `${out}.key`,
            "-out",
            `${out}.csr`,
            "-subj",
            `/CN=${name}`,
          ]),
        )
        writeFileSync(`${out}.ext`, `subjectAltName=DNS:${name}\n`)
        const signed = openssl([
          "x509",
          "-req",
          "-in",
          `${out}.csr`,
          "-CA",
          certs.ca,
          "-CAkey",
          join(dir, "ca.key"),
          "-CAcreateserial",
          "-out",
          `${out}.crt`,
          "-days",
          "1",
          "-extfile",
          `${out}.ext`,
        ])
        expect(signed.exitCode).toBe(0)
        expect(openssl(["verify", "-CAfile", certs.ca, `${out}.crt`]).exitCode).not.toBe(0)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("trust.pem holds api.anthropic.com's authority and each listed host's; the bundle adds the system's", () => {
    const dir = mkdtempSync(join(tmpdir(), "tap-"))
    try {
      const anthropic = ensureCertificates(dir)
      const one = ensureCertificates(hostDir(dir, "api.example.com"), "api.example.com")
      const system = join(dir, "system.pem")
      writeFileSync(system, "-----SYSTEM-----\n")
      const none = writeTrust(dir, [], [system])
      expect(none.bundle).toBeUndefined()
      expect(readFileSync(none.ca, "utf8")).toBe(readFileSync(anthropic.ca, "utf8"))
      const listed = writeTrust(dir, ["api.example.com"], [system])
      const ours = readFileSync(anthropic.ca, "utf8") + readFileSync(one.ca, "utf8")
      expect(readFileSync(listed.ca, "utf8")).toBe(ours)
      expect(readFileSync(listed.bundle!, "utf8")).toBe(`-----SYSTEM-----\n${ours}`)
      // The path agents are given stays the same as hosts come and go.
      expect(listed.ca).toBe(none.ca)
      // The last host gone, the bundle stays for the sessions that name it, throne's part up to date.
      const after = writeTrust(dir, [], [system])
      expect(after.bundle).toBeUndefined()
      expect(readFileSync(join(dir, "system-trust.pem"), "utf8")).toBe(
        `-----SYSTEM-----\n${readFileSync(anthropic.ca, "utf8")}`,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the tap decrypts the hosts its rules name, and a host's authority goes with its last rule", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tap-"))
    const seen: Array<string | null> = []
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        seen.push(request.headers.get("x-api-key"))
        return new Response("ok")
      },
    })
    ensureCertificates(dir)
    const hosts = new NetworkHosts(dir, [], () => `http://127.0.0.1:${upstream.port}`)
    try {
      expect(hosts.portOf("api.example.com")).toBeUndefined()
      hosts.apply("g1", [{ host: "api.example.com", header: "x-api-key", value: key }])
      expect(hosts.hosts()).toEqual(["api.example.com"])
      expect(hosts.generation).toBe("g1")
      const port = hosts.portOf("API.example.com")
      expect(port).toBeNumber()
      const answer = await fetch(`https://127.0.0.1:${port}/v1`, {
        headers: { "x-api-key": "guessed" },
        tls: { rejectUnauthorized: false },
      } as RequestInit)
      expect(await answer.text()).toBe("ok")
      expect(seen).toEqual([key])
      expect(readFileSync(hosts.trust.ca, "utf8")).toContain(
        readFileSync(join(hostDir(dir, "api.example.com"), "ca.crt"), "utf8"),
      )
      hosts.apply("g2", [])
      expect(hosts.portOf("api.example.com")).toBeUndefined()
      expect(existsSync(hostDir(dir, "api.example.com"))).toBe(false)
    } finally {
      hosts.stop()
      upstream.stop(true)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("rules the tap cannot take leave it as it was, no host left half up", () => {
    const dir = mkdtempSync(join(tmpdir(), "tap-"))
    ensureCertificates(dir)
    const hosts = new NetworkHosts(dir, [])
    try {
      hosts.apply("g1", [{ host: "api.example.com", header: "x-api-key", value: key }])
      const kept = hosts.portOf("api.example.com")
      // A file where a host's folder goes: its authority cannot be made.
      writeFileSync(hostDir(dir, "api.broken.com"), "")
      expect(() =>
        hosts.apply("g2", [
          { host: "api.example.com", header: "x-api-key", value: key },
          { host: "api.new.com", header: "x-api-key", value: key },
          { host: "api.broken.com", header: "x-api-key", value: key },
        ]),
      ).toThrow()
      expect(hosts.generation).toBe("g1")
      expect(hosts.hosts()).toEqual(["api.example.com"])
      expect(hosts.portOf("api.example.com")).toBe(kept)
      expect(hosts.portOf("api.new.com")).toBeUndefined()
    } finally {
      hosts.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
