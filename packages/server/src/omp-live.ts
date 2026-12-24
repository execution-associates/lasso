// The extension runs inside the local omp process. Embed its source in the
// binary, as the installed throne has no checkout to load it from.
import { mkdir, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { API_TOOLS } from "../../../mod/hooks/api-tools.ts"
import { DOC_TOOLS } from "../../../mod/hooks/docs.ts"
import asks from "./omp-asks.js" with { type: "text" }
import extension from "./omp-extension.js" with { type: "text" }
import type { LiveRead } from "./tap.ts"
import { terminalHeader } from "@throne/protocol"

const directory = (home: string) => join(home, ".throne", "omp", "chat")

/** One complete, private extension, even when two agents start together. */
export async function prepareOmpExtension(home = process.env.HOME ?? homedir()): Promise<string> {
  const dir = directory(home)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, "throne.js")
  const temp = `${path}.${crypto.randomUUID()}`
  await writeFile(
    temp,
    `const DOC_TOOLS = ${JSON.stringify(DOC_TOOLS)}\nconst API_TOOLS = ${JSON.stringify(API_TOOLS)}\n${asks}\n${extension}`,
    {
      mode: 0o600,
    },
  )
  await rename(temp, path)
  return path
}

interface OmpRead extends LiveRead {
  readonly file?: string
  readonly prompt?: string
}

/** Only the foreground process on this machine can supply this terminal's stream. */
export async function readOmp(
  home: string,
  terminal: string,
  pid: number,
  after?: number,
): Promise<OmpRead | undefined> {
  const url = after === undefined ? "http://omp/session" : `http://omp/stream?after=${after}`
  try {
    const response = await fetch(url, {
      unix: join(directory(home), `${pid}.sock`),
      headers: { ...terminalHeader(terminal) },
      signal: AbortSignal.timeout(1000),
      redirect: "error",
    } as RequestInit)
    return response.ok ? ((await response.json()) as OmpRead) : undefined
  } catch {
    // Started without the extension, still starting, or already gone.
    return undefined
  }
}
