// Shows what moving each bot from the current lasso to the next one would
// change, and changes nothing. It reads the current lasso's API and each
// bot's folder: names only, never a secret's value.
//
//   bun scripts/migrate-bots.ts            # every bot
//   bun scripts/migrate-bots.ts jessica    # one
import { readFile } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { join } from "node:path"

const current = process.env.LASSO_CURRENT_URL ?? "http://127.0.0.1:8090"
// Bots that keep running on this machine; every other bot gets its own sandbox.
const onHost = new Set(["jessica", "stub", "clem", "ledger", "exa"])
// What the current lasso put in a bot's MCP file for itself.
const lassoOwn = new Set(["lasso", "lasso-channel"])

interface OldBot {
  name: string
  dir_path?: string
  dir?: string
  runtime?: string
  model?: string
  live_model?: string
  host?: string
  keep_running?: boolean
  strict_mcp?: boolean
  extra_args?: Array<string>
  state?: string
}
interface OldJob {
  name?: string
  cron?: string
  timezone?: string
  once_at?: string
  command?: string
  webhook_path?: string
  enabled?: boolean
}

const get = async <T>(path: string): Promise<T> => {
  const answer = await fetch(`${current}${path}`)
  if (!answer.ok) throw new Error(`${path}: ${answer.status}`)
  return (await answer.json()) as T
}

const text = async (path: string): Promise<string> => readFile(path, "utf8").catch(() => "")

async function plan(bot: OldBot) {
  const folder = (bot.dir_path ?? bot.dir ?? "").replace(/^~/, homedir())
  const mcpFile = JSON.parse((await text(join(folder, ".lasso", "mcp.json"))) || "{}") as {
    mcpServers?: Record<string, { command?: string; type?: string; url?: string }>
  }
  const servers = Object.keys(mcpFile.mcpServers ?? {})
  const task = await text(join(folder, ".mise", "tasks", "bot"))
  const secrets = (/#MISE secrets=(\[.*\])/.exec(task)?.[1] ?? "[]").replace(/'/g, '"')
  const names = (JSON.parse(secrets) as Array<string>).filter(
    // The model endpoint is the mod's to set now, not the bot's environment.
    (name) => !/^ANTHROPIC_(AUTH_TOKEN|BASE_URL|MODEL)$/.test(name),
  )
  const jobs = await get<Array<OldJob> | { jobs: Array<OldJob> }>(
    `/api/bots/${encodeURIComponent(bot.name)}/jobs`,
  ).catch(() => [])
  const jobList = Array.isArray(jobs) ? jobs : jobs.jobs
  const sandbox = !onHost.has(bot.name)
  const model = bot.model ?? bot.live_model ?? null
  const gateway = model !== null && model.includes("/")

  const attention: Array<string> = []
  if (bot.runtime !== "claude") {
    attention.push(
      `runs on ${bot.runtime ?? "an unknown runtime"} today: its conversation does not carry over`,
    )
  }
  if (bot.host && bot.host !== hostname() && bot.host !== "local")
    attention.push(`lives on ${bot.host}`)
  if (servers.includes("lasso")) {
    attention.push(
      "uses the current lasso's own tools (agents, browser, bots): grant it lasso and the browser through gate",
    )
  }
  if (jobList.some((job) => job.command))
    attention.push("has watch jobs (a command run on a schedule): chat has no watches yet")
  if (jobList.some((job) => !job.timezone && job.cron))
    attention.push("has a job with no time zone: chat requires one")
  if (sandbox) attention.push("needs a Claude credential inside its sandbox")
  if (!(await text(join(folder, "CLAUDE.md"))) && !(await text(join(folder, "AGENTS.md")))) {
    attention.push("has no CLAUDE.md or AGENTS.md")
  }

  return {
    name: bot.name,
    state: bot.state ?? null,
    from: { runtime: bot.runtime ?? null, model, folder },
    to: {
      where: sandbox ? "its own sandbox" : "this machine",
      model,
      modelRoute: gateway ? "the model gateway, through the lasso mod" : "Anthropic",
      channels: [
        "chat",
        ...servers.filter((name) => !lassoOwn.has(name) && /channel|hotline|mattermost/.test(name)),
      ],
      keeps: servers.filter((name) => !lassoOwn.has(name)),
      drops: servers.filter((name) => lassoOwn.has(name)),
      adds: ["chat", "gate"],
      env: Object.fromEntries([
        ...names.map((name) => [name, `fnox:${name}`] as const),
        ...(gateway ? ([["LASSO_GATEWAY_URL", "http://127.0.0.1:8110"]] as const) : []),
      ]),
      jobs: jobList.map((job) => ({
        name: job.name ?? null,
        schedule: job.cron ?? job.once_at ?? null,
        timezone: job.timezone ?? null,
        kind: job.command ? "watch" : job.webhook_path && !job.cron ? "webhook" : "prompt",
      })),
    },
    attention,
  }
}

const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
const listed = await get<Array<OldBot> | { bots: Array<OldBot> }>("/api/bots")
const bots = (Array.isArray(listed) ? listed : listed.bots).filter(
  (bot) => only.length === 0 || only.includes(bot.name),
)
const plans = []
for (const bot of bots) plans.push(await plan(bot))

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(plans, null, 2))
} else {
  for (const one of plans) {
    console.log(
      `\n${one.name}  (${one.state ?? "?"}, ${one.from.runtime} on ${one.from.model ?? "the default model"})`,
    )
    console.log(`  runs in     ${one.to.where}, model through ${one.to.modelRoute}`)
    console.log(`  channels    ${one.to.channels.join(", ")}`)
    console.log(`  keeps       ${one.to.keeps.join(", ") || "nothing"}`)
    console.log(`  env         ${Object.keys(one.to.env).length} names from its fnox store`)
    const kinds = one.to.jobs.reduce<Record<string, number>>((count, job) => {
      count[job.kind] = (count[job.kind] ?? 0) + 1
      return count
    }, {})
    console.log(
      `  jobs        ${one.to.jobs.length} (${
        Object.entries(kinds)
          .map(([kind, n]) => `${n} ${kind}`)
          .join(", ") || "none"
      })`,
    )
    for (const note of one.attention) console.log(`  ! ${note}`)
  }
  console.log(`\n${plans.length} bots. Nothing was changed.`)
}
