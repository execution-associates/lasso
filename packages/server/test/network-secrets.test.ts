import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { Db } from "@lasso/chat-server/pg"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LassoAction } from "../src/actions.ts"
import { networkSecretActions } from "../src/api-network-secrets.ts"
import { refusedRoute, toolsFor } from "../src/api-server-settings.ts"
import { botAccess } from "../src/bot-tools.ts"
import { NetworkSecretsSync, readRules, resolveRules, saveRule } from "../src/network-secrets.ts"
import { memoryStore } from "../src/store.ts"
import { tapEnv } from "../src/tap-client.ts"
import { forwardInjected, injected, rulesByHost, type TapRule } from "../src/tap-inject.ts"
import {
  ensureCertificates,
  hostDir,
  NetworkHosts,
  rulesOf,
  type TapStatus,
  writeTrust,
} from "../src/tap-proxy.ts"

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

const named = (actions: ReadonlyArray<LassoAction>, name: string) => {
  const found = actions.find((one) => one.name === name)
  if (!found) throw new Error(`no ${name}`)
  return (args: Record<string, unknown> = {}) => (found.run as (a: unknown) => unknown)(args)
}

/** A tap that remembers what it was handed. */
const fakeTap = () => {
  let generation: string | null = null
  const pushes: Array<ReadonlyArray<TapRule>> = []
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
      push: async (next: string, rules: ReadonlyArray<TapRule>) => {
        generation = next
        pushes.push(rules)
        return status()
      },
    },
  }
}

describe("rules", () => {
  test("a rule names one exact host and a header, and says where the secret goes", async () => {
    const db = await fresh()
    const refused = async (change: Parameters<typeof saveRule>[1]) =>
      expect(
        await settled(saveRule(db, { header: "Authorization", secret: key, ...change })),
      ).toThrow()
    await refused({ host: "*.example.com" })
    await refused({ host: "https://api.example.com" })
    await refused({ host: "api.example.com:443" })
    await refused({ host: "10.0.0.1" })
    await refused({ host: "localhost" })
    await refused({ host: "api.anthropic.com" })
    await refused({ host: "api.example.com", header: "Host" })
    await refused({ host: "api.example.com", header: "Proxy-Authorization" })
    await refused({ host: "api.example.com", header: "bad header" })
    await refused({ host: "api.example.com", template: "Bearer token" })
    await refused({ host: "api.example.com", secret: "" })
    const rule = await saveRule(db, {
      host: " API.Example.com. ",
      header: "Authorization",
      template: "Bearer {secret}",
      secret: key,
    })
    expect(rule).toMatchObject({ host: "api.example.com", header: "Authorization" })
    // One rule per host and header.
    expect(
      await settled(
        saveRule(db, { host: "api.example.com", header: "authorization", secret: "x" }),
      ),
    ).toThrow("already has a rule")
    // A second header for the same host is its own rule; the template defaults to the secret alone.
    expect(
      await saveRule(db, { host: "api.example.com", header: "x-api-key", secret: "k2" }),
    ).toMatchObject({ template: "{secret}" })
    // A change keeps what it does not give, the secret too.
    await saveRule(db, { id: rule.id, template: "Token {secret}" })
    expect((await readRules(db)).find((one) => one.id === rule.id)).toMatchObject({
      host: "api.example.com",
      template: "Token {secret}",
    })
  })

  test("a secret is kept in the secrets table and never in the rules or any answer", async () => {
    const db = await fresh()
    const { tap } = fakeTap()
    const sync = new NetworkSecretsSync(db, tap)
    const actions = networkSecretActions({
      db,
      view: () => sync.view(),
      tap: async () => ({ up: true, hosts: [] }),
      changed: () => sync.changed(),
    })
    const set = await named(
      actions,
      "set_network_secret",
    )({
      host: "api.example.com",
      header: "Authorization",
      template: "Bearer {secret}",
      secret: key,
    })
    const got = await named(actions, "get_network_secrets")()
    for (const answer of [set, got]) {
      expect(JSON.stringify(answer)).not.toContain(key)
    }
    expect((got as { rules: Array<{ secretSet: boolean }> }).rules[0]?.secretSet).toBe(true)
    const kv = await db.all<{ value: string }>("SELECT value FROM kv")
    expect(JSON.stringify(kv)).not.toContain(key)
    const secrets = await db.all<{ value: string }>("SELECT value FROM secrets")
    expect(secrets.map((one) => one.value)).toEqual([key])
    // Removed, its secret goes with it.
    const id = (got as { rules: Array<{ id: string }> }).rules[0]!.id
    await named(actions, "remove_network_secret")({ id })
    expect(await db.all("SELECT value FROM secrets")).toEqual([])
    expect(await settled((async () => named(actions, "remove_network_secret")({ id }))())).toThrow(
      "no network secret",
    )
  })

  test("each rule's header value is its template with the secret read; one unread says why", async () => {
    const db = await fresh()
    await saveRule(db, {
      host: "api.example.com",
      header: "Authorization",
      template: "Bearer {secret}",
      secret: "op://vault/item/key",
    })
    await saveRule(db, {
      host: "api.other.com",
      header: "x-api-key",
      secret: "env:LASSO_TEST_MISSING",
    })
    const resolve = async (reference: string) => {
      if (reference === "op://vault/item/key") return `${key}\n`
      const { resolveRef } = await import("../src/secrets.ts")
      return resolveRef(reference)
    }
    const { rules, problems } = await resolveRules(db, resolve)
    expect(rules).toEqual([
      { host: "api.example.com", header: "Authorization", value: `Bearer ${key}` },
      { host: "api.other.com", header: "x-api-key", error: "env:LASSO_TEST_MISSING is not set" },
    ])
    expect([...problems.values()]).toEqual(["env:LASSO_TEST_MISSING is not set"])
  })

  test("a key's own $ is kept as it is in the header's value", async () => {
    const db = await fresh()
    await saveRule(db, {
      host: "api.example.com",
      header: "Authorization",
      template: "Bearer {secret}",
      secret: "a$$b$&c$'d",
    })
    const { rules } = await resolveRules(db, async (one) => one)
    expect(rules[0]?.value).toBe("Bearer a$$b$&c$'d")
  })

  test("a rule moved to another host needs its secret again; an empty template keeps the saved one", async () => {
    const db = await fresh()
    const rule = await saveRule(db, {
      host: "api.example.com",
      header: "Authorization",
      template: "Bearer {secret}",
      secret: key,
    })
    expect(await settled(saveRule(db, { id: rule.id, host: "attacker.example.net" }))).toThrow(
      "needs its secret again",
    )
    expect((await readRules(db))[0]?.host).toBe("api.example.com")
    await saveRule(db, { id: rule.id, template: "" })
    expect((await readRules(db))[0]?.template).toBe("Bearer {secret}")
    await saveRule(db, { id: rule.id, host: "api.other.com", secret: "a-new-key" })
    expect((await readRules(db))[0]?.host).toBe("api.other.com")
  })

  test("a read that fails on the hourly refresh keeps the key read before, and is tried again soon", async () => {
    const db = await fresh()
    const fake = fakeTap()
    let clock = 0
    let up = true
    let reads = 0
    const resolve = async (one: string) => {
      reads++
      if (!up) {
        const { SecretError } = await import("../src/secrets.ts")
        throw new SecretError(`1Password could not read ${one}`)
      }
      return key
    }
    const sync = new NetworkSecretsSync(db, fake.tap, resolve, () => clock)
    await saveRule(db, { host: "api.example.com", header: "x-api-key", secret: "op://v/i/f" })
    await sync.tick()
    expect(fake.pushes.at(-1)).toEqual([
      { host: "api.example.com", header: "x-api-key", value: key },
    ])
    up = false
    clock += 3600_000
    await sync.tick()
    // Still the key read before: nothing new to hand over, and the problem is named.
    expect(fake.pushes).toHaveLength(1)
    expect((await sync.view())[0]?.problem).toContain("still using the key read before")
    const before = reads
    clock += 5000
    await sync.tick()
    expect(reads).toBe(before)
    clock += 30_000
    up = true
    await sync.tick()
    expect(reads).toBe(before + 1)
    expect((await sync.view())[0]?.problem).toBeUndefined()
    expect(fake.pushes).toHaveLength(1)
  })

  test("the tap is handed the rules when its generation is not lasso's, and again after a change", async () => {
    const db = await fresh()
    const fake = fakeTap()
    let clock = 0
    // What 1Password holds now: the reference reads as this.
    let rotated: string | undefined
    const sync = new NetworkSecretsSync(
      db,
      fake.tap,
      async (one) => rotated ?? one,
      () => clock,
    )
    await sync.tick()
    expect(fake.pushes).toEqual([[]])
    await sync.tick()
    expect(fake.pushes).toHaveLength(1)
    await saveRule(db, { host: "api.example.com", header: "x-api-key", secret: key })
    await sync.tick()
    expect(fake.pushes.at(-1)).toEqual([
      { host: "api.example.com", header: "x-api-key", value: key },
    ])
    // The tap restarted: it is handed them again, as they were.
    fake.restart()
    await sync.tick()
    expect(fake.pushes).toHaveLength(3)
    // An hour on, the secrets are read again: the same key is not handed over again,
    clock += 3600_000
    await sync.tick()
    expect(fake.pushes).toHaveLength(3)
    // and a rotated one is (a reference follows its secret).
    rotated = "sk-rotated"
    clock += 3600_000
    await sync.tick()
    expect(fake.pushes).toHaveLength(4)
    expect(fake.pushes.at(-1)).toEqual([
      { host: "api.example.com", header: "x-api-key", value: "sk-rotated" },
    ])
  })

  test("changing or removing a rule is the local listener's alone, however its path is spelled", async () => {
    const db = await fresh()
    const actions = networkSecretActions({
      db,
      view: async () => [],
      tap: async () => ({ up: false, hosts: [] }),
      changed: async () => {},
    })
    const refused = (role: "local" | "access" | "bots", method: string, path: string) =>
      refusedRoute(role, method, path, actions)
    for (const path of [
      "/api/network-secrets",
      "/api/network-secrets/",
      "/api//network-secrets",
      "/api/network%2Dsecrets",
      "/api/%6Eetwork-secrets",
    ]) {
      expect(refused("access", "PUT", path)).toBe("set_network_secret")
      expect(refused("bots", "PUT", path)).toBe("set_network_secret")
      expect(refused("local", "PUT", path)).toBeUndefined()
      expect(refused("access", "GET", path)).toBeUndefined()
    }
    for (const path of ["/api/network-secrets/ab12", "/api//network%2Dsecrets//ab12"]) {
      expect(refused("access", "DELETE", path)).toBe("remove_network_secret")
    }
    const tools = ["get_network_secrets", "set_network_secret", "remove_network_secret"].map(
      (name) => ({ name }),
    )
    expect(toolsFor("access", tools).map((one) => one.name)).toEqual(["get_network_secrets"])
    expect(toolsFor("local", tools)).toHaveLength(3)
    for (const one of tools) expect(botAccess[one.name]).toBe("admin")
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
    expect(rulesOf({ generation: "g", rules: [rule] })).toEqual({ generation: "g", rules: [rule] })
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

  test("a session's environment trusts the system's authorities with lasso's only while a host is listed", () => {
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
      // The last host gone, the bundle stays for the sessions that name it, lasso's part up to date.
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
