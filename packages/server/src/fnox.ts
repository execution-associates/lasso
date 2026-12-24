// A bot's environment is its folder's fnox store (https://fnox.jdx.dev):
// `fnox.toml` names every variable and the provider that holds it. Throne
// drives it only through the fnox CLI, with values on stdin and never in an
// argument, so whatever provider the file configures (age, 1Password, a
// vault) is the one used. A bot is launched under `fnox exec`, which is how
// its process gets the values.
//
// When a bot has no store, throne makes one on fnox's own local provider,
// age, encrypted to the bot's OWN key: `<stateDir>/bot-keys/<bot>.txt`, made
// for that bot alone. A key decrypts one bot's store and nothing else, so
// handing it to the machine the bot runs on exposes nothing the bot does not
// already get as its environment. A bot on another machine has its store
// driven there, through herdr-core (`remotePlace`).
import { generateKeyPairSync } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { BotEnvEntry } from "@throne/protocol"
import type { BotFolder } from "./folder.ts"

export class FnoxError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message)
  }
}

export const envNameRule = /^[A-Za-z_][A-Za-z0-9_]*$/

// ---- age keys ---------------------------------------------------------------

const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"

function polymod(values: ReadonlyArray<number>): number {
  const generator = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
  let check = 1
  for (const value of values) {
    const top = check >>> 25
    check = ((check & 0x1ffffff) << 5) ^ value
    for (let bit = 0; bit < 5; bit++) if ((top >>> bit) & 1) check ^= generator[bit] as number
  }
  return check
}

/** Bech32 (BIP 173, without its length limit, as age uses it). */
export function bech32(hrp: string, bytes: Uint8Array): string {
  const data: Array<number> = []
  let accumulator = 0
  let bits = 0
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      data.push((accumulator >>> bits) & 31)
    }
  }
  if (bits > 0) data.push((accumulator << (5 - bits)) & 31)
  const expanded = [
    ...[...hrp].map((c) => c.charCodeAt(0) >> 5),
    0,
    ...[...hrp].map((c) => c.charCodeAt(0) & 31),
  ]
  const mod = polymod([...expanded, ...data, 0, 0, 0, 0, 0, 0]) ^ 1
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31)
  return `${hrp}1${[...data, ...checksum].map((d) => charset[d]).join("")}`
}

export interface AgeKey {
  /** `AGE-SECRET-KEY-1…`, what decrypts. */
  readonly identity: string
  /** `age1…`, what encrypts. */
  readonly recipient: string
}

const raw = (jwk: { d?: string; x?: string }, part: "d" | "x") =>
  new Uint8Array(Buffer.from(jwk[part] ?? "", "base64url"))

/** A new X25519 age identity, as `age-keygen` makes one. */
export function newAgeKey(): AgeKey {
  const { privateKey, publicKey } = generateKeyPairSync("x25519")
  const identity = bech32("age-secret-key-", raw(privateKey.export({ format: "jwk" }), "d"))
  return {
    identity: identity.toUpperCase(),
    recipient: bech32("age", raw(publicKey.export({ format: "jwk" }), "x")),
  }
}

/** Each bot's own age key, kept by throne (0600 in a 0700 folder). */
export class BotKeys {
  constructor(private readonly dir: string) {}

  path(bot: string): string {
    return join(this.dir, `${bot}.txt`)
  }

  /** The bot's key, made the first time it is asked for. */
  async ensure(bot: string): Promise<AgeKey & { path: string }> {
    const path = this.path(bot)
    if (existsSync(path)) {
      const text = await readFile(path, "utf8")
      const identity = text.match(/^AGE-SECRET-KEY-1[0-9A-Z]+$/m)?.[0]
      const recipient = text.match(/^# public key: (age1[0-9a-z]+)$/m)?.[1]
      if (!identity || !recipient) throw new FnoxError(`${path} is not an age key throne made`)
      return { identity, recipient, path }
    }
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const key = newAgeKey()
    await writeFile(
      path,
      `# created: ${new Date().toISOString()} by throne, for the bot ${bot}\n# public key: ${key.recipient}\n${key.identity}\n`,
      { mode: 0o600, flag: "wx" },
    )
    await chmod(path, 0o600)
    return { ...key, path }
  }
}

// ---- the store ----------------------------------------------------------------

export interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/**
 * Where a bot's store is driven from: fnox run with the bot's folder as its
 * working directory, on this machine or on the machine the bot runs on.
 */
export interface FnoxPlace {
  /** The store's file as fnox sees it where it runs. */
  readonly config: string
  /** What runs fnox there: its binary, or a line that finds it. */
  readonly fnox: ReadonlyArray<string>
  /** Environment fnox needs where it runs: its key file, no global config. */
  readonly env: Readonly<Record<string, string>>
  /** Readies the place (its key installed). */
  readonly prepare?: () => Promise<void>
  /** Runs fnox there with these arguments, `stdin` as its input. */
  readonly run: (args: ReadonlyArray<string>, stdin?: string) => Promise<Ran>
  /** The store file's text, or undefined when there is none. */
  readonly readStore: () => Promise<string | undefined>
  /** Writes a new store file, when there is none. */
  readonly writeStore: (text: string) => Promise<void>
}

interface Toml {
  default_provider?: unknown
  providers?: Record<string, { type?: unknown; recipients?: unknown; key_file?: unknown }>
  secrets?: Record<string, { provider?: unknown; value?: unknown }>
}

// A terminal colour code, which fnox's errors carry.
const colour = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g")

const lastLine = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(colour, "").trim())
    .filter((line) => line !== "" && !line.startsWith("help:"))
    .at(-1) ?? ""

/** A store file throne writes for a bot that has none. */
export const storeFile = (
  recipient: string,
): string => `# This bot's environment, kept by fnox (https://fnox.jdx.dev).
# Throne adds and removes entries through the fnox CLI. Secrets go to
# default_provider: "throne" encrypts them to this bot's own age key, which
# throne keeps. To keep them somewhere else, add a provider (fnox provider add)
# and make it the default.
root = true
default_provider = "throne"

[providers]
throne = { type = "age", recipients = ["${recipient}"] }
plain = { type = "plain" }
`

export class BotEnvironment {
  constructor(
    private readonly place: FnoxPlace,
    /** The bot's own age key's recipient, for a store throne makes. */
    private readonly recipient: () => Promise<string>,
  ) {}

  async exists(): Promise<boolean> {
    return (await this.place.readStore()) !== undefined
  }

  private async toml(): Promise<Toml> {
    try {
      return Bun.TOML.parse((await this.place.readStore()) ?? "") as Toml
    } catch (error) {
      throw new FnoxError(
        `the bot's fnox.toml does not parse: ${error instanceof Error ? error.message : "?"}`,
        409,
      )
    }
  }

  private async fnox(args: ReadonlyArray<string>, stdin?: string): Promise<Ran> {
    await this.place.prepare?.()
    const ran = await this.place.run(["-c", this.place.config, ...args], stdin)
    // fnox's own message names what failed; it never quotes a value.
    if (ran.code !== 0) throw new FnoxError(`fnox: ${lastLine(ran.stderr) || `exit ${ran.code}`}`)
    return ran
  }

  /** Makes the store on age when the bot has none; an existing one is left as it is. */
  async init(): Promise<void> {
    if (await this.exists()) return
    await this.place.writeStore(storeFile(await this.recipient()))
  }

  /** Every entry of the store, by name; a value only for one that is not secret. */
  async list(): Promise<ReadonlyArray<BotEnvEntry>> {
    if (!(await this.exists())) return []
    const toml = await this.toml()
    const described = await this.fnox(["env", "--json", "--describe"])
    let keys: Array<{ key?: unknown; source?: { global?: unknown } }>
    try {
      keys = (JSON.parse(described.stdout) as { keys?: typeof keys }).keys ?? []
    } catch {
      throw new FnoxError("fnox described the store in a way throne does not read")
    }
    const fallback = typeof toml.default_provider === "string" ? toml.default_provider : null
    return keys
      .filter((one) => typeof one.key === "string" && one.source?.global !== true)
      .map((one) => {
        const name = String(one.key)
        const named = toml.secrets?.[name]?.provider
        const provider = typeof named === "string" ? named : fallback
        const type = provider ? toml.providers?.[provider]?.type : undefined
        const value = toml.secrets?.[name]?.value
        // A plain provider keeps the value in fnox.toml as written: nothing to hide.
        return type === "plain" && typeof value === "string"
          ? { name, secret: false, provider, value }
          : { name, secret: type !== "plain", provider }
      })
  }

  private async known(name: string): Promise<void> {
    if (!envNameRule.test(name)) throw new FnoxError(`${name} is not a variable name`, 400)
    if (!(await this.list()).some((one) => one.name === name)) {
      throw new FnoxError(`the bot's environment has no ${name}`, 404)
    }
  }

  /**
   * Sets one entry, the value on stdin. A secret goes to the store's default
   * provider and is refused when there is none, since fnox would then keep it
   * in plain text; a value that is not secret goes to a `plain` provider when
   * the store has one, else it is kept as a secret.
   */
  async set(name: string, value: string, secret = true): Promise<BotEnvEntry> {
    if (!envNameRule.test(name)) throw new FnoxError(`${name} is not a variable name`, 400)
    await this.init()
    const toml = await this.toml()
    const providers = toml.providers ?? {}
    const fallback = typeof toml.default_provider === "string" ? toml.default_provider : undefined
    const plain = Object.keys(providers).find((key) => providers[key]?.type === "plain")
    const provider = !secret && plain ? plain : fallback
    if (!provider || providers[provider] === undefined) {
      throw new FnoxError(
        "the bot's fnox.toml has no default_provider, so a secret would be kept in plain text; set one first",
        409,
      )
    }
    // fnox reads the value from stdin when none is given (it trims it). Not
    // `--from-file /dev/stdin`: through herdr-core the pipe cannot be opened
    // again by path.
    await this.fnox(["set", name, "--provider", provider], value)
    return { name, secret: providers[provider]?.type !== "plain", provider }
  }

  /** One entry's value, for the admin only. */
  async get(name: string): Promise<string> {
    await this.known(name)
    const ran = await this.fnox(["get", name])
    return ran.stdout.replace(/\n$/, "")
  }

  async remove(name: string): Promise<void> {
    await this.known(name)
    await this.fnox(["remove", name])
  }

  /**
   * What makes a bot's process get its environment: `fnox exec --` in front
   * of its command, and fnox's own environment. Undefined when the bot has no
   * store, so it starts with none.
   */
  async launch(): Promise<
    { argv: ReadonlyArray<string>; env: Record<string, string> } | undefined
  > {
    if (!(await this.exists())) return undefined
    await this.place.prepare?.()
    // fnox's settings go on the command line through `env`, not as the
    // terminal's environment: a bot starts from the person's login shell,
    // whose profile may set them too (FNOX_AGE_KEY_FILE) and would win.
    const settings = Object.entries(this.place.env).map(([key, value]) => `${key}=${value}`)
    return {
      argv: [
        ...(settings.length > 0 ? ["env", ...settings] : []),
        ...this.place.fnox,
        "-c",
        this.place.config,
        "exec",
        "--",
      ],
      env: {},
    }
  }
}

/** fnox on this machine, in a bot's folder: its own key, never the person's global config. */
export function hostPlace(options: {
  folder: string
  keyFile: string
  /** An empty folder, so fnox loads no global config of the person who runs throne. */
  configDir: string
  fnox?: string
}): FnoxPlace {
  const env = {
    FNOX_CONFIG_DIR: options.configDir,
    FNOX_AGE_KEY_FILE: options.keyFile,
    FNOX_NON_INTERACTIVE: "1",
  }
  const fnox = options.fnox ?? "fnox"
  const file = join(options.folder, "fnox.toml")
  return {
    config: file,
    fnox: [fnox],
    env,
    readStore: () => readFile(file, "utf8").catch(() => undefined),
    writeStore: async (text) => {
      await writeFile(file, text, { mode: 0o600, flag: "wx" })
      await chmod(file, 0o600)
    },
    prepare: async () => {
      await mkdir(options.configDir, { recursive: true, mode: 0o700 })
    },
    run: async (args, stdin) => {
      const child = Bun.spawn([fnox, ...args], {
        cwd: options.folder,
        env: { ...process.env, ...env },
        stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
        stdout: "pipe",
        stderr: "pipe",
      })
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      return { code, stdout, stderr }
    },
  }
}

/** Finds fnox on a machine: on its PATH, else where `mise use -g fnox` and throne put it. */
const findFnox = 'f=$(command -v fnox || echo "$HOME/.local/bin/fnox"); exec "$f" "$@"'

/**
 * fnox on the machine a bot runs on, in its folder there, driven through
 * herdr-core: fnox's own default key (`~/.config/fnox/age.txt` there), which
 * `identity` installs when that machine has none, and the store file read
 * and written there.
 */
export function remotePlace(folder: BotFolder, identity: () => Promise<string>): FnoxPlace {
  const env = { FNOX_NON_INTERACTIVE: "1" }
  const fnox = ["sh", "-c", findFnox, "fnox"]
  return {
    config: `${folder.path.replace(/\/+$/, "")}/fnox.toml`,
    fnox,
    env,
    prepare: async () => {
      // The bot's own key, on stdin, only where there is none yet.
      const ran = await folder.exec(
        [
          "sh",
          "-c",
          'k="$HOME/.config/fnox/age.txt"; test -e "$k" && exit 0; umask 077 && mkdir -p "$(dirname "$k")" && cat > "$k"',
        ],
        `${await identity()}\n`,
      )
      if (ran.code !== 0) throw new FnoxError(`could not give ${folder.machine} the bot's age key`)
    },
    run: (args, stdin) => folder.exec([...fnox, ...args], stdin, env),
    readStore: () => folder.read("fnox.toml"),
    writeStore: (text) => folder.write("fnox.toml", text),
  }
}
