import { describe, expect, test } from "bun:test"
import { refusedRoute, serverSettingActions, toolsFor } from "../src/api-server-settings.ts"
import {
  pageQuietMs,
  setSettings,
  settingValue,
  settingsView,
  startSettings,
} from "../src/server-settings.ts"
import { openStore } from "../src/store.ts"

const production = {
  LASSO_PORT: "8290",
  LASSO_LISTEN_ACCESS: "127.0.0.1:8096",
  LASSO_ACCESS_EMAILS: "me@example.com",
  LASSO_ACCESS_SERVICE_TOKENS: "abc123.access",
  LASSO_HOSTNAMES: "lasso.example.com",
  GATE_ADMIN_TOKEN: "old",
}

describe("lasso's own settings", () => {
  test("the environment's come into lasso.db once; the environment is then the database's", () => {
    const db = openStore(":memory:")
    const env: Record<string, string | undefined> = { ...production }
    const started = startSettings(db, env)
    expect(started.imported.toSorted()).toEqual(
      ["LASSO_ACCESS_EMAILS", "LASSO_ACCESS_SERVICE_TOKENS", "LASSO_HOSTNAMES"].toSorted(),
    )
    expect(started.unused).toContain("GATE_ADMIN_TOKEN")
    expect(settingValue(db, "LASSO_ACCESS_EMAILS")).toBe("me@example.com")
    // A secret is in the secrets table, never the settings row.
    const row = db
      .query<{ value: string }, []>("SELECT value FROM kv WHERE key = 'server_settings'")
      .get()
    expect(row?.value).not.toContain("abc123")
    expect(settingValue(db, "LASSO_ACCESS_SERVICE_TOKENS")).toBe("abc123.access")
    // The process's own stay; the retired one is gone.
    expect(env.LASSO_PORT).toBe("8290")
    expect(env.GATE_ADMIN_TOKEN).toBeUndefined()
    // A second start with the same lines brings nothing in again.
    expect(startSettings(db, { ...production }).imported).toEqual([])
  })

  test("a change in Settings stays across a restart, until the environment's line itself changes", () => {
    const db = openStore(":memory:")
    startSettings(db, { ...production })
    const env: Record<string, string | undefined> = { ...production }
    setSettings(db, env, { LASSO_ACCESS_EMAILS: "you@example.com", LASSO_HOSTNAMES: "" })
    // Live: the process's environment has it at once.
    expect(env.LASSO_ACCESS_EMAILS).toBe("you@example.com")
    expect(env.LASSO_HOSTNAMES).toBeUndefined()
    const restarted: Record<string, string | undefined> = { ...production }
    startSettings(db, restarted)
    expect(restarted.LASSO_ACCESS_EMAILS).toBe("you@example.com")
    expect(restarted.LASSO_HOSTNAMES).toBeUndefined()
    // A release or a person changes the line: that new value comes in.
    const changed = { ...production, LASSO_ACCESS_EMAILS: "them@example.com" }
    expect(startSettings(db, changed).imported).toEqual(["LASSO_ACCESS_EMAILS"])
    expect(changed.LASSO_ACCESS_EMAILS).toBe("them@example.com")
  })

  test("what Settings sees has no secret's value, and a wrong value is refused whole", () => {
    const db = openStore(":memory:")
    const env: Record<string, string | undefined> = { ...production }
    startSettings(db, env)
    const view = settingsView(db, env)
    expect(JSON.stringify(view)).not.toContain("abc123")
    expect(view.settings.find((one) => one.name === "LASSO_ACCESS_SERVICE_TOKENS")).toMatchObject({
      set: true,
      kind: "secret",
    })
    expect(view.process).toEqual([
      { name: "LASSO_PORT", value: "8290" },
      { name: "LASSO_LISTEN_ACCESS", value: "127.0.0.1:8096" },
      { name: "LASSO_LISTEN_BOTS", value: "" },
    ])
    expect(() =>
      setSettings(db, env, { LASSO_BROWSER_CPU: "300%", LASSO_BROWSER_MEM: "lots" }),
    ).toThrow("LASSO_BROWSER_MEM")
    expect(settingValue(db, "LASSO_BROWSER_CPU")).toBe("")
    expect(() => setSettings(db, env, { LASSO_ASK_PUSH: "maybe" })).toThrow('"1" or "0"')
    expect(() => setSettings(db, env, { LASSO_ACCESS_PORT: "80" })).toThrow("1024 to 65535")
    expect(() => setSettings(db, env, { LASSO_ACCESS_PORT: "0.0.0.0:8096" })).toThrow(
      "1024 to 65535",
    )
    expect(() => setSettings(db, env, { LASSO_PORT: "9000" })).toThrow("not a setting lasso keeps")
  })
})

describe("who may change them", () => {
  const db = openStore(":memory:")
  const env: Record<string, string | undefined> = {}
  const actions = serverSettingActions({
    view: () => settingsView(db, env),
    set: (change) => setSettings(db, env, change),
    connect: async () => ({}),
  })
  const run = (name: string, input: unknown) =>
    (actions.find((one) => one.name === name)!.run as (input: unknown) => unknown)(input)

  test("the Access settings have an action of their own; the other refuses them", () => {
    expect(() =>
      run("set_server_settings", { settings: { LASSO_ACCESS_EMAILS: "x@example.com" } }),
    ).toThrow("changes only from this machine")
    expect(
      run("set_access_settings", { settings: { LASSO_ACCESS_EMAILS: "x@example.com" } }),
    ).toMatchObject({
      changed: ["LASSO_ACCESS_EMAILS"],
    })
    expect(() =>
      run("set_access_settings", { settings: { LASSO_CHROME: "/usr/bin/chromium" } }),
    ).toThrow("not an Access setting")
    expect(
      run("set_server_settings", { settings: { LASSO_CHROME: "/usr/bin/chromium" } }),
    ).toMatchObject({
      changed: ["LASSO_CHROME"],
    })
  })

  test("only the local listener reaches it, as a route or a tool", () => {
    const actions = serverSettingActions({
      view: () => ({}),
      set: () => [],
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

test("page delivery defaults to on with twenty seconds of quiet and settings apply on restart", () => {
  const db = openStore(":memory:")
  const env: Record<string, string | undefined> = {}
  startSettings(db, env)
  expect(pageQuietMs(env.LASSO_PAGE_QUIET_SECONDS)).toBe(20000)
  expect(
    settingsView(db, env).settings.find((one) => one.name === "LASSO_PAGE_PUSH"),
  ).toMatchObject({ section: "notifications", live: false, kind: "switch", value: "" })
  expect(() => setSettings(db, env, { LASSO_PAGE_PUSH: "no" })).toThrow()
  expect(() => setSettings(db, env, { LASSO_PAGE_QUIET_SECONDS: "-1" })).toThrow()
  setSettings(db, env, { LASSO_PAGE_PUSH: "0", LASSO_PAGE_QUIET_SECONDS: "7" })
  startSettings(db, env)
  expect(env.LASSO_PAGE_PUSH).toBe("0")
  expect(pageQuietMs(env.LASSO_PAGE_QUIET_SECONDS)).toBe(7000)
  expect(pageQuietMs("0")).toBe(0)
})
