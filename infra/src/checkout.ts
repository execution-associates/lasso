// What the tools run on the host share: the checkout they run from, its isb
// sandbox, how a command is run, and the verified-tree stamp. Bun and Node's
// own modules only, so it runs from a checkout with nothing installed, and
// from the copy of infra/ Alchemy runs from (infra/src/stage.ts).
import { createHash } from "node:crypto"
import { realpathSync } from "node:fs"
import { basename, resolve } from "node:path"

/** The checkout this file is in, as its physical path. */
export const root = realpathSync(resolve(import.meta.dir, "../.."))

/**
 * The isb sandbox of a checkout: every checkout has a sandbox of its own, named
 * from its path, so two never share one (a shared sandbox is mounted on
 * whichever checkout ran `isb up` last, and the other then builds, tests or
 * deploys a tree that is not its own).
 *
 * `throne-<the path's last four characters>-<six of its sha256>`, each byte
 * outside a-z0-9 written as x. isb.yaml labels the sandbox with the path
 * (throne.checkout), so `isb prune -l throne.checkout --missing-path` finds the
 * sandboxes of checkouts that are gone.
 */
export const sandboxName = (checkout: string): string => {
  const bytes = Buffer.from(basename(checkout))
  const ok = (b: number) => (b >= 0x61 && b <= 0x7a) || (b >= 0x30 && b <= 0x39)
  const tail = Buffer.from(bytes.map((b) => (ok(b) ? b : 0x78)))
    .subarray(-4)
    .toString()
  const hash = createHash("sha256").update(checkout).digest("hex").slice(0, 6)
  return `throne-${tail}-${hash}`
}

/** What isb.yaml takes from the environment: the checkout and its sandbox's name. */
export const sandboxEnv = (checkout = root) => ({
  THRONE_CHECKOUT: checkout,
  THRONE_SANDBOX: sandboxName(checkout),
})

export interface RunOptions {
  readonly cwd?: string
  readonly env?: Record<string, string | undefined>
  /** What goes to its stdin: inherited when not given. */
  readonly stdin?: "inherit" | "ignore" | string | Uint8Array
  /** Its stdout thrown away (stderr still shows). */
  readonly quiet?: boolean
}

const stdinOf = (stdin: RunOptions["stdin"]) =>
  stdin === undefined || stdin === "inherit"
    ? "inherit"
    : stdin === "ignore"
      ? "ignore"
      : new Blob([typeof stdin === "string" ? stdin : new Uint8Array(stdin)])

const envOf = (env: RunOptions["env"]) => {
  const merged: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...process.env, ...env }))
    if (value !== undefined) merged[key] = value
  return merged
}

/** Runs a command with this process's terminal; its exit status. */
export const run = async (
  argv: ReadonlyArray<string>,
  options: RunOptions = {},
): Promise<number> => {
  const child = Bun.spawn([...argv], {
    cwd: options.cwd ?? root,
    env: envOf(options.env),
    stdin: stdinOf(options.stdin),
    stdout: options.quiet ? "ignore" : "inherit",
    stderr: "inherit",
  })
  return await child.exited
}

export class Failed extends Error {
  constructor(
    readonly argv: ReadonlyArray<string>,
    readonly code: number,
  ) {
    super(`${argv.join(" ")} failed (exit ${code})`)
  }
}

/** `run`, throwing unless it exits 0. */
export const must = async (
  argv: ReadonlyArray<string>,
  options: RunOptions = {},
): Promise<void> => {
  const code = await run(argv, options)
  if (code !== 0) throw new Failed(argv, code)
}

/** A command's stdout, trimmed; throws unless it exits 0 (its stderr shows). */
export const output = async (
  argv: ReadonlyArray<string>,
  options: RunOptions = {},
): Promise<string> => {
  const child = Bun.spawn([...argv], {
    cwd: options.cwd ?? root,
    env: envOf(options.env),
    stdin: stdinOf(options.stdin ?? "ignore"),
    stdout: "pipe",
    stderr: "inherit",
  })
  const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  if (code !== 0) throw new Failed(argv, code)
  return text.trim()
}

/** A command's stdout, or undefined when it fails (its stderr thrown away). */
export const attempt = (
  argv: ReadonlyArray<string>,
  options: RunOptions = {},
): string | undefined => {
  const ran = Bun.spawnSync([...argv], {
    cwd: options.cwd ?? root,
    env: envOf(options.env),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  })
  return ran.exitCode === 0 ? ran.stdout.toString().trim() : undefined
}

/** isb with this checkout's sandbox named (isb.yaml takes it from the environment). */
export const isb = (args: ReadonlyArray<string>, options: RunOptions = {}) =>
  run(["isb", ...args], { ...options, env: { ...sandboxEnv(options.cwd ?? root), ...options.env } })

export const mustIsb = async (args: ReadonlyArray<string>, options: RunOptions = {}) => {
  const code = await isb(args, options)
  if (code !== 0) throw new Failed(["isb", ...args], code)
}

/**
 * The committed tree's hash, or undefined when the checkout holds anything
 * uncommitted: what would be built is then not a tree git can name.
 */
export const tree = (checkout = root): string | undefined => {
  const status = attempt(["git", "status", "--porcelain"], { cwd: checkout })
  if (status === undefined || status !== "") return undefined
  return (
    attempt(["git", "rev-parse", "--verify", "--quiet", "HEAD^{tree}"], { cwd: checkout }) ||
    undefined
  )
}

/**
 * Where the verified-tree stamp is: this checkout's own git directory. A
 * checkout whose every check and test passed carries a stamp naming the tree
 * they passed on (infra/verify/verify.ts writes it), so a deploy of that same
 * tree does not run them a second time.
 */
export const stampPath = (checkout = root): string =>
  `${attempt(["git", "rev-parse", "--absolute-git-dir"], { cwd: checkout })}/throne-verified`

/** Whether the stamp names the tree this checkout is on. */
export const verified = async (checkout = root): Promise<boolean> => {
  const current = tree(checkout)
  if (current === undefined) return false
  const stamp = Bun.file(stampPath(checkout))
  return (await stamp.exists()) && (await stamp.text()).trim() === current
}

/** Ends the process with a message on stderr. */
export const fail = (message: string, code = 1): never => {
  console.error(message)
  process.exit(code)
}

/** Runs a tool's main: a failed command ends it with that command's status. */
export const main = (body: () => Promise<number | void>) => {
  body().then(
    (code) => process.exit(code ?? 0),
    (error: unknown) => {
      if (error instanceof Failed) {
        console.error(error.message)
        process.exit(error.code || 1)
      }
      console.error(error)
      process.exit(1)
    },
  )
}
