// The routes the UI's port calls, as actions: terminals and splits, the
// transcript, sending, interrupting, dialogs, starting agents, appearance,
// usage, projects, machines and skills. Push and Access have files of their own.
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { exampleTheme, type Fleet, type Terminal } from "@throne/protocol"
import { serveAction } from "../src/actions.ts"
import { Drafts } from "../src/drafts.ts"
import { type ApiDeps, throneActions } from "../src/api.ts"
import { Bots, type Core } from "../src/bots.ts"
import { Access } from "../src/cloudflare.ts"
import { ParkedAgents, Seen } from "../src/parked.ts"
import { localFolder } from "../src/folder.ts"
import { Projects } from "../src/projects.ts"
import { frontmatter, listSkills } from "../src/skills.ts"
import type { Db } from "@throne/chat-server/pg"
import { memoryStore } from "../src/store.ts"
import { ThemeStore } from "../src/themes.ts"
import { Transcripts } from "../src/transcript.ts"
import { claudeLimits, Usage } from "../src/usage.ts"

const dirs: Array<string> = []
const dbs: Array<Db> = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-owed-"))
  dirs.push(dir)
  return dir
}

const terminal = (address: string, more: Partial<Terminal> = {}): Terminal => ({
  address,
  name: null,
  title: "",
  cwd: "/p/throne",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels: { "throne.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})

async function world(
  options: {
    usage?: Usage
    drafts?: Drafts
    scan?: (roots: ReadonlyArray<string>) => Promise<Array<{ name: string; path: string }>>
  } = {},
) {
  const db = await memoryStore()
  dbs.push(db)
  const terminals: Array<Terminal> = [terminal("t1"), terminal("box/t2", { cwd: "/r" })]
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const runs: Array<Record<string, unknown>> = []
  let screen = ""
  const fleet = (): Fleet => ({ core: "test", connected: true, terminals })
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    calls.push({ method, params })
    if (method === "terminal.read") return { text: screen } as T
    if (method === "terminal.interrupt") return { outcome: "stopped", key: "esc" } as T
    if (method === "machine.exec") {
      return {
        code: 0,
        stdout: Buffer.from(`/home/u/scratch/${(params.argv as string[])[4]}\n`).toString("base64"),
      } as T
    }
    return { status: "idle", started: true, turn: 1 } as T
  }
  const core: Core = {
    connected: () => true,
    fleet,
    run: async () => ({ address: "t5" }),
    kill: async () => {},
    read: async () => "",
    keys: async () => {},
    mod: async () => null,
    environment: () => undefined,
    resolveOnce: async (reference) => reference,
  }
  const bots = new Bots(db, core, Date.now, 5)
  const projectList = new Projects(
    db,
    options.scan ?? (async (_roots) => [{ name: "throne", path: "/p/throne" }]),
  )
  const deps: ApiDeps = {
    fleet,
    call,
    runProgram: async (params) => {
      runs.push(params)
      return { address: "t9" }
    },
    bots,
    parked: new ParkedAgents(db),
    seen: new Seen(db),
    store: db,
    provision: async () => ({}),
    projects: () => projectList.list(),
    gatewayUrl: "http://127.0.0.1:8390/llm",
    resolve: async (reference) => `resolved(${reference})`,
    terminals: {
      ...(options.drafts && { drafts: options.drafts }),
      transcripts: new Transcripts(call, () => "/home/u"),
      sleep: async () => {},
    },
    settings: {
      usage: options.usage ?? new Usage({ credentials: async () => undefined }),
      projectList,
      access: new Access(
        db,
        { token: undefined, account: undefined, hostname: "", envAdmins: [] },
        () => [],
      ),
      // Never the person's own ~/.config/throne/themes.
      themes: new ThemeStore(join(temp(), "themes")),
    },
  }
  const actions = throneActions(deps)
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://throne.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent),
      actions,
    )
    return { status: answer?.status ?? 404, json: (await answer?.json()) as any }
  }
  return {
    http,
    calls,
    runs,
    terminals,
    db,
    bots,
    setScreen: (text: string) => (screen = text),
  }
}

test("a plain terminal: a login shell or a command, labelled as throne's", async () => {
  const w = await world()
  const shell = await w.http("POST", "terminals", {
    cwd: "/p/throne",
    command: "",
    title: "Shell",
    machine: null,
    parent: null,
  })
  expect(shell).toMatchObject({ status: 200, json: { address: "t9" } })
  expect(w.runs[0]).toEqual({
    labels: { "throne.kind": "terminal", "throne.by": "you", "throne.title": "Shell" },
    cwd: "/p/throne",
    argv: ["bash", "-l"],
    // Leaving the shell removes the terminal.
    rm: true,
  })
  await w.http("POST", "terminals", {
    cwd: "/r",
    command: "htop",
    title: "",
    machine: "box",
    parent: null,
  })
  expect(w.runs[1]).toMatchObject({
    on: "box",
    argv: ["sh", "-c", "htop"],
    // The shell stays when the command ends.
    stay: true,
    rm: true,
    labels: { "throne.command": "htop" },
  })
  expect((await w.http("POST", "terminals", { cwd: "relative" })).status).toBe(400)
  expect((await w.http("POST", "terminals", { machine: "-oProxy" })).status).toBe(400)
})

test("a split runs beside its parent, on its machine, ends with it, and types no notes into it", async () => {
  const w = await world()
  await w.http("POST", "terminals", {
    cwd: "/r",
    command: "",
    title: "",
    machine: "box",
    parent: "box/t2",
  })
  expect(w.runs[0]).toMatchObject({
    on: "box",
    parent: "t2",
    no_notify: true,
    labels: { "throne.parent": "box/t2", "throne.by": "you" },
    argv: [],
  })
  await w.http("POST", "terminals", { cwd: "/p", parent: "t1" })
  expect(w.runs[1]).toMatchObject({ parent: "t1", argv: ["bash", "-l"] })
  expect((await w.http("POST", "terminals", { parent: "t1", machine: "box" })).status).toBe(400)
  expect((await w.http("POST", "terminals", { parent: "t404" })).status).toBe(404)
})

test("Chat submits a transferred draft once without waiting on herdr's stale draft or entering over new text", async () => {
  const drafts = new Drafts()
  const w = await world({ drafts })
  const post = (path: string, body = {}) =>
    drafts.serve(
      new Request("http://localhost", {
        method: "POST",
        headers: { "x-throne-terminal": "t1" },
        body: JSON.stringify(body),
      }),
      `/api/draft/${path}`,
      true,
      () => true,
    )
  const answer = async (text: string, status = "ok") => {
    const job = (await (await post("mine")).json()) as { id: string }
    await post("mine/result", { id: job.id, text, cursor: text.length, status })
    return job
  }
  const clear = post("t1", { expected: "from terminal", text: "", cursor: 0 })
  await answer("")
  await clear
  const send = () => w.http("POST", "terminals/t1/send", { text: "edited in chat", fromChat: true })
  const sent = send()
  expect(await answer("edited in chat")).toMatchObject({ expected: "", text: "edited in chat" })
  expect((await sent).status).toBe(200)
  expect(w.calls).toEqual([
    { method: "terminal.keys", params: { terminal: "t1", keys: ["enter"] } },
  ])
  const conflict = send()
  await answer("other draft", "conflict")
  expect((await conflict).status).toBe(409)
  expect(w.calls).toHaveLength(1)
})

test("send pastes and submits; refused while a dialog is up. Interrupt only while it works", async () => {
  const w = await world()
  expect(await w.http("POST", "terminals/t1/send", { text: "hello" })).toMatchObject({
    status: 200,
    json: { ok: true },
  })
  expect(w.calls.at(-1)).toEqual({
    method: "terminal.send",
    params: { terminal: "t1", text: "hello" },
  })
  expect((await w.http("POST", "terminals/t1/send", { text: " " })).status).toBe(400)
  w.terminals[0] = terminal("t1", {
    status: { state: "blocked", kind: "question", msg: "answer: Q? (A · B)" },
  })
  expect((await w.http("POST", "terminals/t1/send", { text: "hi" })).status).toBe(409)
  expect((await w.http("POST", "terminals/t1/interrupt")).status).toBe(409)
  w.terminals[0] = terminal("t1", { status: { state: "working", kind: null, msg: null } })
  expect(await w.http("POST", "terminals/t1/interrupt")).toMatchObject({
    json: { outcome: "stopped" },
  })
  // The prompt Claude Code puts back in its input is cleared, so the Chat's next message goes alone.
  const cleared = w.calls.at(-1)
  expect(cleared?.method).toBe("terminal.keys")
  expect(cleared?.params.keys).toEqual(Array.from({ length: 64 }, () => "ctrl+u"))
  // A terminal on another machine is one path segment, its slash escaped.
  expect(
    (await w.http("POST", `terminals/${encodeURIComponent("box/t2")}/send`, { text: "x" })).status,
  ).toBe(200)
  expect((await w.http("POST", "terminals/t404/send", { text: "x" })).status).toBe(404)
})

test("the transcript route pages the session's records", async () => {
  const w = await world()
  // No Claude Code record for its process, and no newest log: no session.
  expect((await w.http("GET", "terminals/t1/transcript")).status).toBe(409)
  expect((await w.http("GET", "terminals/t404/transcript")).status).toBe(404)
})

test("Enter or Esc goes to a dialog throne cannot read, only while it is still up", async () => {
  const w = await world()
  const body = { terminal: "t1", key: "enter", expect: "dialog open" }
  // Not blocked: nothing is pressed.
  expect((await w.http("POST", "dialog-key", body)).status).toBe(409)
  // Claude Code's auto mode notice, as herdr-core reports it: no kind, "dialog open".
  w.terminals[0] = terminal("t1", { status: { state: "blocked", kind: null, msg: "dialog open" } })
  expect((await w.http("POST", "dialog-key", { ...body, expect: "other" })).status).toBe(409)
  expect((await w.http("POST", "dialog-key", body)).status).toBe(200)
  expect(w.calls.at(-1)).toEqual({
    method: "terminal.keys",
    params: { terminal: "t1", keys: ["enter"] },
  })
  expect((await w.http("POST", "dialog-key", { ...body, key: "esc" })).status).toBe(200)
  expect(w.calls.at(-1)?.params).toEqual({ terminal: "t1", keys: ["esc"] })
  // Only those two keys.
  expect((await w.http("POST", "dialog-key", { ...body, key: "y" })).status).toBe(400)
  // A permission or a question goes through its own tools: Enter there would answer it unseen.
  for (const kind of ["permission", "question"] as const) {
    w.terminals[0] = terminal("t1", { status: { state: "blocked", kind, msg: null } })
    expect((await w.http("POST", "dialog-key", { ...body, expect: "" })).status).toBe(409)
  }
})

test("a permission is allowed or denied only while that very dialog is on screen", async () => {
  const w = await world()
  const msg = "approve Bash: echo hi > out.txt"
  expect(
    (await w.http("POST", "permission", { terminal: "t1", allow: true, expect: msg })).status,
  ).toBe(409)
  w.terminals[0] = terminal("t1", { status: { state: "blocked", kind: "permission", msg } })
  expect(
    (await w.http("POST", "permission", { terminal: "t1", allow: true, expect: "other" })).status,
  ).toBe(409)
  expect(
    (await w.http("POST", "permission", { terminal: "t1", allow: true, expect: msg })).status,
  ).toBe(200)
  expect(w.calls.at(-1)).toEqual({
    method: "terminal.keys",
    params: { terminal: "t1", keys: ["1"] },
  })
  w.setScreen(" ❯ 1. Yes\n   2. Yes, and always\n   3. No\n")
  await w.http("POST", "permission", { terminal: "t1", allow: false, expect: msg })
  expect(w.calls.at(-1)?.params).toEqual({ terminal: "t1", keys: ["3"] })
  // The trust dialog is trust_folder's.
  w.terminals[0] = terminal("t1", {
    status: { state: "blocked", kind: "permission", msg: "trust this folder" },
  })
  expect(
    (
      await w.http("POST", "permission", {
        terminal: "t1",
        allow: true,
        expect: "trust this folder",
      })
    ).status,
  ).toBe(409)
})

test("a question by its number, in the person's own words, or every question at once", async () => {
  const w = await world()
  const msg = "answer: Which color? (Red · Green · Blue)"
  w.terminals[0] = terminal("t1", { status: { state: "blocked", kind: "question", msg } })
  expect((await w.http("POST", "answer", { terminal: "t1", choice: 2, expect: msg })).status).toBe(
    200,
  )
  expect(w.calls.at(-1)?.params).toEqual({ terminal: "t1", keys: ["2"] })
  expect((await w.http("POST", "answer", { terminal: "t1", choice: 7, expect: msg })).status).toBe(
    400,
  )
  expect(
    (await w.http("POST", "answer", { terminal: "t1", text: "Teal", expect: msg })).status,
  ).toBe(200)
  expect(w.calls.slice(-2).map((one) => one.params)).toEqual([
    { terminal: "t1", keys: ["4"] },
    { terminal: "t1", text: "Teal", force: true },
  ])
  expect(
    (await w.http("POST", "answer", { terminal: "t1", choice: 1, text: "x", expect: msg })).status,
  ).toBe(400)
  expect(
    (await w.http("POST", "answer", { terminal: "t1", choice: 1, expect: "gone" })).status,
  ).toBe(409)

  // Two questions, as the transcript reported them on the status.
  const questions = [
    { header: "Color", text: "Which color?", options: ["Red", "Green", "Blue"], multi: false },
    { header: "Fruits", text: "Which fruits?", options: ["Apple", "Pear"], multi: true },
  ]
  w.terminals[0] = terminal("t1", {
    status: { state: "blocked", kind: "question", msg, questions },
  })
  expect((await w.http("POST", "answer", { terminal: "t1", choice: 1, expect: msg })).status).toBe(
    409,
  )
  const before = w.calls.length
  const answered = await w.http("POST", "answers", {
    terminal: "t1",
    answers: [["Blue"], ["Apple", "Pear"]],
    expect: msg,
  })
  expect(answered.status).toBe(200)
  expect(w.calls.slice(before).map((one) => (one.params.keys as string[])[0])).toEqual([
    "3",
    "1",
    "2",
    "right",
    "1",
  ])
  expect(
    (await w.http("POST", "answers", { terminal: "t1", answers: [["Blue"]], expect: msg })).status,
  ).toBe(400)
})

test("an agent starts with its title, machine, profile, branch, base, in a scratch folder, or with no prompt", async () => {
  const w = await world()
  expect(
    (await w.http("PUT", "profiles/cheap", { name: "cheap", model: "deepseek/v4-flash" })).status,
  ).toBe(200)
  const started = await w.http("POST", "agents", {
    cwd: "/p/throne",
    prompt: "",
    checkout: "none",
    title: "Look around",
    profile: "cheap",
  })
  expect(started).toMatchObject({ status: 200, json: { address: "t9" } })
  expect(w.runs[0]).toMatchObject({
    // A profile on throne's gateway, with a model it translates (gateway-mode.ts).
    argv: ["claude", "--permission-mode", "bypassPermissions"],
    cwd: "/p/throne",
    labels: {
      "throne.kind": "agent",
      "throne.title": "Look around",
      "throne.project": "throne",
      "throne.profile": "cheap",
    },
    env: {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8390/llm",
      ANTHROPIC_MODEL: "deepseek/v4-flash",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek/v4-flash",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek/v4-flash",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek/v4-flash",
      CLAUDE_CODE_SUBAGENT_MODEL: "deepseek/v4-flash",
      ANTHROPIC_AUTH_TOKEN: "throne-gateway",
    },
  })
  await w.http("POST", "agents", {
    cwd: "fix-it-3f",
    prompt: "fix it",
    scratch: true,
    machine: "box",
  })
  expect(w.calls.at(-1)).toMatchObject({ method: "machine.exec", params: { on: "box" } })
  expect(w.runs[1]).toMatchObject({
    on: "box",
    cwd: "/home/u/scratch/fix-it-3f",
    labels: { "throne.project": "scratch" },
  })
  expect((await w.http("POST", "agents", { cwd: "../x", prompt: "", scratch: true })).status).toBe(
    400,
  )
  // A worktree is made here only.
  expect(
    (
      await w.http("POST", "agents", {
        cwd: "/r",
        prompt: "x",
        checkout: "worktree",
        machine: "box",
      })
    ).status,
  ).toBe(400)
  await w.http("POST", "agents", { cwd: "/r", prompt: "x", machine: "box" })
  expect(w.runs[2]).toMatchObject({ on: "box", cwd: "/r", argv: ["claude", "x"] })
  // On no profile: only THRONE_SESSION. An unknown profile, or the gateway from elsewhere, is refused.
  expect(w.runs[2]?.env).toEqual({ THRONE_SESSION: "1" })
  const unknown = await w.http("POST", "agents", { cwd: "/p", prompt: "x", profile: "../x" })
  expect(unknown.status).toBe(400)
  expect(unknown.json.error).toContain("list_profiles")
  const away = await w.http("POST", "agents", {
    cwd: "/r",
    prompt: "x",
    machine: "box",
    profile: "cheap",
  })
  expect(away.status).toBe(400)
  expect(away.json.error).toContain("cannot reach")
  // A branch throne will not hand to git.
  expect(
    (
      await w.http("POST", "agents", {
        cwd: "/p",
        prompt: "x",
        checkout: "worktree",
        branch: "--force",
      })
    ).status,
  ).toBe(400)
})

test("the appearance is kept for every browser, and checked", async () => {
  const w = await world()
  expect((await w.http("GET", "appearance")).json).toEqual({
    appearance: { mode: "system", light: "ocai", dark: "execution-associates", prefs: {} },
    themes: [],
    themesDir: expect.any(String),
    themeProblems: [],
  })
  const appearance = {
    mode: "dark",
    light: "ocai",
    dark: "mine",
    prefs: { mine: { texture: "grain", backdrop: "none", dim: 0.2 } },
  }
  // A theme of the person's own goes to its file; the read serves it from there.
  const themes = [{ ...exampleTheme, id: "mine", name: "Mine", texture: "off" }]
  expect((await w.http("PUT", "appearance", { appearance, themes })).status).toBe(200)
  const read = (await w.http("GET", "appearance")).json
  expect(read.appearance).toEqual(appearance)
  // The file keeps an explicit opt-out of the default grain.
  expect(read.themes).toEqual([{ ...themes[0], file: "mine.json" }])
  expect(
    (await w.http("PUT", "appearance", { appearance: { ...appearance, mode: "loud" }, themes }))
      .status,
  ).toBe(400)
  expect(
    (await w.http("PUT", "appearance", { appearance, themes: [{ id: "a b", name: "x" }] })).status,
  ).toBe(400)
  expect(
    (
      await w.http("PUT", "appearance", {
        appearance,
        themes: [{ id: "bad", name: "Bad", ui: {} }],
      })
    ).status,
  ).toBe(400)
})

test("chat and terminal text ride with the appearance, within their ranges", async () => {
  const w = await world()
  const base = { mode: "system", light: "ocai", dark: "execution-associates", prefs: {} }
  const text = {
    chat: {
      font: "space-grotesk",
      size: 15,
      weight: 480,
      lineHeight: 1.6,
      letterSpacing: 0.01,
      width: 72,
    },
    terminal: {
      font: "theme",
      size: 14,
      weight: 500,
      boldWeight: 700,
      lineHeight: 1.2,
      letterSpacing: 0,
    },
  }
  expect(
    (await w.http("PUT", "appearance", { appearance: { ...base, text }, themes: [] })).status,
  ).toBe(200)
  expect((await w.http("GET", "appearance")).json).toMatchObject({ appearance: { text } })
  for (const bad of [
    { chat: { weight: 950 } },
    { chat: { width: 72.5 } },
    { terminal: { font: "comic-sans" } },
    { terminal: { tabSize: 4 } },
    { colour: {} },
  ]) {
    const answer = await w.http("PUT", "appearance", {
      appearance: { ...base, text: bad },
      themes: [],
    })
    expect(answer.status).toBe(400)
  }
})

test("usage: Claude Code's windows, cached, and the last good reading through a 429", async () => {
  let now = Date.parse("2026-11-28T10:00:00Z")
  const answers: Array<Response> = []
  const seen: Array<Headers> = []
  const usage = new Usage({
    credentials: async () => "sk-ant-oat-test",
    now: () => now,
    fetch: (async (_url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers))
      return answers.shift() ?? new Response("", { status: 500 })
    }) as unknown as typeof fetch,
  })
  answers.push(
    Response.json({
      five_hour: { utilization: 41.6, resets_at: "2026-11-28T12:30:00Z" },
      seven_day: { utilization: "12", resets_at: "2026-12-01T10:00:00Z" },
      limits: [
        {
          kind: "weekly_scoped",
          percent: 7,
          scope: { model: { display_name: "Fable" } },
          resets_at: "2026-12-01T10:00:00Z",
        },
      ],
    }),
  )
  const w = await world({ usage })
  // The machine's own figures move between reads; the providers are what is cached.
  const providers = async (at = w) => (await at.http("GET", "usage")).json.providers
  const { host, ...first } = (await w.http("GET", "usage")).json
  expect(host).toEqual({
    cpu: expect.any(Number),
    ram: expect.any(Number),
    disk: expect.any(Number),
  })
  expect(first.providers[0]).toMatchObject({ name: "Claude Code" })
  expect(
    first.providers[0].limits.map((one: { label: string; percent: number }) => [
      one.label,
      one.percent,
    ]),
  ).toEqual([
    ["5-Hour Block", 42],
    ["7-Day Rolling", 12],
    ["Fable Weekly", 7],
  ])
  expect(first.providers[0].limits[0]).toMatchObject({
    countdown: true,
    elapsedPct: 50,
    resetsAt: "2026-11-28T12:30:00.000Z",
  })
  expect(seen[0]?.get("authorization")).toBe("Bearer sk-ant-oat-test")
  expect(seen[0]?.get("anthropic-beta")).toBe("oauth-2025-04-20")
  await w.http("GET", "usage")
  // A good reading stands for five minutes.
  now += 30_000
  await w.http("GET", "usage")
  expect(seen.length).toBe(1)
  now += 5 * 60_000
  answers.push(new Response("", { status: 429 }))
  expect(await providers()).toEqual(first.providers)
  now += 30_000
  // Cooling down: nobody is asked, the last reading stands.
  expect(await providers()).toEqual(first.providers)
  expect(seen.length).toBe(2)
  // Not signed in: no provider at all.
  expect(await providers(await world())).toEqual([])
  expect(claudeLimits({}, now)).toEqual([])
})

test("projects: the folders looked in are the whole setting, and the repositories come from them", async () => {
  const dir = temp()
  const scanned: Array<ReadonlyArray<string>> = []
  const w = await world({
    scan: async (roots) => {
      scanned.push(roots)
      return roots.map((root) => ({ name: root.split("/").at(-1) ?? root, path: `${root}/repo` }))
    },
  })
  const set = await w.http("PUT", "projects/roots", { roots: [` ${dir}/ `, "", dir, "~/code"] })
  expect(set.json.roots).toEqual([dir, join(homedir(), "code")])
  expect((await w.http("PUT", "projects/roots", { roots: ["relative"] })).status).toBe(400)
  expect((await w.http("PUT", "projects/roots", { roots: ["/a/../b"] })).status).toBe(400)
  expect((await w.http("PUT", "projects/roots", { roots: [dir] })).json.roots).toEqual([dir])
  expect((await w.http("GET", "projects/roots")).json.roots).toEqual([dir])
  expect((await w.http("GET", "projects")).json.projects).toEqual([
    { name: dir.split("/").at(-1), path: `${dir}/repo` },
  ])
})

test("a machine is an ssh target, never an option or a command", async () => {
  const w = await world()
  expect((await w.http("POST", "machines", { target: "-oProxyCommand=x" })).status).toBe(400)
  expect((await w.http("POST", "machines", { target: "a b" })).status).toBe(400)
  expect((await w.http("POST", "machines", { sandbox: "scratch-1" })).status).toBe(400)
})

test("a bot's skills from its folder's SKILL.md frontmatter", async () => {
  const folder = temp()
  const skill = (name: string, text: string) => {
    mkdirSync(join(folder, ".claude", "skills", name), { recursive: true })
    writeFileSync(join(folder, ".claude", "skills", name, "SKILL.md"), text)
  }
  skill("greet", '---\nname: greet\ndescription: "Say hello: warmly"\n---\nBody')
  skill("long", "---\nname: long-one\ndescription: >\n  Folded over\n  two lines.\n---\n")
  skill("bare", "No frontmatter here")
  mkdirSync(join(folder, ".claude", "skills", "empty"), { recursive: true })
  expect(await listSkills(localFolder(folder))).toEqual([
    { name: "bare", description: "" },
    { name: "greet", description: "Say hello: warmly" },
    { name: "long-one", description: "Folded over two lines." },
  ])
  expect(frontmatter("---\ndescription: |\n  a\n  b\n---")).toEqual({ description: "a\nb" })
  const w = await world()
  await w.bots.save({ name: "jess", folder, autostart: false })
  expect((await w.http("GET", "bots/jess/skills")).json.skills.length).toBe(3)
  expect((await w.http("GET", "bots/nobody/skills")).status).toBe(404)
})

test("the UI's state is kept per field: folded sections merge, the order replaces", async () => {
  const w = await world()
  expect((await w.http("GET", "ui-state")).json).toEqual({ folded: {} })
  await w.http("PATCH", "ui-state", { folded: { bots: true, agents: true } })
  const after = await w.http("PATCH", "ui-state", {
    folded: { agents: false },
    agentOrder: "grouped",
  })
  expect(after.json).toEqual({ folded: { bots: true }, agentOrder: "grouped" })
  expect((await w.http("GET", "ui-state")).json).toEqual({
    folded: { bots: true },
    agentOrder: "grouped",
  })
  expect((await w.http("PATCH", "ui-state", { agentOrder: "sideways" })).status).toBe(400)
})

test("each agent's Chat or Terminal is kept by its id, merged per agent, null forgets, the newest 500 kept", async () => {
  const w = await world()
  await w.http("PATCH", "ui-state", { agentView: { a1: "chat", a2: "terminal" } })
  const after = await w.http("PATCH", "ui-state", { agentView: { a2: null, a3: "chat" } })
  expect(after.json.agentView).toEqual({ a1: "chat", a3: "chat" })
  expect((await w.http("PATCH", "ui-state", { agentView: { a1: "sideways" } })).status).toBe(400)
  // Past the limit the least recently set go first; setting one again makes it recent.
  const many = Object.fromEntries(Array.from({ length: 500 }, (_, at) => [`b${at}`, "terminal"]))
  await w.http("PATCH", "ui-state", { agentView: { a1: "terminal" } })
  const capped = (await w.http("PATCH", "ui-state", { agentView: many })).json.agentView
  expect(Object.keys(capped).length).toBe(500)
  expect(capped.a3).toBeUndefined()
  expect(capped.a1).toBeUndefined()
  expect(capped.b499).toBe("terminal")
  expect((await w.http("GET", "ui-state")).json.folded).toEqual({})
})

test("what an agent opens on is kept until changed, and other fields leave it alone", async () => {
  const w = await world()
  expect((await w.http("GET", "ui-state")).json.newAgentView).toBeUndefined()
  expect((await w.http("PATCH", "ui-state", { newAgentView: "chat" })).json.newAgentView).toBe(
    "chat",
  )
  await w.http("PATCH", "ui-state", { folded: { bots: true } })
  expect((await w.http("GET", "ui-state")).json.newAgentView).toBe("chat")
  expect((await w.http("PATCH", "ui-state", { newAgentView: "sideways" })).status).toBe(400)
})

test("the new-agent dialog's draft prompt is kept until cleared, and other fields leave it alone", async () => {
  const w = await world()
  await w.http("PATCH", "ui-state", { draft: "Fix the flaky test\nin chat" })
  await w.http("PATCH", "ui-state", { folded: { bots: true } })
  expect((await w.http("GET", "ui-state")).json.draft).toBe("Fix the flaky test\nin chat")
  expect((await w.http("PATCH", "ui-state", { draft: "" })).json.draft).toBeUndefined()
  await w.http("PATCH", "ui-state", { draft: "again" })
  expect((await w.http("PATCH", "ui-state", { draft: null })).json.draft).toBeUndefined()
  expect((await w.http("PATCH", "ui-state", { draft: "x".repeat(70_000) })).status).toBe(400)
  expect((await w.http("PATCH", "ui-state", { draft: 3 })).status).toBe(400)
})

test("each page's pane is its own: fields merged per page, its share clamped, a null field or entry forgets", async () => {
  const w = await world()
  await w.http("PATCH", "ui-state", {
    panes: {
      a1: {
        orientation: "below",
        size: 0.62,
        tabs: ["files", "t:t3"],
        selected: "t:t3",
        file: { path: "/w/a.md", line: 12 },
      },
    },
  })
  const other = await w.http("PATCH", "ui-state", { panes: { a2: { size: 5 } } })
  expect(other.json.panes).toEqual({
    a1: {
      orientation: "below",
      size: 0.62,
      tabs: ["files", "t:t3"],
      selected: "t:t3",
      file: { path: "/w/a.md", line: 12 },
    },
    a2: { size: 0.8 },
  })
  // One field of one page: the rest of it, and every other page, stays.
  const picked = await w.http("PATCH", "ui-state", {
    panes: { a1: { selected: "files", orientation: null, file: null } },
  })
  expect(picked.json.panes.a1).toEqual({ size: 0.62, tabs: ["files", "t:t3"], selected: "files" })
  // Tabs it does not know are dropped, repeats kept once.
  const tabs = await w.http("PATCH", "ui-state", {
    panes: { "bot:fitty": { tabs: ["files", "sideways", "files", "changes", "t:t9"] } },
  })
  // An older throne's Changes tab is the Files tab.
  expect(tabs.json.panes["bot:fitty"]).toEqual({ tabs: ["files", "t:t9"] })
  // Put away, its tabs kept; shown again, the flag goes.
  const hidden = await w.http("PATCH", "ui-state", { panes: { "bot:fitty": { hidden: true } } })
  expect(hidden.json.panes["bot:fitty"]).toEqual({ tabs: ["files", "t:t9"], hidden: true })
  const shown = await w.http("PATCH", "ui-state", { panes: { "bot:fitty": { hidden: null } } })
  expect(shown.json.panes["bot:fitty"]).toEqual({ tabs: ["files", "t:t9"] })
  const gone = await w.http("PATCH", "ui-state", { panes: { a2: null } })
  expect(Object.keys(gone.json.panes)).toEqual(["a1", "bot:fitty"])
  expect(
    (await w.http("PATCH", "ui-state", { panes: { a1: { orientation: "sideways" } } })).status,
  ).toBe(400)
  const many = Object.fromEntries(Array.from({ length: 500 }, (_, at) => [`b${at}`, { size: 0.5 }]))
  const capped = (await w.http("PATCH", "ui-state", { panes: many })).json.panes
  expect(Object.keys(capped).length).toBe(500)
  expect(capped.a1).toBeUndefined()
})

test("right sidebars kept by an older throne are read as panes (Changes as the Files on what changed), and the next change keeps them so", async () => {
  const w = await world()
  await w.db.run(
    "INSERT INTO kv (key, value) VALUES (?, ?)",
    "ui_state",
    JSON.stringify({
      folded: {},
      sidebar: { width: 420 },
      sidebars: {
        a1: { open: true, tab: "changes" },
        a2: { open: false, file: { path: "/w/b.md", line: 3 } },
        "bot:fitty": { open: true, tab: "threads" },
        a3: { open: false },
      },
    }),
  )
  const read = (await w.http("GET", "ui-state")).json
  expect(read.sidebar).toBeUndefined()
  expect(read.sidebars).toBeUndefined()
  expect(read.panes).toEqual({
    a1: { tabs: ["files"], selected: "files", filesView: "changes" },
    a2: { file: { path: "/w/b.md", line: 3 } },
    "bot:fitty": { tabs: ["files"], selected: "files" },
  })
  await w.http("PATCH", "ui-state", { folded: { bots: true } })
  const kept = JSON.parse(
    (await w.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", "ui_state"))!.value,
  )
  expect(kept.sidebars).toBeUndefined()
  expect(kept.panes.a1).toEqual({ tabs: ["files"], selected: "files", filesView: "changes" })
})
