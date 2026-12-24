import { shareErrors } from "@throne/protocol"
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
export const excluded = (name: string) =>
  /^(?:\.|node_modules$|.*\.(?:env|pem|key|p12|pfx|jks|keystore|tfstate|tfvars|sqlite3?|db|kdbx)$|id_(?:rsa|ed25519|ecdsa|dsa)|credentials.*\.json$|secrets?\.|(?:credentials|token|npmrc)$)/i.test(
    name,
  )
async function paths(call: Call, source: Source, skipped: string[]) {
  if (!source.folder && excluded(posix.basename(source.path))) throw Error(shareErrors.privateFile)
  if (!source.folder) return ["index.html"]
  const files: string[] = []
  if (source.host) {
    const r = await call<{ stdout: string }>("machine.exec", {
      on: source.host,
      argv: [
        "sh",
        "-c",
        `cd -- "$1" && find . -mindepth 1 \\( -name '.*' -o -name node_modules \\) -prune -print0 -o -type f -print0 | head -z -n 2001`,
        "sh",
        source.path,
      ],
      timeout: 15,
    })
    for (const path of Buffer.from(r.stdout, "base64").toString().split("\0"))
      if (path.startsWith("./") && !path.split("/").includes("..")) {
        const relative = path.slice(2)
        ;(relative.split("/").some(excluded) ? skipped : files).push(relative)
        if (files.length + skipped.length > 2000) throw Error(shareErrors.tooMany)
      }
  } else {
    const dirs = [""]
    while (dirs.length) {
      const dir = dirs.pop()!
      for await (const entry of await opendir(posix.join(source.path, dir))) {
        const path = posix.join(dir, entry.name)
        if (excluded(entry.name) || entry.isSymbolicLink()) {
          skipped.push(path)
          if (skipped.length > 2000) throw Error(shareErrors.tooMany)
          continue
        }
        if (entry.isDirectory()) dirs.push(path)
        if (entry.isFile()) files.push(path)
        if (files.length > 500) throw Error(shareErrors.fileCount)
      }
    }
  }
  if (!files.includes("index.html") || files.length > 500) throw Error(shareErrors.index)
  return files.sort()
}
export async function inventory(call: Call, source: Source) {
  const skipped: string[] = [],
    entries = []
  let total = 0
  for (const path of await paths(call, source, skipped)) {
    const file = await openBytes(
      call,
      source.host ?? null,
      source.folder ? posix.join(source.path, path) : source.path,
      source.folder ? source.path : undefined,
    )
    if (!file) throw Error(shareErrors.missing)
    const size = file.size
    if (size > 25 * 1024 ** 2 || (total += size) > 100 * 1024 ** 2) throw Error(shareErrors.size)
    entries.push({ path, file, size })
  }
  return { entries, skipped, total }
}
export async function publish(call: Call, source: Source, edge: Edge) {
  const { entries, skipped } = await inventory(call, source)
  const blobs = new Map<string, Uint8Array>(),
    files = []
  for (const { path, file, size } of entries) {
    const bytes = size ? await file.read(0, size - 1) : new Uint8Array()
    if (bytes.length !== size) throw Error(shareErrors.fileChanged)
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
    if (!body) throw Error(shareErrors.manifest)
    await edge.post("blob/" + hash, body)
  }
  await edge.post("publish", { version })
  return { version, skipped }
}
