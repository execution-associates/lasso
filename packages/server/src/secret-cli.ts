// `throne secret`: how an agent, a script or a job on this machine reads the
// secrets throne keeps (agent-secrets.ts), from throne at $THRONE_URL, else this
// machine's (127.0.0.1:$THRONE_PORT, 8390 by default). A value goes to stdout or
// into one command's environment, never to an argument or a log.
//
// Whoever runs it here is trusted: the person, or a session throne started
// (an agent or a bot alike). It says who it is for the read log: its
// terminal ($HC_TERMINAL_ID), its bot, else your shell. A value it prints
// reaches the model only masked as ⟨secret NAME⟩ (throne's tap), unless the
// session unmasked it (unmask_secret).
import { envNameRule } from "./fnox.ts"

export const usage = `throne secret: the secrets throne keeps, on this machine.

  throne secret get NAME                 prints one secret's value (a session's model
                                        reads it as ⟨secret NAME⟩; exec is still best)
  throne secret exec [ITEM]... -- COMMAND [ARG]...
                                        runs COMMAND with secrets in its environment.
                                        ITEM is NAME (sets NAME) or VAR=NAME (sets VAR).
  throne secret list                     the secrets' names and notes, never a value
  throne secret set NAME [--note TEXT]   adds or changes one; the value comes on stdin,
                                        kept in throne, or op://vault/item/field to read
                                        it from 1Password
  throne secret rm NAME                  removes one (in its vault, too, when it is linked)
  throne secret otp LOGIN                prints a linked login's current one-time code
  throne secret login LOGIN [--password] prints a linked login's username, or its password
                                        (LOGIN: its id, or words of its title or url)

  --fresh (get, exec) asks 1Password again rather than throne's hour-old copy.
`

const base = (): string => {
  const url = process.env.THRONE_URL?.trim()
  if (url) return url.replace(/\/+$/, "")
  return `http://127.0.0.1:${process.env.THRONE_PORT?.trim() || "8390"}`
}

/** Who is reading, for throne's read log: a session's terminal, a bot, else your shell. */
export function readerOf(env: Record<string, string | undefined> = process.env): string {
  const terminal = env.HC_TERMINAL_ID?.trim()
  if (terminal) return env.THRONE_BOT ? `bot ${env.THRONE_BOT} (${terminal})` : terminal
  if (env.THRONE_BOT) return `bot ${env.THRONE_BOT}`
  return "your shell"
}

class CliError extends Error {
  constructor(
    message: string,
    readonly code = 1,
  ) {
    super(message)
  }
}

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  let answer: Response
  try {
    answer = await fetch(`${base()}/api/${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        "x-throne-reader": readerOf(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    })
  } catch {
    throw new CliError(`throne does not answer at ${base()}`)
  }
  const parsed = (await answer.json().catch(() => ({}))) as { error?: unknown }
  if (!answer.ok && answer.status !== 404) {
    throw new CliError(
      typeof parsed.error === "string" ? parsed.error : `throne answered ${answer.status}`,
    )
  }
  if (answer.status === 404 && typeof parsed.error === "string") throw new CliError(parsed.error)
  return parsed
}

interface ValuesAnswer {
  values?: Record<string, string>
  missing?: Record<string, string>
}

async function values(
  names: ReadonlyArray<string>,
  fresh: boolean,
): Promise<Record<string, string>> {
  const got = (await call("POST", "secrets/values", { names, fresh })) as ValuesAnswer
  const missing = Object.entries(got.missing ?? {})
  if (missing.length > 0) {
    throw new CliError(missing.map(([asked, why]) => `throne secret: ${asked}: ${why}`).join("\n"))
  }
  return got.values ?? {}
}

const readStdin = async (): Promise<string> => {
  if (process.stdin.isTTY) {
    throw new CliError(
      'throne secret set: give the value on stdin (printf %s "$VALUE" | throne secret set NAME)',
      2,
    )
  }
  return (await new Response(Bun.stdin.stream()).text()).replace(/^\s+|\s+$/g, "")
}

/** Which secret each variable an exec sets is given: variable to name. */
export function planExec(items: ReadonlyArray<string>): Map<string, string> {
  const plan = new Map<string, string>()
  for (const item of items) {
    const at = item.indexOf("=")
    const variable = at === -1 ? item : item.slice(0, at)
    const name = at === -1 ? item : item.slice(at + 1)
    if (!envNameRule.test(variable))
      throw new CliError(`throne secret exec: ${item} names no variable`, 2)
    if (!envNameRule.test(name)) {
      throw new CliError(`throne secret exec: ${item}: not a secret's name`, 2)
    }
    plan.set(variable, name)
  }
  return plan
}

async function exec(args: ReadonlyArray<string>, fresh: boolean): Promise<number> {
  const split = args.indexOf("--")
  if (split === -1 || split === args.length - 1) {
    throw new CliError("throne secret exec: give the command after --", 2)
  }
  const plan = planExec(args.slice(0, split))
  const got = await values([...new Set(plan.values())], fresh)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
  for (const [variable, name] of plan) env[variable] = got[name] as string
  const command = args.slice(split + 1)
  const child = Bun.spawn([...command], {
    env,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => child.kill(signal))
  }
  return child.exited
}

/** The value after a flag, or undefined when the flag is absent; refused when it has none. */
const flag = (args: ReadonlyArray<string>, name: string, usage: string): string | undefined => {
  const at = args.indexOf(name)
  if (at === -1) return undefined
  const value = args[at + 1]
  if (value === undefined || value.startsWith("--")) throw new CliError(usage, 2)
  return value
}

/** Runs `throne secret …`; answers the exit code. */
export async function runSecretCli(argv: ReadonlyArray<string>): Promise<number> {
  const fresh = argv.includes("--fresh")
  // --fresh is throne secret's own only before a command's --.
  const split = argv.indexOf("--")
  const own = (split === -1 ? argv : argv.slice(0, split)).filter((one) => one !== "--fresh")
  const args = split === -1 ? own : [...own, ...argv.slice(split)]
  const [verb, ...rest] = args
  try {
    switch (verb) {
      case "get": {
        const name = rest[0]
        if (!name || rest.length !== 1) throw new CliError("throne secret get NAME", 2)
        process.stdout.write((await values([name], fresh))[name] ?? "")
        return 0
      }
      case "exec":
        return await exec(rest, fresh)
      case "list": {
        const got = (await call("GET", "secrets")) as {
          secrets?: Array<{ name: string; note?: string; onePassword?: string; problem?: string }>
        }
        for (const one of got.secrets ?? []) {
          console.log(
            [
              one.name,
              one.onePassword ? `1Password ${one.onePassword}` : "",
              one.note ?? "",
              one.problem ? `problem: ${one.problem}` : "",
            ]
              .filter((part) => part !== "")
              .join("\t"),
          )
        }
        return 0
      }
      case "set": {
        const setUsage = "throne secret set NAME [--note TEXT], the value on stdin"
        const name = rest[0]
        if (!name || name.startsWith("-")) throw new CliError(setUsage, 2)
        const note = flag(rest, "--note", setUsage)
        const value = await readStdin()
        await call("PUT", "secrets", { name, value, ...(note === undefined ? {} : { note }) })
        console.error(`throne secret: ${name} is set`)
        return 0
      }
      case "rm":
      case "remove": {
        const name = rest[0]
        if (!name || rest.length !== 1) throw new CliError("throne secret rm NAME", 2)
        await call("DELETE", `secrets/${encodeURIComponent(name)}`)
        console.error(`throne secret: ${name} is removed`)
        return 0
      }
      case "otp":
      case "login": {
        const loginUsage = `throne secret ${verb} LOGIN${verb === "login" ? " [--password]" : ""}`
        const password = verb === "login" && rest.includes("--password")
        const words = rest.filter((one) => one !== "--password")
        if (words.length === 0) throw new CliError(loginUsage, 2)
        const got = (await call("POST", "secrets/login", {
          login: words.join(" "),
          ...(verb === "otp" ? { otp: true } : {}),
          ...(password ? { reveal: true } : {}),
        })) as { username?: string; password?: string; otp?: { code: string } }
        const out = verb === "otp" ? got.otp?.code : password ? got.password : got.username
        if (out === undefined) {
          throw new CliError(
            `throne secret ${verb}: that login has no ${verb === "otp" ? "one-time code" : password ? "password" : "username"}`,
          )
        }
        process.stdout.write(out)
        return 0
      }
      default:
        process.stderr.write(usage)
        return verb === undefined || verb === "-h" || verb === "--help" ? 0 : 2
    }
  } catch (error) {
    if (error instanceof CliError) {
      console.error(
        error.message.startsWith("throne secret")
          ? error.message
          : `throne secret: ${error.message}`,
      )
      return error.code
    }
    throw error
  }
}
