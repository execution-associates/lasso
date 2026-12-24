// Lasso.IsbSandbox: a checkout's isb sandbox (isb.yaml), where its installs,
// checks, tests and builds run, made ready for them: its packages, the
// sharing bundle, the throwaway Postgres the tests use
// (infra/verify/postgres.ts), what the layout check needs (this machine's
// herdr-core, a headless Chrome and its libraries) and what the desktop app's
// checks need (Rust, sccache, WebKitGTK). Run on the host, by isb, as the
// user: a sandbox that exists (named from the checkout's path, as every
// checkout's always is) is reused as it is.
//
// cargo compiles through sccache, whose store (isb.yaml's lasso-sccache
// volume) every checkout's sandbox shares, capped at 20G. Incremental builds
// are off: sccache cannot cache an incremental crate, and incremental state
// is a large share of each checkout's target/.
import { createHash } from "node:crypto"
import { readFileSync, realpathSync } from "node:fs"
import { isResolved } from "alchemy/Diff"
import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { Failed, isb, output, sandboxEnv, sandboxName } from "./checkout.ts"
import type { Providers } from "./providers.ts"

export interface IsbSandboxProps {
  /** The checkout's absolute, physical path: what the sandbox mounts and is labelled with. */
  readonly checkout: string
  /** Its name, from the path (sandboxName in checkout.ts). */
  readonly name: string
}

export interface IsbSandboxAttributes {
  readonly name: string
  /** The URL of the sandbox's Postgres, as the tests take it (THRONE_TEST_DATABASE_URL). */
  readonly postgres: string
}

export type IsbSandbox = Resource<
  "Lasso.IsbSandbox",
  IsbSandboxProps,
  IsbSandboxAttributes,
  never,
  Providers
>
export const IsbSandbox = Resource<IsbSandbox>("Lasso.IsbSandbox")

export class SandboxError extends Data.TaggedError("SandboxError")<{ readonly message: string }> {}

const LAYOUT = `
  set -e
  ls -d ~/browsers/chrome-headless-shell/*/chrome-headless-shell-linux64 >/dev/null 2>&1 ||
    (cd ~ && bunx @puppeteer/browsers install chrome-headless-shell@stable --path ~/browsers >/dev/null)
  dpkg -s libnss3 libgbm1 libxkbcommon0 >/dev/null 2>&1 || {
    sudo -n apt-get update -qq >/dev/null
    sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libnspr4 libnss3 libatk1.0-0t64 \\
      libatk-bridge2.0-0t64 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libxkbcommon0 \\
      libasound2t64 libcups2t64 libpango-1.0-0 libcairo2 libdrm2 libxshmfence1 fonts-liberation >/dev/null
  }`

const DESKTOP = `
  set -e
  mise use -g rust@latest >/dev/null
  rustup component add clippy rustfmt >/dev/null 2>&1 || true
  mise use -g sccache@latest >/dev/null
  mkdir -p ~/.cargo
  printf "[build]\\nrustc-wrapper = \\"sccache\\"\\nincremental = false\\n" >~/.cargo/config.toml
  dpkg -s libwebkit2gtk-4.1-dev libayatana-appindicator3-dev >/dev/null 2>&1 || {
    sudo -n apt-get update -qq >/dev/null
    sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential pkg-config \\
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev >/dev/null
  }`

/**
 * This machine's herdr-core (\`hc\`), since the layout check runs a real throne
 * on a herdr-core of its own in the sandbox. One static binary; it goes in over
 * exec's stdin, and only when the sandbox's copy differs.
 */
const herdrCore = async (checkout: string) => {
  const found = Bun.which("hc")
  if (!found) {
    console.error("sandbox: no hc on this machine; the layout check needs it")
    return
  }
  const binary = readFileSync(realpathSync(found))
  const want = createHash("sha256").update(binary).digest("hex")
  const have = await output(
    [
      "isb",
      "exec",
      "dev",
      "--",
      "bash",
      "-c",
      'sha256sum ~/.local/bin/herdr-core 2>/dev/null | cut -d" " -f1',
    ],
    { cwd: checkout, env: env(checkout) },
  ).catch(() => "")
  if (want === have) return
  await step(
    checkout,
    [
      "exec",
      "dev",
      "--",
      "bash",
      "-c",
      "mkdir -p ~/.local/bin && cat > ~/.local/bin/herdr-core.new && chmod +x ~/.local/bin/herdr-core.new && mv ~/.local/bin/herdr-core.new ~/.local/bin/herdr-core && ln -sf herdr-core ~/.local/bin/hc",
    ],
    binary,
  )
}

const env = (checkout: string) => sandboxEnv(checkout)

const step = async (checkout: string, args: Array<string>, stdin?: Uint8Array) => {
  // isb.yaml reads the name and the path from the environment (checkout.ts sets both).
  const code = await isb(args, { cwd: checkout, stdin: stdin ?? "ignore" })
  if (code !== 0) throw new Failed(["isb", ...args], code)
}

/** Makes the sandbox, or starts the one there, and readies it; its Postgres's URL. */
export const ensureSandbox = async (props: IsbSandboxProps): Promise<string> => {
  const { checkout } = props
  if (props.name !== sandboxName(checkout))
    throw new Error(`${checkout}'s sandbox is ${sandboxName(checkout)}, not ${props.name}`)
  await step(checkout, ["up", "-d"])
  await step(checkout, ["exec", "dev", "--", "bun", "install"])
  await step(checkout, ["exec", "dev", "--", "bash", "-c", "cd packages/share && bun run build"])
  const postgres = await output(["isb", "exec", "dev", "--", "bun", "infra/verify/postgres.ts"], {
    cwd: checkout,
    env: env(checkout),
  })
  await herdrCore(checkout)
  await step(checkout, ["exec", "dev", "--", "bash", "-lc", LAYOUT])
  await step(checkout, ["exec", "dev", "--", "bash", "-lc", DESKTOP])
  return postgres.split("\n").at(-1) ?? postgres
}

const attempt = <A>(what: string, body: () => Promise<A>) =>
  Effect.tryPromise({
    try: body,
    catch: (error) =>
      new SandboxError({
        message: `${what}: ${error instanceof Error ? error.message : String(error)}`,
      }),
  })

export const IsbSandboxProvider = () =>
  Provider.succeed(
    IsbSandbox,
    IsbSandbox.Provider.of({
      // Every run: whether the sandbox is there, running and ready is isb's to
      // say, and readying one that is changes nothing.
      diff: ({ news }) =>
        Effect.sync(() => (isResolved(news) ? ({ action: "update" } as const) : undefined)),
      read: ({ output }) => Effect.succeed(output),
      reconcile: ({ news }) =>
        Effect.map(
          attempt(`isb sandbox ${news.name}`, () => ensureSandbox(news)),
          (postgres) => ({ name: news.name, postgres }),
        ),
      // Removing it removes the sandbox, by its exact name.
      delete: ({ olds }) =>
        attempt(`removing isb sandbox ${olds.name}`, async () => {
          const code = await isb(["rm", "-f", olds.name], { cwd: olds.checkout, stdin: "ignore" })
          if (code !== 0) throw new Failed(["isb", "rm", "-f", olds.name], code)
        }),
      list: () => Effect.succeed([]),
    }),
  )
