import { expect, test } from "bun:test"
import {
  gatewayEndpoint,
  migrateProfiles,
  ProfileError,
  profileEnv,
  Profiles,
  validateProfile,
} from "../src/profiles.ts"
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
