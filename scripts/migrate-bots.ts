// Shows what moving each bot from the current lasso to this one would change,
// and changes nothing. It reads the current lasso's API and each bot's folder:
// names only, never a secret's value. The runbook it serves is the migration
// plan (TASKS.md links it); fitty was moved by hand along these lines.
//
//   bun scripts/migrate-bots.ts            # every bot
//   bun scripts/migrate-bots.ts ragnar     # one
//   bun scripts/migrate-bots.ts --json
import { readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

const current = process.env.LASSO_CURRENT_URL ?? "http://127.0.0.1:8090"
// What the current lasso put in a bot's MCP file for itself; lasso-chat and
// lasso's tools for bots (connect_bot) take their place.
const lassoOwn = new Set(["lasso", "lasso-channel"])
// The variables a model profile sets (profiles.ts managedEnv). A bot's fnox
// store naming one fails the launch on a profile, since `fnox exec` would win.
const profileVars = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
]
// A model served through the gateway maps to a profile here.
const profileFor = (model: string | null): string | null =>
  model?.startsWith("refuseless/deepseek-v4.1-flash-fast") ? "chinese" : null

interface McpEntry {
  name: string
  channel?: boolean
  command?: string
  type?: string
  url?: string
}
interface OldBot {
  name: string
  dir_path?: string
  dir?: string
  runtime?: string
  model?: string
  live_model?: string
  host?: string
  permission_mode?: string
  effort?: string
  extra_args?: Array<string>
  avatar?: string
  notify?: boolean
  state?: string
  mcp?: Array<McpEntry>
}
interface OldJob {
  name?: string
  cron?: string
  timezone?: string
  once_at?: string
  command?: string
  timeout?: number
  webhook?: boolean
  enabled?: boolean
}

const get = async <T>(path: string): Promise<T> => {
  const answer = await fetch(`${current}${path}`)
  if (!answer.ok) throw new Error(`${path}: ${answer.status}`)
  return (await answer.json()) as T
}

const exists = async (path: string) => (await stat(path).catch(() => null)) !== null
const text = async (path: string): Promise<string> => readFile(path, "utf8").catch(() => "")

/** The variable names a fnox.toml holds, never their values. */
const storeNames = (toml: string): Array<string> => {
  const section = toml.split(/^\[secrets\]\s*$/m)[1] ?? ""
  return [...section.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map((match) => match[1]!)
}

async function plan(bot: OldBot) {
  const folder = (bot.dir_path ?? bot.dir ?? "").replace(/^~/, homedir())
  const servers = (bot.mcp ?? []).filter((server) => !lassoOwn.has(server.name))
  const names = storeNames(await text(join(folder, "fnox.toml")))
  const clash = names.filter((name) => profileVars.includes(name))
  const listed = await get<Array<OldJob> | { jobs: Array<OldJob> }>(
    `/api/bots/${encodeURIComponent(bot.name)}/jobs`,
  ).catch(() => [])
  const jobs = Array.isArray(listed) ? listed : listed.jobs
  const model = bot.model ?? bot.live_model ?? null
  const profile = profileFor(model)
  const hasAgents = await exists(join(folder, "AGENTS.md"))
  const hasClaude = await exists(join(folder, "CLAUDE.md"))
  // connect_bot writes tokens into .mcp.json, so a folder whose git tracks it would commit them.
  const tracked =
    Bun.spawnSync(["git", "-C", folder, "ls-files", "--error-unmatch", ".mcp.json"], {
      stdout: "ignore",
      stderr: "ignore",
    }).exitCode === 0

  const attention: Array<string> = []
  if (bot.runtime === "omp") {
    attention.push(
      "omp today: its omp conversation does not carry over; run /handoff in its pane (or write HANDOFF.md from its session) first",
    )
  }
  if (model !== null && model.includes("/") && profile === null) {
    attention.push(`model ${model} has no profile here yet: make one in Settings › Models`)
  }
  if (clash.length > 0 && (profile !== null || model?.includes("/"))) {
    attention.push(
      `its fnox store sets ${clash.join(", ")}: back up fnox.toml, then remove them (remove_bot_env), or the launch fails`,
    )
  }
  if (bot.host && bot.host !== "titan" && bot.host !== "local") {
    attention.push(`lives on ${bot.host}`)
  }
  if (hasAgents && hasClaude) {
    attention.push("has AGENTS.md and CLAUDE.md: merge AGENTS.md into CLAUDE.md and remove it")
  } else if (hasAgents) {
    attention.push(
      "has only AGENTS.md: rename it to CLAUDE.md at the cutover (omp reads AGENTS.md)",
    )
  } else if (!hasClaude) {
    attention.push("has no instructions file")
  }
  if (tracked) {
    attention.push(
      "its git tracks .mcp.json, which gets tokens from connect_bot: keep it out of commits (git update-index --skip-worktree, or untrack it)",
    )
  }
  if (jobs.some((job) => job.webhook)) {
    attention.push(
      "has webhooks: import each key (chat_job_webhook_import) and route /hooks/bots/<bot>/ to lasso's bots listener",
    )
  }
  if (jobs.some((job) => !job.timezone && job.cron)) {
    attention.push("has a job with no time zone: chat requires one")
  }
  if (servers.some((server) => /chrome|browser/.test(server.name))) {
    attention.push(
      "drives a browser through its own MCP server: keep it, or grant it one of lasso's browsers",
    )
  }

  return {
    name: bot.name,
    state: bot.state ?? null,
    from: { runtime: bot.runtime ?? null, model, folder },
    to: {
      profile,
      args: [
        ...(bot.permission_mode === "yolo" ? ["--permission-mode", "bypassPermissions"] : []),
        ...(bot.effort ? ["--effort", bot.effort] : []),
        ...(bot.extra_args ?? []),
      ],
      channels: [
        "lasso-chat",
        ...servers.filter((server) => server.channel).map((server) => server.name),
      ],
      keeps: servers.map((server) => server.name),
      env: names.filter((name) => !clash.includes(name)),
      jobs: jobs.map((job) => ({
        name: job.name ?? null,
        schedule: job.cron || job.once_at || null,
        timezone: job.timezone ?? null,
        kind: job.command ? "watch" : job.webhook ? "webhook" : "prompt",
        enabled: job.enabled ?? true,
        ...(job.webhook ? { legacy_path: `/hooks/bots/${bot.name}/${job.name}` } : {}),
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
    console.log(`  profile     ${one.to.profile ?? "none (the subscription)"}`)
    console.log(`  args        ${one.to.args.join(" ") || "none"}`)
    console.log(`  channels    ${one.to.channels.join(", ")}`)
    console.log(`  keeps       ${one.to.keeps.join(", ") || "nothing"}`)
    console.log(`  env         ${one.to.env.length} names from its fnox store`)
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
