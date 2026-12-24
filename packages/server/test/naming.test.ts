import { afterAll, afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Fleet, Terminal } from "@throne/protocol"
import { actionTools, serveAction } from "../src/actions.ts"
import { type ApiDeps, throneActions } from "../src/api.ts"
import { Bots, type Core } from "../src/bots.ts"
import { handleRpc } from "./mcp-client.ts"
import {
  claudeAsker,
  cleanTitle,
  conversationOf,
  defaultNaming,
  nameable,
  Namer,
  type NamerDeps,
  trivialCommand,
} from "../src/naming.ts"
import { ParkedAgents, Seen } from "../src/parked.ts"
import { memoryStore } from "../src/store.ts"

// ---- a fake OpenAI-compatible endpoint ------------------------------------------------

process.env.NAMING_TEST_KEY = "sk-naming-test-key"
const asked: Array<{ model: string; text: string }> = []
let reply: () => Response = () =>
  Response.json({
    choices: [{ message: { role: "assistant", content: "Title: Fix the login redirect." } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  })
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (request.method === "GET") {
      return request.headers.get("authorization") === "Bearer sk-naming-test-key"
        ? Response.json({ data: [{ id: "small" }, { id: "large" }] })
        : new Response("no", { status: 401 })
    }
    const body = (await request.json()) as {
      model: string
      messages: Array<{ content: string | Array<{ text?: string }> }>
    }
    const content = body.messages.at(-1)?.content
    asked.push({
      model: body.model,
      text: typeof content === "string" ? content : (content ?? []).map((one) => one.text).join(""),
    })
    return reply()
  },
})

// ---- a fake claude: a script that answers what it was asked on stdin ------------------

const dir = mkdtempSync(join(tmpdir(), "throne-naming-"))
afterAll(() => {
  provider.stop(true)
  rmSync(dir, { recursive: true, force: true })
})
const script = (name: string, body: string): string => {
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}
const fakeClaude = script(
  "claude",
  `printf '%s\\n' "$@" > "${dir}/argv"; cat > "${dir}/stdin"; echo "Here is a name:"; echo '"Tidy the deploy task"'`,
)
const slowClaude = script("slow-claude", "sleep 5; echo late")
const failingClaude = script("failing-claude", "echo 'not logged in' >&2; exit 1")

/** The endpoint as the person enters it: a base URL, a model, a key by its variable's name. */
const fake = () => ({
  baseUrl: `http://127.0.0.1:${provider.port}/v1/`,
  model: "small",
  key: "NAMING_TEST_KEY",
})
/** As it is kept: no trailing slash, the key an env: reference. */
const kept = () => ({
  baseUrl: `http://127.0.0.1:${provider.port}/v1`,
  model: "small",
  key: "env:NAMING_TEST_KEY",
})

const opened: Array<Db> = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  opened.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

const namer = async (more: Partial<NamerDeps> = {}) => {
  const store = await fresh()
  // Only claude, faked: a test never runs a real CLI on this machine.
  return new Namer({
    store,
    askClaude: claudeAsker(fakeClaude, 5_000, "haiku"),
    chain: ["claude"],
    ...more,
  })
}

// ---- pure parts --------------------------------------------------------------------------

test("a model's answer is cleaned into a name", () => {
  expect(cleanTitle("Here's a title:\n**Fix the SSO loop.**", 60)).toBe("Fix the SSO loop")
  expect(cleanTitle('Title: "Port the namer"', 60)).toBe("Port the namer")
  expect(cleanTitle("Login: fix the redirect", 60)).toBe("Login: fix the redirect")
  expect(cleanTitle("one two three four five six seven", 20)).toBe("one two three four")
  expect(cleanTitle("\n\n", 60)).toBe("")
})

test("a trivial command is its own name; a secret never leaves", () => {
  expect(trivialCommand("  git   status ")).toBe("git status")
  expect(trivialCommand("btm")).toBe("btm")
  expect(trivialCommand("bun run dev --port 3000")).toBeUndefined()
  expect(trivialCommand("ls | wc")).toBeUndefined()
  expect(trivialCommand("")).toBeUndefined()
  expect(nameable("tail -f /var/log/syslog | grep error")).toBe(true)
  expect(nameable("curl -H 'Authorization: Bearer x' https://a")).toBe(false)
  expect(nameable("export GITHUB_TOKEN=abc && gh pr list")).toBe(false)
  expect(nameable("  ")).toBe(false)
})

// ---- sources ---------------------------------------------------------------------------

test("the endpoint names first, as an OpenAI-compatible chat completion", async () => {
  const one = await namer()
  await one.save({ ...defaultNaming, llm: fake() })
  asked.length = 0
  const named = await one.nameAgent("Fix the redirect loop after SSO sign-in")
  expect(named).toMatchObject({ title: "Fix the login redirect", source: "model" })
  expect(asked[0]?.model).toBe("small")
  expect(asked[0]?.text).toContain("Fix the redirect loop after SSO sign-in")
  expect(asked[0]?.text).toContain("Do NOT attempt the task")
})

test("after the endpoint, the CLIs are asked in today's throne's order until one answers", async () => {
  const asked: Array<string> = []
  const n = await namer({
    chain: ["claude", "codex", "opencode", "omp", "pi"],
    askClaude: async () => {
      asked.push("claude")
      throw new Error("not logged in")
    },
    askCli: async (cli) => {
      asked.push(cli)
      if (cli === "codex") throw new Error("not installed")
      return "Name from opencode"
    },
  })
  expect(await n.nameAgent("name this")).toMatchObject({
    title: "Name from opencode",
    source: "opencode",
  })
  expect(asked).toEqual(["claude", "codex", "opencode"])
})

test("an endpoint with no model yet is kept as a draft and skipped; an empty key sends none", async () => {
  const n = await namer()
  const saved = await n.save({ ...defaultNaming, llm: { ...kept(), model: "", key: "" } })
  expect(saved.llm).toEqual({ baseUrl: kept().baseUrl, model: "", key: "" })
  expect(await n.nameAgent("make deploy fail when alchemy wants approval")).toMatchObject({
    source: "claude",
  })
  await expect(
    n.save({ ...defaultNaming, llm: { ...kept(), key: "sk-literal key" } }),
  ).rejects.toThrow()
})

test("claude is asked when there is no model, with no tools, no MCP and the instruction on stdin", async () => {
  const named = await (await namer()).nameAgent("make deploy fail when alchemy wants approval")
  expect(named).toMatchObject({ title: "Tidy the deploy task", source: "claude" })
  const argv = readFileSync(join(dir, "argv"), "utf8").split("\n")
  expect(argv.slice(0, 6)).toEqual([
    "-p",
    "--strict-mcp-config",
    "--tools",
    "",
    "--no-session-persistence",
    "--model",
  ])
  expect(argv.join(" ")).not.toContain("alchemy")
  expect(readFileSync(join(dir, "stdin"), "utf8")).toContain(
    "make deploy fail when alchemy wants approval",
  )
})

test("a failing model falls back to claude; with no fallback the failure is the answer", async () => {
  const one = await namer()
  await one.save({ ...defaultNaming, llm: fake() })
  reply = () => Response.json({ error: { message: "overloaded" } }, { status: 503 })
  try {
    expect(await one.nameAgent("anything at all")).toMatchObject({ source: "claude" })
    await one.save({ ...defaultNaming, llm: fake(), fallback: "none" })
    await expect(one.nameAgent("anything at all")).rejects.toThrow(/^model: /)
  } finally {
    reply = () =>
      Response.json({
        choices: [{ message: { role: "assistant", content: "Fix the login redirect" } }],
      })
  }
})

test("claude is cut off after its timeout, and its failure names why", async () => {
  const slow = await namer({ askClaude: claudeAsker(slowClaude, 200) })
  const started = Date.now()
  await expect(slow.nameAgent("x")).rejects.toThrow(/claude: timed out/)
  expect(Date.now() - started).toBeLessThan(3_000)
  const failing = await namer({ askClaude: claudeAsker(failingClaude, 2_000) })
  await expect(failing.nameAgent("x")).rejects.toThrow(/exited 1 \(not logged in\)/)
  await expect((await namer({ askClaude: claudeAsker(null) })).nameAgent("x")).rejects.toThrow(
    /not installed/,
  )
})

// ---- the actions, and naming new terminals -------------------------------------------------

const terminalOf = (address: string, labels: Record<string, string> = {}): Terminal => ({
  address,
  name: null,
  title: "",
  cwd: "/p",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels,
  cols: 80,
  rows: 24,
  createdMs: 0,
})

async function world(naming: Namer) {
  const db = await fresh()
  const terminals: Array<Terminal> = []
  const labelled: Array<Record<string, unknown>> = []
  const runs: Array<Record<string, unknown>> = []
  let next = 1
  const fleet = (): Fleet => ({ core: "test", connected: true, terminals })
  const core = {
    connected: () => true,
    fleet,
    run: async () => ({ address: "t5" }),
  } as unknown as Core
  const deps: ApiDeps = {
    fleet,
    call: async <T>(method: string, params: Record<string, unknown>) => {
      if (method === "terminal.label") labelled.push(params)
      return {} as T
    },
    runProgram: async (params) => {
      runs.push(params)
      const address = `t${next++}`
      terminals.push(terminalOf(address, params.labels as Record<string, string>))
      return { address }
    },
    bots: new Bots(db, core, Date.now, 5),
    parked: new ParkedAgents(db),
    seen: new Seen(db),
    store: db,
    provision: async () => ({}),
    projects: async () => [{ name: "exa/throne", path: "/p/exa/throne" }],
    terminals: {} as ApiDeps["terminals"],
    settings: {} as ApiDeps["settings"],
    naming,
  }
  const actions = throneActions(deps)
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://throne.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean),
      actions,
    )
    // oxlint-disable-next-line typescript/no-explicit-any -- a test reads what it sent back
    return { status: answer?.status ?? 404, json: (await answer?.json()) as any }
  }
  const tools = actionTools(actions)
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const answer = (await handleRpc(
      { id: 1, method: "tools/call", params: { name, arguments: args } },
      tools,
    )) as { result?: { content: Array<{ text: string }>; isError?: boolean } }
    return { text: answer.result?.content[0]?.text ?? "", error: answer.result?.isError === true }
  }
  return { http, tool, labelled, runs, terminals }
}

const titleOf = (run: Record<string, unknown> | undefined): string | undefined =>
  (run?.labels as Record<string, string> | undefined)?.["throne.title"]

/** Lets the background naming finish. */
const settle = async (until: () => boolean) => {
  for (let i = 0; i < 100 && !until(); i++) await Bun.sleep(10)
}

test("GET and PUT /api/naming keep the settings in the database, and never a key itself", async () => {
  const { http, tool } = await world(await namer())
  expect((await http("GET", "naming")).json).toEqual(defaultNaming)
  const saved = { llm: fake(), fallback: "none", agents: false, terminals: true }
  const stored = { ...saved, llm: kept() }
  expect(await http("PUT", "naming", saved)).toEqual({ status: 200, json: stored })
  expect((await http("GET", "naming")).json).toEqual(stored)
  const literal = await http("PUT", "naming", { ...saved, llm: { ...fake(), key: "sk-abc def" } })
  expect(literal.status).toBe(400)
  expect(literal.json.error).toContain("never the key itself")
  const plain = await http("PUT", "naming", {
    ...saved,
    llm: { ...fake(), baseUrl: "http://example.com/v1" },
  })
  expect(plain.status).toBe(400)
  expect((await http("PUT", "naming", { ...saved, fallback: "codex" })).status).toBe(400)
  expect((await tool("get_naming")).text).toContain('"env:NAMING_TEST_KEY"')
})

test("POST /api/naming/models lists the endpoint's models through the key's reference", async () => {
  const { http } = await world(await namer())
  const listed = await http("POST", "naming/models", {
    baseUrl: fake().baseUrl,
    key: "NAMING_TEST_KEY",
  })
  expect(listed).toEqual({ status: 200, json: { models: ["large", "small"] } })
  expect(
    (await http("POST", "naming/models", { baseUrl: fake().baseUrl, key: "sk literal" })).status,
  ).toBe(400)
})

test("POST /api/naming/test names a sample and says which source did", async () => {
  const { http, tool } = await world(await namer())
  const tested = await http("POST", "naming/test", { prompt: "port the naming of agents" })
  expect(tested.status).toBe(200)
  expect(tested.json).toMatchObject({ title: "Tidy the deploy task", source: "claude" })
  expect(typeof tested.json.ms).toBe("number")
  await http("PUT", "naming", { ...defaultNaming, llm: fake() })
  expect((await tool("test_naming", { prompt: "x" })).text).toContain('"source": "model"')
  await http("PUT", "naming", { ...defaultNaming, fallback: "none" })
  const none = await http("POST", "naming/test", { prompt: "x" })
  expect(none.status).toBe(400)
  expect(none.json.error).toContain("no model and no fallback")
})

test("an agent started with no title is named from its prompt in the background; a title is kept", async () => {
  const { http, labelled, runs } = await world(await namer())
  const started = await http("POST", "agents", {
    project: "throne",
    prompt: "make deploy fail",
    checkout: "none",
  })
  expect(started.status).toBe(200)
  // The start answered before the name: the run carried no title.
  expect(titleOf(runs[0])).toBeUndefined()
  await settle(() => labelled.length > 0)
  expect(labelled).toEqual([{ terminal: "t1", labels: { "throne.title": "Tidy the deploy task" } }])

  await http("POST", "agents", {
    project: "throne",
    prompt: "x",
    checkout: "none",
    title: "Mine",
  })
  await http("PUT", "naming", { ...defaultNaming, agents: false })
  await http("POST", "agents", { project: "throne", prompt: "y", checkout: "none" })
  await Bun.sleep(100)
  expect(labelled.length).toBe(1)
})

test("a title given while the name was being asked for is never replaced", async () => {
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const { http, labelled, terminals } = await world(
    await namer({
      askClaude: async () => {
        await gate
        return "Late name"
      },
    }),
  )
  await http("POST", "agents", { project: "throne", prompt: "z", checkout: "none" })
  const one = terminals[0] as Terminal
  terminals[0] = { ...one, labels: { ...one.labels, "throne.title": "Renamed by hand" } }
  release()
  await Bun.sleep(50)
  expect(labelled).toEqual([])
})

test("a terminal: a trivial command names itself at start, another in the background, a secret never", async () => {
  const { http, labelled, runs } = await world(await namer())
  await http("POST", "terminals", { command: "git status", cwd: "/p/exa/throne" })
  expect(titleOf(runs[0])).toBe("git status")

  await http("POST", "terminals", { command: "bun run dev --port 3000", cwd: "/p/exa/throne" })
  await settle(() => labelled.length > 0)
  expect(labelled).toEqual([{ terminal: "t2", labels: { "throne.title": "Tidy the deploy task" } }])
  expect(readFileSync(join(dir, "stdin"), "utf8")).toContain("Folder: throne")

  await http("POST", "terminals", { command: "curl -H 'Authorization: Bearer x' https://a" })
  await http("POST", "terminals", { command: "bun test --watch", title: "Tests" })
  await http("POST", "terminals", {})
  await Bun.sleep(100)
  expect(labelled.length).toBe(1)

  await http("PUT", "naming", { ...defaultNaming, terminals: false })
  await http("POST", "terminals", { command: "htop" })
  expect(titleOf(runs.at(-1))).toBeUndefined()
})

test("an agent at work is named from what was said, not its tool calls or harness notes", () => {
  const text = conversationOf([
    {
      type: "user",
      message: { content: "fix the login redirect <system-reminder>noise</system-reminder>" },
    },
    { type: "user", isMeta: true, message: { content: "Caveat: meta" } },
    {
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Looking at auth.ts" },
          { type: "tool_use", name: "Read", input: { path: "auth.ts" } },
        ],
      },
    },
    { type: "user", message: { content: [{ type: "tool_result", content: "file text" }] } },
    { type: "summary", summary: "ignored" },
  ])
  expect(text).toBe("Person: fix the login redirect\nAgent: Looking at auth.ts")
})

test("a long session keeps its start and its end", () => {
  const records = Array.from({ length: 200 }, (_, at) => ({
    type: "user",
    message: { content: `message ${at} ${"x".repeat(100)}` },
  }))
  const text = conversationOf(records)
  expect(text).toContain("message 0 ")
  expect(text).toContain("message 199 ")
  expect(text).toContain("\n…\n")
  expect(text.length).toBeLessThan(4100)
})
