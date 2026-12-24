import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { refusedRoute, serverSettingActions, toolsFor } from "../src/api-server-settings.ts"
import {
  pageQuietMs,
  setSettings,
  settingValue,
  settingsView,
  startSettings,
} from "../src/server-settings.ts"
import { memoryStore } from "../src/store.ts"

const production = {
  THRONE_PORT: "8290",
  THRONE_LISTEN_ACCESS: "127.0.0.1:8096",
  THRONE_ACCESS_EMAILS: "me@example.com",
  THRONE_ACCESS_SERVICE_TOKENS: "abc123.access",
  THRONE_HOSTNAMES: "throne.example.com",
  GATE_ADMIN_TOKEN: "old",
}

describe("throne's own settings", () => {
  let db: Db
  afterEach(async () => {
    await db.close()
  })

  test("the environment's come into the database once; the environment is then the database's", async () => {
    db = await memoryStore()
    const env: Record<string, string | undefined> = { ...production }
    const started = await startSettings(db, env)
    expect(started.imported.toSorted()).toEqual(
      ["THRONE_ACCESS_EMAILS", "THRONE_ACCESS_SERVICE_TOKENS", "THRONE_HOSTNAMES"].toSorted(),
    )
    expect(started.unused).toContain("GATE_ADMIN_TOKEN")
    expect(await settingValue(db, "THRONE_ACCESS_EMAILS")).toBe("me@example.com")
    // A secret is in the secrets table, never the settings row.
    const row = await db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key = 'server_settings'",
    )
    expect(row?.value).not.toContain("abc123")
    expect(await settingValue(db, "THRONE_ACCESS_SERVICE_TOKENS")).toBe("abc123.access")
    // The process's own stay; the retired one is gone.
    expect(env.THRONE_PORT).toBe("8290")
    expect(env.GATE_ADMIN_TOKEN).toBeUndefined()
    // A second start with the same lines brings nothing in again.
    expect((await startSettings(db, { ...production })).imported).toEqual([])
  })

  test("a change in Settings stays across a restart, until the environment's line itself changes", async () => {
    db = await memoryStore()
    await startSettings(db, { ...production })
    const env: Record<string, string | undefined> = { ...production }
    await setSettings(db, env, { THRONE_ACCESS_EMAILS: "you@example.com", THRONE_HOSTNAMES: "" })
    // Live: the process's environment has it at once.
    expect(env.THRONE_ACCESS_EMAILS).toBe("you@example.com")
    expect(env.THRONE_HOSTNAMES).toBeUndefined()
    const restarted: Record<string, string | undefined> = { ...production }
    await startSettings(db, restarted)
    expect(restarted.THRONE_ACCESS_EMAILS).toBe("you@example.com")
    expect(restarted.THRONE_HOSTNAMES).toBeUndefined()
    // A release or a person changes the line: that new value comes in.
    const changed = { ...production, THRONE_ACCESS_EMAILS: "them@example.com" }
    expect((await startSettings(db, changed)).imported).toEqual(["THRONE_ACCESS_EMAILS"])
    expect(changed.THRONE_ACCESS_EMAILS).toBe("them@example.com")
  })

  test("what Settings sees has no secret's value, and a wrong value is refused whole", async () => {
    db = await memoryStore()
    const env: Record<string, string | undefined> = { ...production }
    await startSettings(db, env)
    const view = await settingsView(db, env)
    expect(JSON.stringify(view)).not.toContain("abc123")
    expect(view.settings.find((one) => one.name === "THRONE_ACCESS_SERVICE_TOKENS")).toMatchObject({
      set: true,
      kind: "secret",
    })
    expect(view.process).toEqual([
      { name: "THRONE_PORT", value: "8290" },
      { name: "THRONE_LISTEN_ACCESS", value: "127.0.0.1:8096" },
      { name: "THRONE_LISTEN_BOTS", value: "" },
    ])
    await expect(
      setSettings(db, env, { THRONE_PLAN_BRIEF_TIME: "09:00", THRONE_PLAN_UPDATE_TIME: "noon" }),
    ).rejects.toThrow("THRONE_PLAN_UPDATE_TIME")
    expect(await settingValue(db, "THRONE_PLAN_BRIEF_TIME")).toBe("")
    await expect(setSettings(db, env, { THRONE_ASK_PUSH: "maybe" })).rejects.toThrow('"1" or "0"')
    await expect(setSettings(db, env, { THRONE_ACCESS_PORT: "80" })).rejects.toThrow(
      "1024 to 65535",
    )
    await expect(setSettings(db, env, { THRONE_ACCESS_PORT: "0.0.0.0:8096" })).rejects.toThrow(
      "1024 to 65535",
    )
    await expect(setSettings(db, env, { THRONE_PORT: "9000" })).rejects.toThrow(
      "not a setting throne keeps",
    )
  })
})

describe("who may change them", () => {
  let db: Db
  beforeAll(async () => {
    db = await memoryStore()
  })
  afterAll(async () => {
    await db.close()
  })
  const env: Record<string, string | undefined> = {}
  const actions = serverSettingActions({
    view: () => settingsView(db, env),
    set: (change) => setSettings(db, env, change),
    connect: async () => ({}),
  })
  const run = (name: string, input: unknown) =>
    (actions.find((one) => one.name === name)!.run as (input: unknown) => unknown)(input)

  test("the Access settings have an action of their own; the other refuses them", async () => {
    await expect(
      run("set_server_settings", { settings: { THRONE_ACCESS_EMAILS: "x@example.com" } }),
    ).rejects.toThrow("changes only from this machine")
    expect(
      await run("set_access_settings", { settings: { THRONE_ACCESS_EMAILS: "x@example.com" } }),
    ).toMatchObject({
      changed: ["THRONE_ACCESS_EMAILS"],
    })
    await expect(
      run("set_access_settings", { settings: { THRONE_MOD_DIR: "/opt/mod" } }),
    ).rejects.toThrow("not an Access setting")
    expect(
      await run("set_server_settings", { settings: { THRONE_MOD_DIR: "/opt/mod" } }),
    ).toMatchObject({
      changed: ["THRONE_MOD_DIR"],
    })
  })

  test("only the local listener reaches it, as a route or a tool", () => {
    const actions = serverSettingActions({
      view: async () => ({}),
      set: async () => [],
      connect: async () => ({}),
    })
    const refused = (role: "local" | "access" | "bots", method: string, path: string) =>
      refusedRoute(role, method, path, actions)
    expect(refused("local", "PUT", "/api/server-settings/access")).toBeUndefined()
    // However the path is spelled, the router's action is what is refused.
    for (const path of [
      "/api/server-settings/access",
      "/api/server-settings/access/",
      "/api//server-settings//access",
      "/api/server%2Dsettings/access",
      "/api/server-settings/%61ccess",
    ]) {
      expect(refused("access", "PUT", path)).toBe("set_access_settings")
      expect(refused("bots", "PUT", path)).toBe("set_access_settings")
    }
    expect(refused("access", "PUT", "/api/server-settings")).toBeUndefined()
    expect(refused("access", "GET", "/api/server-settings")).toBeUndefined()
    expect(refused("access", "POST", "/api//server%2Dsettings/access/connect")).toBe(
      "connect_access",
    )
    expect(refused("local", "POST", "/api/server-settings/access/connect")).toBeUndefined()
    const tools = [
      { name: "set_access_settings" },
      { name: "connect_access" },
      { name: "set_server_settings" },
    ]
    expect(toolsFor("local", tools).map((one) => one.name)).toEqual([
      "set_access_settings",
      "connect_access",
      "set_server_settings",
    ])
    expect(toolsFor("access", tools).map((one) => one.name)).toEqual(["set_server_settings"])
  })
})

test("page delivery defaults to on with twenty seconds of quiet and settings apply on restart", async () => {
  const db = await memoryStore()
  try {
    const env: Record<string, string | undefined> = {}
    await startSettings(db, env)
    expect(pageQuietMs(env.THRONE_PAGE_QUIET_SECONDS)).toBe(20000)
    expect(
      (await settingsView(db, env)).settings.find((one) => one.name === "THRONE_PAGE_PUSH"),
    ).toMatchObject({ section: "notifications", live: false, kind: "switch", value: "" })
    await expect(setSettings(db, env, { THRONE_PAGE_PUSH: "no" })).rejects.toThrow()
    await expect(setSettings(db, env, { THRONE_PAGE_QUIET_SECONDS: "-1" })).rejects.toThrow()
    await setSettings(db, env, { THRONE_PAGE_PUSH: "0", THRONE_PAGE_QUIET_SECONDS: "7" })
    await startSettings(db, env)
    expect(env.THRONE_PAGE_PUSH).toBe("0")
    expect(pageQuietMs(env.THRONE_PAGE_QUIET_SECONDS)).toBe(7000)
    expect(pageQuietMs("0")).toBe(0)
  } finally {
    await db.close()
  }
})
