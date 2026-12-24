// Runs Alchemy (infra/alchemy.run.ts) on the host, for one target: never in
// a sandbox, and never from anything a sandbox can write. The checkout is
// mounted into its sandbox, so the stack and the unit templates are taken
// from git (`git archive HEAD`, the object store the sandbox does not mount),
// never the working tree, into the target's own folder, where its state
// lives; its packages are installed there from bun.lock, frozen, with no
// install scripts, by a pinned bun. An edit to infra/ takes effect once it is
// committed.
//
// Alchemy's own exit status is the run's. A deploy that has changes asks for
// approval; where nobody can answer (no terminal) Alchemy stops, changes
// nothing and says so, and the run then fails (status 3) rather than reading
// as a deploy. `yes` approves the plan up front.
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { must, output, root, run } from "./checkout.ts"
import { withSecrets } from "./deploy-env.ts"

/** package.json's packageManager pins the same. */
export const BUN_VERSION = "1.4.4"

/** bun at BUN_VERSION on this machine: this process's own, else the toolchain's (scripts/toolchain.sh). */
const pinnedBun = async (checkout: string): Promise<string> =>
  Bun.version === BUN_VERSION
    ? process.execPath
    : output(["bash", "-c", '. scripts/toolchain.sh >&2 && echo "$bun_dir/bin/bun"'], {
        cwd: checkout,
      })

/** Which program alchemy.run.ts declares: throne's machine, a checkout's sandbox, the Mac app's release, the iPhone app's. */
export type Target = "host" | "sandbox" | "mac" | "ios"

export interface AlchemyRun {
  readonly target: Target
  /** Alchemy's stage: its state is kept per stage, in `dir`. */
  readonly stage: string
  /** The folder the stack is staged into and run from (its state under .alchemy). */
  readonly dir: string
  readonly action: "plan" | "deploy" | "destroy"
  readonly yes?: boolean
  /** The checkout whose HEAD is staged and whose working tree the stack deploys from. */
  readonly checkout?: string
  /** More of the environment for the stack (its settings). */
  readonly env?: Record<string, string>
}

const infraHome = () =>
  process.env.THRONE_INFRA_DIR ??
  join(process.env.XDG_DATA_HOME ?? join(process.env.HOME ?? "", ".local/share"), "lasso-infra")

/** Where a target's stack is staged: throne's machine in `stack`, as it always has been. */
export const stageDir = (target: Exclude<Target, "sandbox">): string =>
  join(infraHome(), target === "host" ? "stack" : target)

/** Copies HEAD's infra/ and deploy/host/ into `dir` and installs its packages there. */
export const stageStack = async (dir: string, checkout = root): Promise<void> => {
  mkdirSync(dir, { recursive: true })
  // Its state holds secrets (encrypted): the folders are this user's alone.
  chmodSync(dir, 0o700)
  if (dir.startsWith(`${infraHome()}/`)) chmodSync(infraHome(), 0o700)
  const exported = mkdtempSync(join(dir, "..", "export."))
  try {
    const archive = Bun.spawn(["git", "archive", "HEAD", "infra", "deploy/host"], {
      cwd: checkout,
      stdout: "pipe",
      stderr: "inherit",
    })
    const untar = Bun.spawn(["tar", "-x", "-C", exported], {
      stdin: archive.stdout,
      stdout: "inherit",
      stderr: "inherit",
    })
    if ((await archive.exited) !== 0 || (await untar.exited) !== 0)
      throw new Error("git archive HEAD infra deploy/host failed")
    // The stack's own files; its packages and state stay where they are.
    await must([
      "rsync",
      "-a",
      "--delete",
      "--exclude",
      "node_modules",
      "--exclude",
      ".alchemy",
      "--exclude",
      "units",
      `${exported}/infra/`,
      `${dir}/`,
    ])
    mkdirSync(join(dir, "units"), { recursive: true })
    await must(["rsync", "-a", "--delete", `${exported}/deploy/host/`, `${dir}/units/`])
  } finally {
    rmSync(exported, { recursive: true, force: true })
  }
  await must([await pinnedBun(checkout), "install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: dir,
    quiet: true,
  })
}

/** Stages the stack, then runs Alchemy on it; Alchemy's exit status. */
export const alchemy = async (options: AlchemyRun): Promise<number> => {
  const checkout = options.checkout ?? root
  const { dir } = options
  // The state a deploy from the sandbox kept in the checkout, carried over once.
  if (
    options.target === "host" &&
    !existsSync(join(dir, ".alchemy/state")) &&
    existsSync(join(checkout, "infra/.alchemy/state"))
  ) {
    mkdirSync(join(dir, ".alchemy"), { recursive: true })
    cpSync(join(checkout, "infra/.alchemy/state"), join(dir, ".alchemy/state"), {
      recursive: true,
      preserveTimestamps: true,
    })
    console.error(`alchemy: carried infra/.alchemy/state over to ${dir}`)
  }
  await stageStack(dir, checkout)

  const ci =
    process.env.CI === "true" || process.env.CI === "1" || process.env.THRONE_DEPLOY_YES === "1"
  const args: Array<string> = [options.action]
  if (options.action !== "plan" && (options.yes || ci)) args.push("--yes")
  const argv = withSecrets([
    await pinnedBun(checkout),
    "--bun",
    join(dir, "node_modules/.bin/alchemy"),
    ...args,
    "--stage",
    options.stage,
  ])
  const env = {
    ...options.env,
    THRONE_TARGET: options.target,
    THRONE_SOURCE: checkout,
    THRONE_UNITS: join(dir, "units"),
    ALCHEMY_STAGE: options.stage,
  }

  // At a terminal Alchemy can ask, and its answer is its status.
  if (process.stdin.isTTY && process.stdout.isTTY) return run(argv, { cwd: dir, env })

  // Elsewhere its output is read for the one refusal that would otherwise pass
  // for success.
  const child = Bun.spawn(argv, {
    cwd: dir,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  let refused = false
  const pass = async (from: ReadableStream<Uint8Array>, to: NodeJS.WriteStream) => {
    const decoder = new TextDecoder()
    let tail = ""
    for await (const chunk of from) {
      to.write(chunk)
      tail = (tail + decoder.decode(chunk, { stream: true })).slice(-4096)
      if (tail.includes("Cannot prompt for approval")) refused = true
    }
  }
  const [code] = await Promise.all([
    child.exited,
    pass(child.stdout, process.stdout),
    pass(child.stderr, process.stdout),
  ])
  if (refused) {
    console.error(
      "alchemy: Alchemy stopped for approval and changed nothing; run it again with the plan approved (bun run deploy:yes, or --yes)",
    )
    return code === 0 ? 3 : code
  }
  return code
}
