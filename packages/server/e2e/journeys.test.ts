import { beforeAll, describe, test } from "bun:test"
import { resolve } from "node:path"
import { buildThrone, journey } from "./system.ts"
import { run as restart } from "./restart.ts"
import { run as claudeView } from "./claude-view.ts"
import { run as docs } from "./docs.ts"
import { run as agent } from "./agent.ts"
import { run as bot } from "./bot.ts"
import { run as library } from "./library.ts"
import { run as pins } from "./pins.ts"
import { run as jobs } from "./jobs.ts"
import { run as log } from "./log.ts"
import { run as mcpEvents } from "./mcp-events.ts"
import { run as plan } from "./plan.ts"
import { run as push } from "./push.ts"
import { run as formerName } from "./former-name.ts"

describe("Throne through Chrome and its public listeners", () => {
  beforeAll(async () => {
    // Build once, outside the individual journey deadlines. Never serve a
    // developer's existing dist or depend on a running dev server.
    await buildThrone()
    await Bun.$`bunx vite build --outDir ../../.dev/e2e/ui --emptyOutDir --logLevel error`.cwd(
      resolve(import.meta.dir, "../../ui"),
    )
  }, 180_000)

  test(
    "settings and a live terminal survive a server restart",
    () => journey("restart", restart),
    // The first journey, so it runs while every other job still does.
    180_000,
  )
  test(
    "an install from before throne had its name keeps its state, agents, asks, jobs and pages",
    () => journey("former-name", formerName),
    90_000,
  )
  test(
    "throne's page inside Claude answers an ask, chats, types in a terminal and edits a Doc over the connector",
    () => journey("claude-view", claudeView),
    120_000,
  )
  test("two editors share a document and reload it", () => journey("docs", docs), 90_000)
  test(
    "MCP Events resume after a crash and wake an agent and a bot",
    () => journey("events", mcpEvents),
    200_000,
  )
  test(
    "calls through the gateway are kept in the log, found, and kept out by its settings",
    () => journey("log", log),
    90_000,
  )
  test(
    "a webhook reaches a bot across a crash, a Claude project and a Duet channel, and an MCP event an agent, each once",
    () => journey("push", push),
    240_000,
  )
  test(
    "Library search, layout, rename, archive, history and deletion",
    () => journey("library", library),
    90_000,
  )
  test(
    "an agent receives its Inbox answer and resumes the same conversation",
    () => journey("agent", agent),
    120_000,
  )
  test(
    "a bot takes its chat as typed lines, remembers the conversation after restart, keeps it when moved to omp, and its jobs fire from Jobs",
    () => journey("bot", bot),
    360_000,
  )
  test(
    "pinned bots keep their order, and agents move under bots and agents",
    () => journey("pins", pins),
    90_000,
  )
  test(
    "a job's run shows its log coloured, and a restart neither fails a run nor loses its retry",
    () => journey("jobs", jobs),
    120_000,
  )
  test(
    "Only you scrolls past eight rows, while a short list leaves Now's page scroll alone",
    () => journey("plan", plan),
    90_000,
  )
})
