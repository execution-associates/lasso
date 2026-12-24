// Throne's side of an SDK agent (runner.ts): its folder under throne's state,
// the spec and key it starts from, the messages and interrupts throne sends it,
// and the events throne streams to the Chat view.
import { randomBytes } from "node:crypto"
import { chmod, mkdir, open, readFile, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import type { SdkSpec, SdkState } from "./runner.ts"

/** Where SDK agents keep their files. */
export const sdkRoot = (): string => process.env.THRONE_SDK_DIR ?? join(homedir(), ".throne", "sdk")

export const sdkDir = (id: string): string => {
  if (!/^[a-z0-9]{6,32}$/.test(id)) throw new Error("not an SDK agent id")
  return join(sdkRoot(), id)
}

export const newSdkId = (): string => randomBytes(8).toString("hex")

/** Writes what the runner starts from; the key goes in a file only the user reads, removed once read. */
export async function prepareSdkAgent(id: string, spec: SdkSpec, key: string): Promise<string> {
  const dir = sdkDir(id)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
  await writeFile(join(dir, "spec.json"), JSON.stringify(spec), { mode: 0o600 })
  await writeFile(join(dir, "key"), key, { mode: 0o600 })
  return dir
}

export async function sdkState(id: string): Promise<SdkState | undefined> {
  try {
    return JSON.parse(await readFile(join(sdkDir(id), "state.json"), "utf8")) as SdkState
  } catch {
    return undefined
  }
}

export async function sdkSpec(id: string): Promise<SdkSpec | undefined> {
  try {
    return JSON.parse(await readFile(join(sdkDir(id), "spec.json"), "utf8")) as SdkSpec
  } catch {
    return undefined
  }
}

export class SdkUnreachable extends Error {}

/** Sends the runner one command over its control socket. */
export async function sendSdk(
  id: string,
  command: { readonly type: "user"; readonly text: string } | { readonly type: "interrupt" },
): Promise<void> {
  const path = join(sdkDir(id), "control.sock")
  await new Promise<void>((resolve, reject) => {
    void Bun.connect({
      unix: path,
      socket: {
        open: (socket) => {
          socket.write(`${JSON.stringify(command)}\n`)
          socket.end()
          resolve()
        },
        connectError: () => reject(new SdkUnreachable("the agent is not running")),
        data: () => undefined,
      },
    }).catch(() => reject(new SdkUnreachable("the agent is not running")))
  })
}

export interface SdkEvents {
  /** The SDK messages since `after`, as written. */
  readonly events: ReadonlyArray<unknown>
  /** Where the next read starts: a byte offset in events.jsonl. */
  readonly next: number
}

/** The runner's messages written after byte `after`, whole lines only, at most `limit` bytes. */
export async function readSdkEvents(
  id: string,
  after: number,
  limit = 1 << 20,
): Promise<SdkEvents> {
  const file = join(sdkDir(id), "events.jsonl")
  const size = await stat(file).then(
    (one) => one.size,
    () => 0,
  )
  if (after >= size) return { events: [], next: Math.min(after, size) }
  const handle = await open(file, "r")
  try {
    const length = Math.min(size - after, limit)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, after)
    const text = buffer.toString("utf8")
    const end = text.lastIndexOf("\n")
    if (end < 0) return { events: [], next: after }
    const events = text
      .slice(0, end)
      .split("\n")
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as unknown]
        } catch {
          return []
        }
      })
    return { events, next: after + Buffer.byteLength(text.slice(0, end + 1)) }
  } finally {
    await handle.close()
  }
}
