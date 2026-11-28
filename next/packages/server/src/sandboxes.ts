// A bot's sandbox: an isb container that holds only the bot's folder, with
// herdr-core inside it, added to this machine's core as a machine. The bot's
// terminal then runs in there and is driven from here like any other.
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { stateDir } from "./store.ts"

export interface SandboxSpec {
  /** The bot's name; the sandbox is `lasso-bot-<name>`. */
  readonly name: string
  /** The bot's folder on this machine, mounted as the only thing shared. */
  readonly folder: string
  /**
   * Ports on this machine's loopback that the sandbox may reach on its own
   * loopback at the same number: the bot's channel server and its gateway.
   * Nothing else of this machine is reachable from inside.
   */
  readonly forwards: ReadonlyArray<number>
}

export const sandboxName = (bot: string): string => `lasso-bot-${bot}`
/** The bot's folder as the sandbox sees it. */
export const guestFolder = "/home/dev/bot"

const quote = (text: string): string => JSON.stringify(text)

/** The isb compose file for a bot's sandbox. */
export function sandboxYaml(spec: SandboxSpec): string {
  const lines = [
    "# Written by lasso. A bot's sandbox: its folder, and nothing else of this machine.",
    `name: ${sandboxName(spec.name)}`,
    "services:",
    "  bot:",
    `    container_name: ${sandboxName(spec.name)}`,
    "    image: dev-base",
    "    idmap: auto",
    "    expires: never",
    "    labels:",
    "      owner: lasso",
    `      lasso.bot: ${quote(spec.name)}`,
    "    volumes:",
    `      - ${quote(`${spec.folder}:${guestFolder}`)}`,
    "    user: dev",
    `    working_dir: ${guestFolder}`,
  ]
  if (spec.forwards.length > 0) {
    lines.push("    ports:")
    for (const port of spec.forwards) {
      lines.push(
        `      - name: forward-${port}`,
        "        bind: guest",
        `        listen: tcp:127.0.0.1:${port}`,
        `        connect: tcp:127.0.0.1:${port}`,
      )
    }
  }
  return `${lines.join("\n")}\n`
}

/** How herdr-core reaches the sandbox: a command that runs a shell line in it. */
export const sandboxVia = (bot: string): string =>
  `isb exec -i -u dev -l ${sandboxName(bot)} -- sh -c`

interface Ran {
  readonly code: number
  readonly output: string
}

export type RunCommand = (argv: ReadonlyArray<string>, cwd?: string) => Promise<Ran>

const spawn: RunCommand = async (argv, cwd) => {
  const child = Bun.spawn([...argv], {
    ...(cwd ? { cwd } : {}),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, output: `${stdout}${stderr}`.trim() }
}

export class SandboxError extends Error {}

const must = async (run: RunCommand, argv: ReadonlyArray<string>, cwd?: string) => {
  const ran = await run(argv, cwd)
  if (ran.code !== 0) {
    throw new SandboxError(`${argv.slice(0, 3).join(" ")}: ${ran.output.split("\n").at(-1) ?? ""}`)
  }
  return ran.output
}

/**
 * Brings a bot's sandbox up and makes it a machine: the container, Claude
 * Code inside it, and herdr-core's own install there. Every step is safe to
 * repeat, so running it again repairs a half-made sandbox. Returns the
 * machine's name.
 */
export async function ensureSandbox(spec: SandboxSpec, run: RunCommand = spawn): Promise<string> {
  const dir = join(stateDir(), "sandboxes", spec.name)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(dir, "isb.yaml"), sandboxYaml(spec), { mode: 0o600 })
  await must(run, ["isb", "up", "-d"], dir)

  const inside = (line: string) =>
    run(["isb", "exec", "-u", "dev", "-l", sandboxName(spec.name), "--", "sh", "-c", line])
  const has = await inside("command -v claude >/dev/null")
  if (has.code !== 0) {
    const installed = await inside("curl -fsSL https://claude.ai/install.sh | bash")
    if (installed.code !== 0) {
      throw new SandboxError(
        `installing Claude Code failed: ${installed.output.split("\n").at(-1)}`,
      )
    }
  }

  // A new home has not been through Claude Code's first-run setup, which would
  // otherwise meet the bot as dialogs nobody is there to answer.
  await inside(
    'test -e "$HOME/.claude.json" || { printf \'{"hasCompletedOnboarding":true}\\n\' > "$HOME/.claude.json" && chmod 600 "$HOME/.claude.json"; }',
  )

  const machine = sandboxName(spec.name)
  const listed = await must(run, ["hc", "machine", "ls", "--json"])
  const known = (JSON.parse(listed) as { machines?: Array<{ name: string }> }).machines ?? []
  if (!known.some((one) => one.name === machine)) {
    await must(run, [
      "hc",
      "machine",
      "add",
      "--json",
      "--install",
      "--name",
      machine,
      "--via",
      sandboxVia(spec.name),
    ])
  }
  return machine
}

/** Removes the machine and deletes the sandbox. The bot's folder is untouched. */
export async function removeSandbox(bot: string, run: RunCommand = spawn): Promise<void> {
  await run(["hc", "machine", "rm", sandboxName(bot)])
  await must(run, ["isb", "rm", "-f", sandboxName(bot)])
}
