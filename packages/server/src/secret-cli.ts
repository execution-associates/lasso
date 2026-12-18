// `lasso secret`: how an agent, a script or a job on this machine reads the
// secrets lasso keeps (agent-secrets.ts), from lasso at $LASSO_URL, else this
// machine's (127.0.0.1:$LASSO_PORT, 8390 by default). A value goes to stdout or
// into one command's environment, never to an argument or a log.
import { envNameRule } from "./fnox.ts"

export const usage = `lasso secret: the secrets lasso keeps for agents, on this machine.

  lasso secret get NAME                 prints one secret's value
  lasso secret read op://vault/item/field
                                        prints a 1Password reference's value, read by
                                        lasso and cached there (for scripts that ran op read)
  lasso secret exec [ITEM]... -- COMMAND [ARG]...
                                        runs COMMAND with secrets in its environment. ITEM is
                                        NAME (sets NAME), VAR=NAME, or VAR=op://… . Any variable
                                        already holding op://… is read too, as op run does.
  lasso secret list                     the secrets' names and notes, never a value
  lasso secret set NAME [--note TEXT]   adds or changes one; the value (typed, or a
                                        reference such as op://… or env:NAME) comes on stdin
  lasso secret rm NAME                  removes one

  --fresh (get, read, exec) reads past lasso's cache.
`

const base = (): string => {
  const url = process.env.LASSO_URL?.trim()
  if (url) return url.replace(/\/+$/, "")
  return `http://127.0.0.1:${process.env.LASSO_PORT?.trim() || "8390"}`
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
        ...(process.env.HC_TERMINAL_ID ? { "x-lasso-terminal": process.env.HC_TERMINAL_ID } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    })
  } catch {
    throw new CliError(`lasso does not answer at ${base()}`)
  }
  const parsed = (await answer.json().catch(() => ({}))) as { error?: unknown }
  if (!answer.ok && answer.status !== 404) {
    throw new CliError(
      typeof parsed.error === "string" ? parsed.error : `lasso answered ${answer.status}`,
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
  references: ReadonlyArray<string>,
  fresh: boolean,
): Promise<Record<string, string>> {
  const got = (await call("POST", "secrets/values", { names, references, fresh })) as ValuesAnswer
  const missing = Object.entries(got.missing ?? {})
  if (missing.length > 0) {
    throw new CliError(missing.map(([asked, why]) => `lasso secret: ${asked}: ${why}`).join("\n"))
  }
  return got.values ?? {}
}

const readStdin = async (): Promise<string> => {
  if (process.stdin.isTTY) {
    throw new CliError(
      'lasso secret set: give the value on stdin (printf %s "$VALUE" | lasso secret set NAME)',
      2,
    )
  }
  return (await new Response(Bun.stdin.stream()).text()).replace(/^\s+|\s+$/g, "")
}

/** Where an exec item's value comes from, and the variable it sets. */
export function planExec(
  items: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
): { names: Map<string, string>; references: Map<string, string> } {
  const names = new Map<string, string>()
  const references = new Map<string, string>()
  // As `op run`: a variable that already holds a reference gets its value.
  for (const [variable, value] of Object.entries(env)) {
    if (value?.startsWith("op://") && envNameRule.test(variable)) references.set(variable, value)
  }
  for (const item of items) {
    const at = item.indexOf("=")
    const variable = at === -1 ? item : item.slice(0, at)
    const source = at === -1 ? item : item.slice(at + 1)
    if (!envNameRule.test(variable))
      throw new CliError(`lasso secret exec: ${item} names no variable`, 2)
    references.delete(variable)
    names.delete(variable)
    if (source.startsWith("op://")) references.set(variable, source)
    else if (envNameRule.test(source)) names.set(variable, source)
    else throw new CliError(`lasso secret exec: ${item}: a secret's name or an op:// reference`, 2)
  }
  return { names, references }
}

async function exec(args: ReadonlyArray<string>, fresh: boolean): Promise<number> {
  const split = args.indexOf("--")
  if (split === -1 || split === args.length - 1) {
    throw new CliError("lasso secret exec: give the command after --", 2)
  }
  const plan = planExec(args.slice(0, split), process.env)
  const got = await values(
    [...new Set(plan.names.values())],
    [...new Set(plan.references.values())],
    fresh,
  )
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
  for (const [variable, name] of plan.names) env[variable] = got[name] as string
  for (const [variable, reference] of plan.references) env[variable] = got[reference] as string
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

/** Runs `lasso secret …`; answers the exit code. */
export async function runSecretCli(argv: ReadonlyArray<string>): Promise<number> {
  const fresh = argv.includes("--fresh")
  // --fresh is lasso secret's own only before a command's --.
  const split = argv.indexOf("--")
  const own = (split === -1 ? argv : argv.slice(0, split)).filter((one) => one !== "--fresh")
  const args = split === -1 ? own : [...own, ...argv.slice(split)]
  const [verb, ...rest] = args
  try {
    switch (verb) {
      case "get": {
        const name = rest[0]
        if (!name || rest.length !== 1) throw new CliError("lasso secret get NAME", 2)
        process.stdout.write((await values([name], [], fresh))[name] ?? "")
        return 0
      }
      case "read": {
        const reference = rest[0]
        if (!reference?.startsWith("op://") || rest.length !== 1) {
          throw new CliError("lasso secret read op://vault/item/field", 2)
        }
        process.stdout.write((await values([], [reference], fresh))[reference] ?? "")
        return 0
      }
      case "exec":
        return await exec(rest, fresh)
      case "list": {
        const got = (await call("GET", "secrets")) as {
          secrets?: Array<{
            name: string
            note?: string
            kind: string
            reference?: string
            problem?: string
          }>
        }
        for (const one of got.secrets ?? []) {
          const from = one.reference ?? "typed"
          console.log(
            [one.name, from, one.note ?? "", one.problem ? `problem: ${one.problem}` : ""]
              .filter((part) => part !== "")
              .join("\t"),
          )
        }
        return 0
      }
      case "set": {
        const name = rest[0]
        const at = rest.indexOf("--note")
        const note = at === -1 ? undefined : rest[at + 1]
        if (!name || name.startsWith("-") || (at !== -1 && note === undefined)) {
          throw new CliError("lasso secret set NAME [--note TEXT], the value on stdin", 2)
        }
        const value = await readStdin()
        await call("PUT", "secrets", { name, value, ...(note === undefined ? {} : { note }) })
        console.error(`lasso secret: ${name} is set`)
        return 0
      }
      case "rm":
      case "remove": {
        const name = rest[0]
        if (!name || rest.length !== 1) throw new CliError("lasso secret rm NAME", 2)
        await call("DELETE", `secrets/${encodeURIComponent(name)}`)
        console.error(`lasso secret: ${name} is removed`)
        return 0
      }
      default:
        process.stderr.write(usage)
        return verb === undefined || verb === "-h" || verb === "--help" ? 0 : 2
    }
  } catch (error) {
    if (error instanceof CliError) {
      console.error(
        error.message.startsWith("lasso secret") ? error.message : `lasso secret: ${error.message}`,
      )
      return error.code
    }
    throw error
  }
}
