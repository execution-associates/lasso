import { opendir } from "node:fs/promises"
import { posix } from "node:path"
import { openBytes } from "./file-media.ts"
import type { Call } from "./files.ts"
import type { PageEventsConfig } from "./page-event-types.ts"
import { digest, type Edge } from "./share-edge.ts"
export type Source = {
  path: string
  folder?: boolean
  host?: string | null
  events?: PageEventsConfig
  title: string
}
async function paths(call: Call, source: Source) {
  if (!source.folder) return ["index.html"]
  const files: string[] = []
  if (source.host) {
    const r = await call<{ stdout: string }>("machine.exec", {
      on: source.host,
      argv: [
        "sh",
        "-c",
        `cd -- "$1" && find . -mindepth 1 \\( -name '.*' -o -name node_modules \\) -prune -o -type f -print0 | head -z -n 501`,
        "sh",
        source.path,
      ],
      timeout: 15,
    })
    for (const path of Buffer.from(r.stdout, "base64").toString().split("\0"))
      if (path.startsWith("./") && !path.split("/").includes("..")) files.push(path.slice(2))
  } else {
    const dirs = [""]
    while (dirs.length) {
      const dir = dirs.pop()!
      for await (const entry of await opendir(posix.join(source.path, dir))) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue
        const path = posix.join(dir, entry.name)
        if (entry.isDirectory()) dirs.push(path)
        if (entry.isFile()) files.push(path)
        if (files.length > 500) throw Error("A Page can have up to 500 files.")
      }
    }
  }
  if (!files.includes("index.html") || files.length > 500)
    throw Error("Use a folder with index.html and at most 500 files.")
  return files.sort()
}
export async function publish(call: Call, source: Source, edge: Edge) {
  const blobs = new Map<string, Uint8Array>(),
    files = []
  let total = 0
  for (const path of await paths(call, source)) {
    const file = await openBytes(
      call,
      source.host ?? null,
      source.folder ? posix.join(source.path, path) : source.path,
      source.folder ? source.path : undefined,
    )
    if (!file) throw Error("A Page file is missing.")
    const size = file.size
    if (size > 25 * 1024 ** 2 || (total += size) > 100 * 1024 ** 2)
      throw Error("Keep each file under 25 MiB and the Page under 100 MiB.")
    const bytes = size ? await file.read(0, size - 1) : new Uint8Array()
    if (bytes.length !== size) throw Error("A file changed while publishing. Try again.")
    const sha256 = digest(bytes)
    blobs.set(sha256, bytes)
    files.push({ path, size, sha256 })
  }
  const { version, missing } = await edge.post<{ version: string; missing: string[] }>("manifest", {
    files,
    events: source.events ?? {},
  })
  for (const hash of missing) {
    const body = blobs.get(hash)
    if (!body) throw Error("Invalid Worker manifest response.")
    await edge.post("blob/" + hash, body)
  }
  await edge.post("publish", { version })
  return version
}
