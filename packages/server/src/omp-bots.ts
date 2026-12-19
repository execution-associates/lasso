// What lasso does for a bot that runs omp rather than Claude Code. omp shows a
// session nothing an MCP server notifies, so a channel event cannot reach it
// the way it reaches Claude Code. Lasso's omp extension, loaded into the bot's
// omp, takes each event on its private socket instead and hands it to the
// session as a user turn (`channel` in omp-extension.js). Only the bot's own
// terminal's omp is asked, and only while the bot's relay holds its events.
import { mkdir, readdir, rename, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { channelText } from "@lasso/chat-server"
import { fromLoginShell } from "./launch.ts"
import { chatServer } from "./provision.ts"

/** What an omp bot is told about how people reach it, appended to omp's system prompt. */
export const ompBotNote = [
  "# Your channels",
  `You are a long-lived bot. People and your channel servers reach you as user turns wrapped in a <channel source="${chatServer}" …> tag, which lasso hands to you; the tag's attributes say who it is from and what it is (event, origin, reply_token, event_id and the rest).`,
  "Answer each one with the tools its server offers (lasso-chat's reply for a chat message, the origin server's own send or mark_handled tools for an external event), as that server's instructions say. Text you only write in this terminal reaches nobody.",
].join("\n")

/**
 * omp's settings for a bot's session. By default omp stops an MCP server it
 * has not called for five minutes, and a channel server stopped so hears
 * nothing more: a bot's servers keep running for 30000 minutes (just under
 * 21 days; a longer wait overflows omp's timer and stops them at once). They
 * run as the session's own children, not in omp's shared daemon, so they end
 * with it and no other omp shares them.
 */
export const ompBotOverlay = { mcp: { shared: false, idleStopMinutes: 30000 } }

/** Writes the overlay where omp on this machine reads it (`--config`), and answers its path. */
export async function prepareOmpBotOverlay(home = process.env.HOME ?? homedir()): Promise<string> {
  const dir = join(home, ".lasso", "omp")
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, "bot.yml")
  const temp = `${path}.${crypto.randomUUID()}`
  // JSON is YAML.
  await writeFile(
    temp,
    `# lasso's omp settings for bots (omp-bots.ts)\n${JSON.stringify(ompBotOverlay, null, 2)}\n`,
    {
      mode: 0o600,
    },
  )
  await rename(temp, path)
  return path
}

/** Claude Code's folder of sessions for a working directory: every other character a dash. */
export const claudeProjectDir = (configDir: string, folder: string): string =>
  join(configDir, "projects", folder.replace(/[^A-Za-z0-9]/g, "-"))

/**
 * A folder's Claude Code transcript: the session named, else its newest; null
 * when it has none.
 */
export async function claudeSessionFile(
  folder: string,
  configDir = join(process.env.HOME ?? homedir(), ".claude"),
  session: string | null = null,
): Promise<string | null> {
  const dir = claudeProjectDir(configDir, folder)
  if (session !== null) {
    const path = join(dir, `${session}.jsonl`)
    if (
      !/^[A-Za-z0-9_-]{1,128}$/.test(session) ||
      !(await stat(path).catch(() => undefined))?.isFile()
    )
      throw new Error(`${folder} has no Claude Code session ${session.slice(0, 128)}`)
    return path
  }
  const names = await readdir(dir).catch(() => [] as string[])
  let best: { path: string; at: number } | null = null
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue
    const path = join(dir, name)
    const info = await stat(path).catch(() => undefined)
    if (info?.isFile() && (!best || info.mtimeMs > best.at)) best = { path, at: info.mtimeMs }
  }
  return best?.path ?? null
}

/**
 * Copies a folder's Claude Code session (the one named, else its newest) into
 * omp's sessions for that folder and answers the omp session's path, or null
 * when the folder has no Claude Code session. omp runs from the person's
 * login shell, as a bot does.
 */
export async function importClaudeSession(
  folder: string,
  configDir?: string,
  session: string | null = null,
  run: (
    argv: ReadonlyArray<string>,
  ) => Promise<{ code: number; stdout: string; stderr: string }> = spawn,
): Promise<string | null> {
  const transcript = await claudeSessionFile(folder, configDir, session)
  if (!transcript) return null
  const ran = await run(
    fromLoginShell(["omp", "session", "import-claude", transcript, "--cwd", folder]),
  )
  // It prints the new session's path as its last line; a login shell may say more before it.
  const path = ran.stdout
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one.endsWith(".jsonl"))
    .at(-1)
  if (ran.code !== 0 || !path) {
    throw new Error(
      `omp could not import the Claude Code session ${transcript}: ${(ran.stderr || ran.stdout).trim().slice(-300) || `exit ${ran.code}`}`,
    )
  }
  return path
}

/** The import is a copy: one that takes this long is stuck, and the launch fails saying so. */
const importLimitMs = 120_000

async function spawn(argv: ReadonlyArray<string>) {
  const child = Bun.spawn([...argv], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    timeout: importLimitMs,
    killSignal: "SIGKILL",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, stdout, stderr }
}

/**
 * Hands one channel event to the omp running as `pid` in the bot's terminal,
 * through lasso's extension there: true once the session took it.
 */
export async function injectOmp(
  home: string,
  terminal: string,
  pid: number,
  event: {
    readonly id: number
    readonly content: string
    readonly meta: Readonly<Record<string, string>>
  },
): Promise<boolean> {
  try {
    const response = await fetch("http://omp/channel", {
      method: "POST",
      unix: join(home, ".lasso", "omp", "chat", `${pid}.sock`),
      headers: { "x-lasso-terminal": terminal, "content-type": "application/json" },
      body: JSON.stringify({
        id: event.id,
        text: channelText(chatServer, event.content, event.meta),
      }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    } as RequestInit)
    if (!response.ok) return false
    return ((await response.json()) as { taken?: unknown }).taken === true
  } catch {
    // Started without the extension, still starting, or gone.
    return false
  }
}
