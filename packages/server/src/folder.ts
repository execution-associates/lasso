// A bot's folder, wherever it is: on this machine, read and written with the
// file system, or on another machine herdr-core reaches (over ssh), read and
// written through herdr-core's `machine.exec` there. Everything lasso keeps
// in a bot's folder (its .mcp.json, its fnox store, the relay, the mod) goes
// through this, so a bot on another machine is a bot like any other.
import { spawn } from "node:child_process"
import { chmod, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

export type Call = <T>(method: string, params: Record<string, unknown>) => Promise<T>

export interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export interface BotFolder {
  /** The folder, as a path on its own machine. */
  readonly path: string
  /** Its machine, as herdr-core names it; null for this one. */
  readonly machine: string | null
  /** A file under the folder as text, or undefined when there is none. */
  read(relative: string): Promise<string | undefined>
  /** Writes a file under the folder whole, through a temporary one, making folders. */
  write(relative: string, data: string | Uint8Array, mode?: number): Promise<void>
  /** The names of the folders directly in a folder under it; none when it is missing. */
  folders(relative: string): Promise<ReadonlyArray<string>>
  /** Unpacks a tar archive into a folder under it, replacing what was there. */
  unpack(relative: string, tar: Uint8Array): Promise<void>
  /** Runs a program there, in the folder: argv as given, stdin when given. */
  exec(
    argv: ReadonlyArray<string>,
    stdin?: string | Uint8Array,
    env?: Record<string, string>,
  ): Promise<Ran>
}

const bytes = (data: string | Uint8Array): Uint8Array =>
  typeof data === "string" ? new TextEncoder().encode(data) : data

const run = (
  argv: ReadonlyArray<string>,
  options: { cwd?: string; stdin?: Uint8Array; env?: Record<string, string> } = {},
): Promise<Ran> =>
  new Promise((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    })
    const out: Array<Buffer> = []
    const err: Array<Buffer> = []
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk))
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk))
    child.on("error", (error) => resolve({ code: 127, stdout: "", stderr: error.message }))
    child.on("close", (code) =>
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    )
    // A program that exits without reading its input closes the pipe first
    // (EPIPE): its exit code is the answer, not the failed write.
    child.stdin.on("error", () => undefined)
    child.stdin.end(options.stdin ? Buffer.from(options.stdin) : undefined)
  })

/** A folder on this machine. */
export function localFolder(path: string): BotFolder {
  return {
    path,
    machine: null,
    read: (relative) => readFile(join(path, relative), "utf8").catch(() => undefined),
    write: async (relative, data, mode = 0o600) => {
      const file = join(path, relative)
      await mkdir(dirname(file), { recursive: true })
      const temporary = `${file}.${process.pid}.tmp`
      await writeFile(temporary, bytes(data), { mode })
      await chmod(temporary, mode)
      await rename(temporary, file)
    },
    folders: async (relative) =>
      (await readdir(join(path, relative), { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
    unpack: async (relative, tar) => {
      const target = join(path, relative)
      await mkdir(target, { recursive: true })
      const ran = await run(["tar", "-x", "-f", "-", "-C", target], { stdin: tar })
      if (ran.code !== 0) throw new Error(`unpacking into ${target}: ${ran.stderr.trim()}`)
    },
    exec: (argv, stdin, env) =>
      run(argv, {
        cwd: path,
        ...(stdin === undefined ? {} : { stdin: bytes(stdin) }),
        ...(env ? { env } : {}),
      }),
  }
}

const decode = (base64: string | undefined): string =>
  Buffer.from(base64 ?? "", "base64").toString("utf8")

/** Each path is given as an argument, never put into the shell line. */
const writeLine =
  'umask 077 && mkdir -p "$(dirname "$1")" && cat > "$1.lasso-tmp" && chmod "$2" "$1.lasso-tmp" && mv "$1.lasso-tmp" "$1"'

/** A folder on another machine, reached through herdr-core. */
export function remoteFolder(call: Call, machine: string, path: string): BotFolder {
  const exec: BotFolder["exec"] = async (argv, stdin, env) => {
    const ran = await call<{ code: number | null; stdout?: string; stderr?: string }>(
      "machine.exec",
      {
        on: machine,
        argv,
        cwd: path,
        timeout: 120,
        ...(stdin === undefined ? {} : { input: Buffer.from(bytes(stdin)).toString("base64") }),
        ...(env ? { env } : {}),
      },
    )
    return { code: ran.code ?? 1, stdout: decode(ran.stdout), stderr: decode(ran.stderr) }
  }
  const at = (relative: string) => `${path.replace(/\/+$/, "")}/${relative}`
  return {
    path,
    machine,
    exec,
    read: async (relative) => {
      const ran = await exec(["sh", "-c", 'test -f "$1" && cat "$1"', "sh", at(relative)])
      return ran.code === 0 ? ran.stdout : undefined
    },
    write: async (relative, data, mode = 0o600) => {
      const ran = await exec(["sh", "-c", writeLine, "sh", at(relative), mode.toString(8)], data)
      if (ran.code !== 0) {
        throw new Error(
          `writing ${at(relative)} on ${machine}: ${ran.stderr.trim() || `exit ${ran.code}`}`,
        )
      }
    },
    folders: async (relative) => {
      const ran = await exec([
        "sh",
        "-c",
        'cd "$1" 2>/dev/null && for f in */; do [ -d "$f" ] && printf "%s\\n" "${f%/}"; done',
        "sh",
        at(relative),
      ])
      return ran.code === 0 ? ran.stdout.split("\n").filter((one) => one !== "") : []
    },
    unpack: async (relative, tar) => {
      const ran = await exec(
        ["sh", "-c", 'rm -rf "$1" && mkdir -p "$1" && tar -x -f - -C "$1"', "sh", at(relative)],
        tar,
      )
      if (ran.code !== 0) {
        throw new Error(`unpacking into ${at(relative)} on ${machine}: ${ran.stderr.trim()}`)
      }
    },
  }
}

/** A folder on this machine as a tar archive, for `unpack` elsewhere. */
export async function packFolder(path: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", ["-c", "-f", "-", "-C", path, "."], {
      stdio: ["ignore", "pipe", "pipe"],
    })
    const out: Array<Buffer> = []
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk))
    child.on("error", reject)
    child.on("close", (code) =>
      code === 0
        ? resolve(new Uint8Array(Buffer.concat(out)))
        : reject(new Error(`tar of ${path} failed`)),
    )
  })
}
