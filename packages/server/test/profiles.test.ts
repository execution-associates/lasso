import { expect, test } from "bun:test"
import type { Database } from "bun:sqlite"
import { saveProviders } from "../src/llm/providers.ts"
import {
  gatewayEndpoint,
  migrateProfiles,
  ProfileError,
  profileEnv,
  profileTokenSecret,
  Profiles,
  validateProfile,
} from "../src/profiles.ts"
import { readSecret } from "../src/secrets.ts"
import { openStore } from "../src/store.ts"

const gateway = "http://127.0.0.1:8390/llm"
const resolve = async (reference: string) => `resolved(${reference})`

test("a profile is kept whole, its empty fields empty, and replaced by name", () => {
  const profiles = new Profiles(openStore(":memory:"))
  expect(profiles.list()).toEqual([])
  const cyber = profiles.set({
    name: "cyber",
    model: "refuseless/deepseek-v4.1-flash-abliterated",
    opus: "refuseless/glm-5.3-abliterated",
  })
  expect(cyber).toEqual({
    name: "cyber",
    baseUrl: gatewayEndpoint,
    model: "refuseless/deepseek-v4.1-flash-abliterated",
    opus: "refuseless/glm-5.3-abliterated",
    sonnet: "",
    haiku: "",
    subagent: "",
    authToken: "",
    env: {},
  })
  profiles.set({ ...cyber, haiku: "refuseless/glm-5.3-flash-abliterated" })
  expect(profiles.list().map((one) => one.haiku)).toEqual(["refuseless/glm-5.3-flash-abliterated"])
  expect(profiles.delete("cyber")).toBe(true)
  expect(profiles.delete("cyber")).toBe(false)
})

const bad = (input: Record<string, unknown>) => () =>
  validateProfile({ name: "p", model: "a/b", ...input })

test("names, endpoints, model ids, a token that is not a reference and managed variables are refused", () => {
  expect(bad({ name: "two words" })).toThrow(ProfileError)
  expect(bad({ baseUrl: "ftp://x" })).toThrow(ProfileError)
  expect(bad({ opus: "two words" })).toThrow(ProfileError)
  expect(bad({ authToken: "sk-plain-secret" })).toThrow(ProfileError)
  expect(bad({ env: { ANTHROPIC_MODEL: "x" } })).toThrow(ProfileError)
  expect(bad({ env: { "not a name": "x" } })).toThrow(ProfileError)
  // The gateway serves <provider>/<model> ids only, so a profile on it names its model.
  expect(bad({ model: "" })).toThrow(ProfileError)
  expect(validateProfile({ name: "remap", baseUrl: "", opus: "claude-sonnet-5-5" }).baseUrl).toBe(
    "",
  )
})

test("on the gateway: every empty slot takes the model, and a placeholder token keeps the login home", async () => {
  const profile = validateProfile({
    name: "cyber",
    model: "refuseless/deepseek-v4.1-flash-abliterated",
    opus: "refuseless/glm-5.3-abliterated",
    env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8192" },
  })
  expect(await profileEnv(profile, { gateway, resolve })).toEqual({
    ANTHROPIC_BASE_URL: gateway,
    ANTHROPIC_MODEL: "refuseless/deepseek-v4.1-flash-abliterated",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "refuseless/glm-5.3-abliterated",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "refuseless/deepseek-v4.1-flash-abliterated",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "refuseless/deepseek-v4.1-flash-abliterated",
    CLAUDE_CODE_SUBAGENT_MODEL: "refuseless/deepseek-v4.1-flash-abliterated",
    ANTHROPIC_AUTH_TOKEN: "lasso-gateway",
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8192",
  })
  // Where the gateway is not reached, the launch is refused, not sent to Anthropic.
  await expect(profileEnv(profile, { gateway: undefined, resolve })).rejects.toThrow("cannot reach")
})

test("the gateway window respects profile overrides and leaves mixed profiles alone", async () => {
  const db = openStore(":memory:")
  saveProviders(db, [
    {
      name: "local",
      baseUrl: "http://127.0.0.1:11434/v1",
      api: "openai-chat",
      key: "env:LOCAL_KEY",
      models: [
        { id: "large", contextWindow: 400_000 },
        { id: "small", contextWindow: 128_000 },
      ],
    },
  ])
  const options = { gateway, resolve, db }
  const profile = validateProfile({ name: "local", model: "local/large" })
  expect((await profileEnv(profile, options)).CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe("400000")
  const mixed = await profileEnv({ ...profile, opus: "local/small" }, options)
  expect(mixed.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBeUndefined()
  const env = { CLAUDE_CODE_MAX_CONTEXT_TOKENS: "150000" }
  expect(await profileEnv({ ...profile, env }, options)).toMatchObject(env)
})

test("Claude Code's own endpoint sets only what is given; another endpoint takes its token's reference", async () => {
  const remap = validateProfile({ name: "remap", baseUrl: "", opus: "claude-sonnet-5-5" })
  expect(await profileEnv(remap, { gateway: undefined, resolve })).toEqual({
    ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-sonnet-5-5",
  })
  const elsewhere = validateProfile({
    name: "proxy",
    baseUrl: "https://llm.example.com",
    model: "big",
    authToken: "op://vault/llm/token",
  })
  expect(await profileEnv(elsewhere, { gateway: undefined, resolve })).toEqual({
    ANTHROPIC_BASE_URL: "https://llm.example.com",
    ANTHROPIC_MODEL: "big",
    ANTHROPIC_AUTH_TOKEN: "resolved(op://vault/llm/token)",
  })
})

test("an older models.json's profiles move once; an empty default is dropped, and who named a lost one names none", () => {
  const db = openStore(":memory:")
  db.query(
    "INSERT INTO bots (name, folder, profile, created_ms) VALUES ('a', '/a', 'default', 0), ('b', '/b', 'cheap', 0)",
  ).run()
  db.query("INSERT INTO kv (key, value) VALUES ('agent_defaults', ?)").run(
    JSON.stringify({ kind: "git", profile: "default", projects: {} }),
  )
  const file = {
    profiles: {
      default: { session: [], subagent: [], fast: [] },
      cheap: { session: ["deepseek/v4-flash", "kimi/k2"], subagent: [], fast: ["kimi/k2"] },
      claudes: { session: ["claude-opus-5-5"], subagent: ["claude-sonnet-5-5"], fast: [] },
    },
    active: "default",
  }
  expect(migrateProfiles(db, file)).toEqual(["cheap", "claudes"])
  const profiles = new Profiles(db)
  expect(profiles.get("cheap")).toMatchObject({
    baseUrl: gatewayEndpoint,
    model: "deepseek/v4-flash",
    haiku: "kimi/k2",
  })
  expect(profiles.get("claudes")).toMatchObject({
    baseUrl: "",
    model: "claude-opus-5-5",
    subagent: "claude-sonnet-5-5",
  })
  expect(profiles.get("default")).toBeUndefined()
  const named = db
    .query<{ name: string; profile: string | null }, []>(
      "SELECT name, profile FROM bots ORDER BY name",
    )
    .all()
  expect(named).toEqual([
    { name: "a", profile: null },
    { name: "b", profile: "cheap" },
  ])
  const defaults = db
    .query<{ value: string }, []>("SELECT value FROM kv WHERE key = 'agent_defaults'")
    .get()
  expect(JSON.parse(defaults?.value ?? "{}")).toEqual({ kind: "git", projects: {} })
  // Once: a second start leaves what the person made since alone.
  profiles.delete("cheap")
  expect(migrateProfiles(db, file)).toEqual([])
  expect(profiles.get("cheap")).toBeUndefined()
})

const direct = {
  name: "direct",
  baseUrl: "https://llm.example.com",
  model: "big",
  authTokenValue: "sk-live-secret",
}
const kvOf = (db: Database): string =>
  db.query<{ value: string }, []>("SELECT value FROM kv WHERE key = 'profiles'").get()?.value ?? ""

test("a token typed in is kept in the secrets table, never in the profile or its kv entry", async () => {
  const db = openStore(":memory:")
  const profiles = new Profiles(db)
  const made = profiles.set(direct)
  expect(made).toEqual({
    name: "direct",
    baseUrl: "https://llm.example.com",
    model: "big",
    opus: "",
    sonnet: "",
    haiku: "",
    subagent: "",
    authToken: "",
    authTokenSet: true,
    env: {},
  })
  expect(readSecret(db, profileTokenSecret("direct"))).toBe("sk-live-secret")
  expect(kvOf(db)).not.toContain("sk-live-secret")
  expect(profiles.list()).toEqual([made])
  // Its sessions get it; a place without lasso.db cannot, and says so.
  expect(await profileEnv(profiles.get("direct")!, { gateway: undefined, resolve, db })).toEqual({
    ANTHROPIC_BASE_URL: "https://llm.example.com",
    ANTHROPIC_MODEL: "big",
    ANTHROPIC_AUTH_TOKEN: "sk-live-secret",
  })
  await expect(
    profileEnv(profiles.get("direct")!, { gateway: undefined, resolve }),
  ).rejects.toThrow("cannot read")
  expect(kvOf(db)).not.toContain("authTokenSet")
})

test("omitting both token fields keeps the credential; an empty token clears it", () => {
  const db = openStore(":memory:")
  const profiles = new Profiles(db)
  profiles.set(direct)
  profiles.set({ name: "direct", baseUrl: direct.baseUrl, model: "bigger" })
  expect(profiles.get("direct")).toMatchObject({ model: "bigger", authTokenSet: true })
  expect(readSecret(db, profileTokenSecret("direct"))).toBe("sk-live-secret")
  profiles.set({ name: "direct", baseUrl: direct.baseUrl, model: "bigger", authTokenValue: "" })
  expect(profiles.get("direct")?.authTokenSet).toBeUndefined()
  expect(readSecret(db, profileTokenSecret("direct"))).toBeUndefined()
  // A reference survives an edit too, and authToken "" clears it.
  profiles.set({ name: "ref", baseUrl: direct.baseUrl, model: "m", authToken: "env:LLM_KEY" })
  profiles.set({ name: "ref", baseUrl: direct.baseUrl, model: "m2" })
  expect(profiles.get("ref")?.authToken).toBe("env:LLM_KEY")
  profiles.set({ name: "ref", baseUrl: direct.baseUrl, model: "m2", authToken: "" })
  expect(profiles.get("ref")?.authToken).toBe("")
})

test("a value replaced by a reference leaves no secret, a reference replaced by a value does, and a delete takes it", () => {
  const db = openStore(":memory:")
  const profiles = new Profiles(db)
  profiles.set(direct)
  profiles.set({
    name: "direct",
    baseUrl: direct.baseUrl,
    model: "big",
    authToken: "op://vault/llm/token",
  })
  expect(readSecret(db, profileTokenSecret("direct"))).toBeUndefined()
  expect(profiles.get("direct")).toMatchObject({ authToken: "op://vault/llm/token" })
  expect(profiles.get("direct")?.authTokenSet).toBeUndefined()
  profiles.set({
    name: "direct",
    baseUrl: direct.baseUrl,
    model: "big",
    authTokenValue: "sk-next-secret",
  })
  expect(profiles.get("direct")?.authToken).toBe("")
  expect(readSecret(db, profileTokenSecret("direct"))).toBe("sk-next-secret")
  expect(profiles.delete("direct")).toBe(true)
  expect(readSecret(db, profileTokenSecret("direct"))).toBeUndefined()
})

test("a changed endpoint with no token given is refused, and the old token stays put", () => {
  const db = openStore(":memory:")
  const profiles = new Profiles(db)
  profiles.set(direct)
  const moved = () =>
    profiles.set({ name: "direct", baseUrl: "https://elsewhere.example", model: "big" })
  expect(moved).toThrow(ProfileError)
  expect(moved).toThrow("endpoint changed")
  expect(moved).not.toThrow("sk-live-secret")
  expect(profiles.get("direct")?.baseUrl).toBe("https://llm.example.com")
  expect(readSecret(db, profileTokenSecret("direct"))).toBe("sk-live-secret")
  // Given again, it goes where it is said to go; a reference is held to the same rule.
  profiles.set({
    name: "direct",
    baseUrl: "https://elsewhere.example",
    model: "big",
    authTokenValue: "sk-new",
  })
  expect(readSecret(db, profileTokenSecret("direct"))).toBe("sk-new")
  profiles.set({ name: "ref", baseUrl: "https://one.example", model: "m", authToken: "env:KEY" })
  expect(() => profiles.set({ name: "ref", baseUrl: "https://two.example", model: "m" })).toThrow(
    "endpoint changed",
  )
})

test("a token named twice, or a value with spaces in it, is refused before anything is kept", () => {
  const db = openStore(":memory:")
  const profiles = new Profiles(db)
  expect(() => profiles.set({ ...direct, authToken: "env:KEY" })).toThrow("not both")
  expect(() => profiles.set({ ...direct, authTokenValue: "two words" })).toThrow("no spaces")
  expect(profiles.list()).toEqual([])
  expect(readSecret(db, profileTokenSecret("direct"))).toBeUndefined()
})
