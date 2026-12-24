// Readies where a checkout's installs, checks, tests and builds run: its isb
// sandbox, or a claude.ai cloud session itself. Its packages, the sharing
// bundle, the throwaway Postgres the tests use (infra/verify/postgres.ts),
// what the layout check and browser journeys need (herdr-core, a headless
// Chrome and its libraries) and what the desktop app's checks need (Rust,
// WebKitGTK, and in a sandbox sccache).
//
// In a sandbox cargo compiles through sccache, whose store (isb.yaml's
// lasso-sccache volume) every checkout's sandbox shares, capped at 20G.
// Incremental builds are off there: sccache cannot cache an incremental crate,
// and incremental state is a large share of each checkout's target/.
//
// Bun and Node's own modules only: a cloud session runs it with nothing
// installed in infra/.
import { createHash } from "node:crypto"
import { readFileSync, realpathSync } from "node:fs"
import { cloud, Failed, isb, isbOutput } from "./checkout.ts"

const HERDR_CORE = {
  version: "0.1.22",
  sha256: "3054ec3992ce80c5715d721caa9dcefa6056721d15dc113f4750afce763ba5df",
}

const SCCACHE = "0.23.0"

// root (a cloud session) needs no sudo
const SUDO = 'S=""; [ "$(id -u)" = 0 ] || S="sudo -n"'

const LAYOUT = `
  set -e
  ${SUDO}
  ls -d ~/browsers/chrome-headless-shell/*/chrome-headless-shell-linux64 >/dev/null 2>&1 ||
    (cd ~ && bunx @puppeteer/browsers install chrome-headless-shell@stable --path ~/browsers >/dev/null)
  dpkg -s libnss3 libgbm1 libxkbcommon0 >/dev/null 2>&1 || {
    $S apt-get update -qq >/dev/null
    $S env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libnspr4 libnss3 libatk1.0-0t64 \\
      libatk-bridge2.0-0t64 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libxkbcommon0 \\
      libasound2t64 libcups2t64 libpango-1.0-0 libcairo2 libdrm2 libxshmfence1 fonts-liberation >/dev/null
  }`

const DESKTOP = `
  set -e
  ${SUDO}
  export PATH="$HOME/.cargo/bin:$PATH"
  command -v rustup >/dev/null ||
    curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --profile minimal --default-toolchain stable >/dev/null
  cargo --version >/dev/null 2>&1 || rustup default stable >/dev/null
  rustup component add clippy rustfmt >/dev/null 2>&1
  dpkg -s build-essential libwebkit2gtk-4.1-dev libayatana-appindicator3-dev >/dev/null 2>&1 || {
    $S apt-get update -qq >/dev/null
    $S env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential pkg-config \\
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev >/dev/null
  }`

const SANDBOX_SCCACHE = `
  set -e
  [ "$(~/.local/bin/sccache --version 2>/dev/null)" = "sccache ${SCCACHE}" ] || {
    name="sccache-v${SCCACHE}-$(uname -m)-unknown-linux-musl"
    mkdir -p ~/.local/bin
    curl -fsSL "https://github.com/mozilla/sccache/releases/download/v${SCCACHE}/$name.tar.gz" |
      tar xz -C ~/.local/bin --strip-components=1 "$name/sccache"
  }
  mkdir -p ~/.cargo
  printf "[build]\\nrustc-wrapper = \\"$HOME/.local/bin/sccache\\"\\nincremental = false\\n" >~/.cargo/config.toml`

/** Puts \`binary\` in as ~/.local/bin/herdr-core (and \`hc\`), over stdin. */
const INSTALL_HC =
  "mkdir -p ~/.local/bin && cat > ~/.local/bin/herdr-core.new && chmod +x ~/.local/bin/herdr-core.new && mv ~/.local/bin/herdr-core.new ~/.local/bin/herdr-core && ln -sf herdr-core ~/.local/bin/hc"

const step = async (checkout: string, args: Array<string>, stdin?: Uint8Array) => {
  // isb.yaml reads the name and the path from the environment (checkout.ts sets both).
  const code = await isb(args, { cwd: checkout, stdin: stdin ?? "ignore" })
  if (code !== 0) throw new Failed(["isb", ...args], code)
}

const shell = (checkout: string, script: string) =>
  step(checkout, ["exec", "dev", "--", "bash", "-lc", script])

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
  const have = await isbOutput(
    [
      "exec",
      "dev",
      "--",
      "bash",
      "-c",
      'sha256sum ~/.local/bin/herdr-core 2>/dev/null | cut -d" " -f1',
    ],
    { cwd: checkout },
  ).catch(() => "")
  if (want === have) return
  await step(checkout, ["exec", "dev", "--", "bash", "-c", INSTALL_HC], binary)
}

/** A cloud session has no host to copy herdr-core from: the released build CI uses. */
const releasedHerdrCore = async (checkout: string) => {
  if (Bun.which("hc") || Bun.which("hc", { PATH: `${process.env.HOME}/.local/bin` })) return
  const { version, sha256 } = HERDR_CORE
  const script = `set -e
    tmp="$(mktemp -d)"
    curl -fsSL -o "$tmp/core.tar.gz" https://releases.herdr.dev/core/${version}/herdr-core-linux-x86_64.tar.gz
    echo "${sha256}  $tmp/core.tar.gz" | sha256sum -c - >/dev/null
    tar xzf "$tmp/core.tar.gz" -C "$tmp" herdr-core
    { ${INSTALL_HC}; } < "$tmp/herdr-core"
    ~/.local/bin/hc --version >/dev/null
    rm -rf "$tmp"`
  await shell(checkout, script)
}

/**
 * A step some checks need and the rest do without. A cloud session's network
 * policy can refuse the host a step downloads from: it says what will fail and
 * carries on. In a sandbox it is an error.
 */
const optional = async <A>(without: string, body: () => Promise<A>): Promise<A | undefined> => {
  try {
    return await body()
  } catch (error) {
    if (!cloud()) throw error
    console.error(`setup: ${error instanceof Error ? error.message.split("\n")[0] : error}`)
    console.error(`setup: ${without} will fail in this session`)
    return undefined
  }
}

/** Readies the sandbox (made or started first) or cloud session; its Postgres's URL. */
export const ready = async (checkout: string): Promise<string> => {
  await step(checkout, ["up", "-d"])
  await step(checkout, ["exec", "dev", "--", "bun", "install"])
  await step(checkout, ["exec", "dev", "--", "bash", "-c", "cd packages/share && bun run build"])
  const postgres = await optional("the server's and chat's tests", () =>
    isbOutput(["exec", "dev", "--", "bun", "infra/verify/postgres.ts"], { cwd: checkout }),
  )
  await optional("the server's browser journeys and the layout check", () =>
    cloud() ? releasedHerdrCore(checkout) : herdrCore(checkout),
  )
  await optional("the browser journeys and the layout check", () => shell(checkout, LAYOUT))
  await optional("the desktop app's cargo checks and tests", () => shell(checkout, DESKTOP))
  if (!cloud()) await shell(checkout, SANDBOX_SCCACHE)
  return postgres?.split("\n").at(-1) ?? ""
}
