// A bot's sandbox: an isb container that holds only the bot's folder, with
// herdr-core inside it, added to this machine's core as a machine. The bot's
// terminal then runs in there and is driven from here like any other.
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { FnoxPlace } from "./fnox.ts"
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
  readonly forwards: ReadonlyArray<number | string>
  /**
   * The bot's own age identity, installed where fnox looks by default
   * (`~/.config/fnox/age.txt` in the sandbox's home, outside the folder), so
   * its store decrypts in there and nowhere else.
   */
  readonly ageIdentity?: string | undefined
  /**
   * A bot's sandbox (the default), or a machine of its own that the person
   * added: `lasso-machine-<name>`, its folder at the same guest path.
   */
  readonly kind?: "bot" | "machine"
}

export const sandboxName = (bot: string): string => `lasso-bot-${bot}`
/** A sandbox the person added as a machine. */
export const machineSandboxName = (name: string): string => `lasso-machine-${name}`
const containerOf = (spec: SandboxSpec): string =>
  spec.kind === "machine" ? machineSandboxName(spec.name) : sandboxName(spec.name)
/** The bot's folder as the sandbox sees it. */
export const guestFolder = "/home/dev/bot"

const quote = (text: string): string => JSON.stringify(text)

/** The isb compose file for a bot's sandbox. */
export function sandboxYaml(spec: SandboxSpec): string {
  const lines = [
    "# Written by lasso. A bot's sandbox: its folder, and nothing else of this machine.",
    `name: ${containerOf(spec)}`,
    "services:",
    "  bot:",
    `    container_name: ${containerOf(spec)}`,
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
    for (const one of spec.forwards) {
      const forward = parseForward(one)
      if (!forward) continue
      lines.push(
        `      - name: forward-${forward.port}`,
        "        bind: guest",
        `        listen: tcp:127.0.0.1:${forward.port}`,
        `        connect: tcp:${forward.host}:${forward.hostPort}`,
      )
    }
  }
  return `${lines.join("\n")}\n`
}

/** How herdr-core reaches the sandbox: a command that runs a shell line in it. */
export const sandboxVia = (bot: string): string => viaContainer(sandboxName(bot))
const viaContainer = (container: string): string => `isb exec -i -u dev -l ${container} -- sh -c`

interface Ran {
  readonly code: number
  /** What it wrote, stdout then stderr. */
  readonly output: string
  /** Its stdout alone, when the runner keeps it apart. */
  readonly stdout?: string
}

export type RunCommand = (argv: ReadonlyArray<string>, cwd?: string, stdin?: string) => Promise<Ran>

const spawn: RunCommand = async (argv, cwd, stdin) => {
  const child = Bun.spawn([...argv], {
    ...(cwd ? { cwd } : {}),
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, output: `${stdout}${stderr}`.trim(), stdout }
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
  const container = containerOf(spec)
  const dir = join(stateDir(), "sandboxes", spec.kind === "machine" ? container : spec.name)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(join(dir, "isb.yaml"), sandboxYaml(spec), { mode: 0o600 })
  await must(run, ["isb", "up", "-d"], dir)

  const inside = (line: string) =>
    run(["isb", "exec", "-u", "dev", "-l", container, "--", "sh", "-c", line])
  const has = await inside("command -v claude >/dev/null")
  if (has.code !== 0) {
    const installed = await inside("curl -fsSL https://claude.ai/install.sh | bash")
    if (installed.code !== 0) {
      throw new SandboxError(
        `installing Claude Code failed: ${installed.output.split("\n").at(-1)}`,
      )
    }
  }

  // fnox, which the bot is launched under and its store is driven with, at a
  // path that needs no login shell to find.
  // A machine of the person's has no bot's store to drive.
  const hasFnox = spec.kind === "machine" ? { code: 0 } : await inside(`test -x ${guestFnox}`)
  if (hasFnox.code !== 0) {
    const installed = await inside(
      `mise use -g fnox@latest && mkdir -p "$HOME/.local/bin" && install -m 755 "$(mise which fnox)" ${guestFnox}`,
    )
    if (installed.code !== 0) {
      throw new SandboxError(`installing fnox failed: ${installed.output.split("\n").at(-1)}`)
    }
  }
  if (spec.ageIdentity) {
    // On stdin, never in an argument: the key is the bot's alone.
    const wrote = await run(
      [
        "isb",
        "exec",
        "-T",
        "-u",
        "dev",
        container,
        "--",
        "sh",
        "-c",
        'umask 077 && mkdir -p "$HOME/.config/fnox" && cat > "$HOME/.config/fnox/age.txt"',
      ],
      undefined,
      `${spec.ageIdentity}\n`,
    )
    if (wrote.code !== 0) throw new SandboxError("could not give the sandbox the bot's age key")
  }

  // A new home has not been through Claude Code's first-run setup, which would
  // otherwise meet the bot as dialogs nobody is there to answer.
  await inside(
    'test -e "$HOME/.claude.json" || { printf \'{"hasCompletedOnboarding":true}\\n\' > "$HOME/.claude.json" && chmod 600 "$HOME/.claude.json"; }',
  )

  const machine = container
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
      viaContainer(container),
    ])
  }
  return machine
}

/** fnox in a bot's sandbox. */
export const guestFnox = "/home/dev/.local/bin/fnox"

/**
 * A bot's fnox store driven inside its sandbox, where the store's key is and
 * where whatever the bot wrote into its own fnox.toml runs: never on this
 * machine. `ensure` brings the sandbox up first.
 */
export function sandboxPlace(
  bot: string,
  folder: string,
  ensure: () => Promise<unknown>,
  run: RunCommand = spawn,
): FnoxPlace {
  return {
    file: join(folder, "fnox.toml"),
    config: `${guestFolder}/fnox.toml`,
    fnox: guestFnox,
    env: {},
    prepare: async () => {
      await ensure()
    },
    run: async (args, stdin) => {
      const ran = await run(
        [
          "isb",
          "exec",
          stdin === undefined ? "-n" : "-T",
          "-q",
          "-u",
          "dev",
          "-w",
          guestFolder,
          "-e",
          "FNOX_NON_INTERACTIVE=1",
          sandboxName(bot),
          "--",
          guestFnox,
          ...args,
        ],
        undefined,
        stdin,
      )
      // isb puts the command's output together; fnox's errors are its last line.
      return ran.code === 0
        ? { code: 0, stdout: ran.stdout ?? ran.output, stderr: "" }
        : { code: ran.code, stdout: "", stderr: ran.output }
    },
  }
}

/** Removes the machine and deletes the sandbox. The bot's folder is untouched. */
export async function removeSandbox(bot: string, run: RunCommand = spawn): Promise<void> {
  await run(["hc", "machine", "rm", sandboxName(bot)])
  await must(run, ["isb", "rm", "-f", sandboxName(bot)])
}

/**
 * A bot's forward: a loopback port of this machine, or `PORT:HOST:HOSTPORT`,
 * which opens 127.0.0.1:PORT in the sandbox onto HOST:HOSTPORT. The proxy runs
 * on this machine, so HOST is any address this machine reaches. Null when malformed.
 */
export function parseForward(
  one: number | string,
): { port: number; host: string; hostPort: number } | null {
  const valid = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535
  if (typeof one === "number")
    return valid(one) ? { port: one, host: "127.0.0.1", hostPort: one } : null
  const match = /^(\d+):([A-Za-z0-9.-]+):(\d+)$/.exec(one)
  if (!match) return null
  const port = Number(match[1])
  const hostPort = Number(match[3])
  return valid(port) && valid(hostPort) ? { port, host: match[2] ?? "", hostPort } : null
}
