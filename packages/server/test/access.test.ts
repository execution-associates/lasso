import { expect, test } from "bun:test"
import { AccessVerifier } from "../src/access.ts"

const team = "example"
const issuer = `https://${team}.cloudflareaccess.com`
const audience = "aud-1"

const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64url")

async function setup(now = 1_800_000_000_000) {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey)
  let fetches = 0
  let clock = now
  const verifier = new AccessVerifier({
    team,
    audiences: [audience],
    fetchKeys: async () => {
      fetches++
      return { keys: [{ ...jwk, kid: "k1" }] }
    },
    now: () => clock,
  })
  const sign = async (claims: Record<string, unknown>, header: Record<string, unknown> = {}) => {
    const head = b64(JSON.stringify({ alg: "RS256", kid: "k1", ...header }))
    const body = b64(JSON.stringify(claims))
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    )
    return `${head}.${body}.${b64(new Uint8Array(signature))}`
  }
  const good = { iss: issuer, aud: [audience], exp: now / 1000 + 600, email: "a@example.com" }
  return {
    verifier,
    sign,
    good,
    fetches: () => fetches,
    advance: (ms: number) => (clock += ms),
    pair,
  }
}

test("a signed assertion for this team and audience verifies", async () => {
  const { verifier, sign, good } = await setup()
  expect(await verifier.verify(await sign(good))).toEqual({
    email: "a@example.com",
    commonName: "",
  })
})

test("nothing, garbage and an unsigned token do not verify", async () => {
  const { verifier, sign, good } = await setup()
  expect(await verifier.verify(null)).toBeUndefined()
  expect(await verifier.verify("a.b")).toBeUndefined()
  expect(await verifier.verify("not.a.token")).toBeUndefined()
  const [head, body] = (await sign(good)).split(".")
  expect(await verifier.verify(`${head}.${body}.`)).toBeUndefined()
  const none = `${b64(JSON.stringify({ alg: "none", kid: "k1" }))}.${body}.`
  expect(await verifier.verify(none)).toBeUndefined()
})

test("a changed payload, another audience, issuer or an expired token do not verify", async () => {
  const { verifier, sign, good } = await setup()
  const token = await sign(good)
  const [head, , signature] = token.split(".")
  const forged = b64(JSON.stringify({ ...good, email: "evil@example.com" }))
  expect(await verifier.verify(`${head}.${forged}.${signature}`)).toBeUndefined()
  expect(await verifier.verify(await sign({ ...good, aud: ["other"] }))).toBeUndefined()
  expect(
    await verifier.verify(await sign({ ...good, iss: "https://evil.cloudflareaccess.com" })),
  ).toBeUndefined()
  expect(await verifier.verify(await sign({ ...good, exp: good.exp - 3600 }))).toBeUndefined()
  expect(
    await verifier.verify(await sign({ iss: issuer, aud: [audience], exp: good.exp })),
  ).toBeUndefined()
})

test("a token signed by another key does not verify", async () => {
  const { verifier, good } = await setup()
  const other = await setup()
  expect(await verifier.verify(await other.sign(good))).toBeUndefined()
})

test("an email allowlist admits only those people, and never a service token", async () => {
  const { sign, good, pair } = await setup()
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey)
  const strict = new AccessVerifier({
    team,
    audiences: [audience],
    emails: ["A@Example.com"],
    fetchKeys: async () => ({ keys: [{ ...jwk, kid: "k1" }] }),
    now: () => 1_800_000_000_000,
  })
  expect(await strict.verify(await sign(good))).toBeDefined()
  expect(await strict.verify(await sign({ ...good, email: "b@example.com" }))).toBeUndefined()
  const service = { iss: issuer, aud: [audience], exp: good.exp, common_name: "client.access" }
  expect(await strict.verify(await sign(service))).toBeUndefined()
})

test("a named service token is admitted beside the allowlist, and only that one", async () => {
  const { sign, good, pair } = await setup()
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey)
  const strict = new AccessVerifier({
    team,
    audiences: [audience],
    emails: ["a@example.com"],
    serviceTokens: ["verify.access"],
    fetchKeys: async () => ({ keys: [{ ...jwk, kid: "k1" }] }),
    now: () => 1_800_000_000_000,
  })
  const service = (name: string) => ({
    iss: issuer,
    aud: [audience],
    exp: good.exp,
    common_name: name,
  })
  expect(await strict.verify(await sign(service("verify.access")))).toEqual({
    email: "",
    commonName: "verify.access",
  })
  expect(await strict.verify(await sign(service("other.access")))).toBeUndefined()
  expect(await strict.verify(await sign(good))).toBeDefined()
})

test("a list of admins given as a function is read on every request", async () => {
  const { sign, good, pair } = await setup()
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey)
  const admins: Array<string> = []
  const live = new AccessVerifier({
    team,
    audiences: [audience],
    emails: () => admins,
    fetchKeys: async () => ({ keys: [{ ...jwk, kid: "k1" }] }),
    now: () => 1_800_000_000_000,
  })
  // None yet: whoever Access admitted, as without a list.
  expect(await live.verify(await sign({ ...good, email: "b@example.com" }))).toBeDefined()
  admins.push("a@example.com")
  expect(await live.verify(await sign({ ...good, email: "b@example.com" }))).toBeUndefined()
  expect(await live.verify(await sign({ ...good, email: "A@example.com" }))).toBeDefined()
})

test("unknown key ids refetch at most once a minute", async () => {
  const { verifier, sign, good, fetches, advance } = await setup()
  await verifier.verify(await sign(good))
  expect(fetches()).toBe(1)
  for (let index = 0; index < 5; index++) {
    await verifier.verify(await sign(good, { kid: `made-up-${index}` }))
  }
  expect(fetches()).toBe(1)
  advance(61_000)
  await verifier.verify(await sign(good, { kid: "made-up" }))
  expect(fetches()).toBe(2)
})
