import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import type { Db } from "@lasso/chat-server/pg"
import { readSecret, writeSecret } from "./secrets.ts"
import { opendir, lstat } from "node:fs/promises"
import { homedir } from "node:os"
import { join, posix } from "node:path"
import { excluded } from "./share-publish.ts"
import type { Call } from "./files.ts"

const lifetime = 30 * 60 * 1000

const webFile =
  /\.(?:html?|css|[cm]?js|json|map|csv|tsv|txt|md|xml|wasm|svg|a?png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp3|mp4|m4[av]|mov|webm|ogg|wav|flac|vtt|pdf|gltf|glb)$/i

// The share filter matches a name's start; these carry their secret further in.
const secretData =
  /(?:credential|secret|service[-_]?account|^tokens?(?=\.))[^/]*\.(?:json|csv|tsv|txt|xml|md|map)$/i

/** A home folder by its usual place, for another machine's, or the filesystem root. */
const homeLike = /^(?:\/|\/(?:home|Users)\/[^/]+|\/var\/home\/[^/]+|\/root)$/

/** Whether a single HTML file's page may load `relative` from `root`, the file's own folder. The
 * person opened one file, not the folder, so only web assets are served: nothing hidden or
 * secret-named, and nothing at all beside a file kept in a home folder or the filesystem root. */
export function besideFile(host: string | null, root: string, relative: string) {
  if (homeLike.test(root) || (host === null && root === homedir())) return false
  return (
    webFile.test(relative) &&
    !relative.split("/").some((part) => excluded(part) || secretData.test(part))
  )
}

const keyOf = (page: string, id: string) => `${page}/${id}`
const secretName = "page_assets_hmac"

// A restart preserves the frame URL. Only a shell that has polled this process
// makes a URL live, even when the same database serves more than one lasso.
export class PageTokens {
  readonly #secret: Buffer
  private readonly live = new Map<string, { token: Buffer; until: number; nonce: string }>()

  private constructor(secret: Buffer) {
    this.#secret = secret
  }

  static async open(db: Db) {
    return db.tx(async () => {
      const saved = await readSecret(db, secretName)
      if (saved) return new PageTokens(Buffer.from(saved, "hex"))
      const key = randomBytes(32)
      await writeSecret(db, secretName, key.toString("hex"))
      return new PageTokens(key)
    })
  }

  bridgeSecret(page: string, id: string, nonce = "") {
    // Domain separation keeps the URL capability independent of the bridge.
    return createHmac("sha256", this.#secret)
      .update(JSON.stringify(["bridge", page, id, nonce]))
      .digest("hex")
  }

  revoke(page: string, id: string) {
    this.live.delete(keyOf(page, id))
  }

  mint(page: string, id: string, nonce = "", now = Date.now()) {
    for (const [key, entry] of this.live) if (entry.until <= now) this.live.delete(key)
    const key = keyOf(page, id)
    const token = createHmac("sha256", this.#secret)
      .update(JSON.stringify([page, id, nonce]))
      .digest()
    this.live.set(key, { token, nonce, until: now + lifetime })
    return token.toString("hex")
  }

  asset(request: Request, now = Date.now()) {
    if ((request.method !== "GET" && request.method !== "HEAD") || request.headers.has("upgrade"))
      return
    const match = /^\/api\/pages\/([^/]+)\/([a-z0-9]+)\/~([a-f0-9]{64})\/(.*)$/.exec(
      new URL(request.url).pathname,
    )
    if (!match) return
    try {
      const page = decodeURIComponent(match[1]!)
      const id = match[2]!
      const relative = decodeURIComponent(match[4]!)
      if (
        relative.includes("\\") ||
        relative.includes("\0") ||
        relative.split("/").some((part) => !part || part === "." || part === "..")
      )
        return
      const key = keyOf(page, id)
      const entry = this.live.get(key)
      if (!entry || !timingSafeEqual(entry.token, Buffer.from(match[3]!, "hex"))) return
      if (entry.until <= now) {
        this.live.delete(key)
        return
      }
      entry.until = now + lifetime
      return { page, id, relative, nonce: entry.nonce }
    } catch {
      return
    }
  }
}

const byStore = new WeakMap<Db, Promise<PageTokens>>()
export function revokePageToken(store: Db, page: string, id: string) {
  const tokens = byStore.get(store)
  if (tokens)
    store.afterCommit(() => {
      void tokens.then(
        (live) => live.revoke(page, id),
        () => {},
      )
    })
}

export function pageTokens(store: Db): Promise<PageTokens> {
  let tokens = byStore.get(store)
  if (!tokens) {
    tokens = PageTokens.open(store).catch((error: unknown) => {
      byStore.delete(store)
      throw error
    })
    byStore.set(store, tokens)
  }
  return tokens
}

/** Walk the resolved site root. Each contained target already lives in this
 * tree, so skip aliases to avoid loops, double counting and external files. */
export async function folderVersion(call: Call, host: string | null, root: string) {
  let size = 0
  let newest = 0
  if (host === null) {
    const pending = [root]
    let left = 2000
    while (pending.length && left > 0) {
      const dir = pending.pop()!
      // Some runtimes open lazily, so an unreadable folder may fail on
      // the iterator's first read as well as on opendir itself.
      try {
        for await (const entry of await opendir(dir)) {
          if (--left < 0) break
          const file = join(dir, entry.name)
          if (entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith("."))
            pending.push(file)
          if (!entry.isFile()) continue
          const stat = await lstat(file).catch(() => undefined)
          if (!stat?.isFile()) continue
          size += stat.size
          newest = Math.max(newest, stat.mtimeMs)
        }
      } catch {
        continue
      }
    }
  } else {
    // One machine round trip. Only numbers cross the wire, never filenames.
    const script = `cd -- "$1" && find . -mindepth 1 \\( -type d \\( -name '.*' -o -name node_modules \\) -prune \\) -o -type f -printf '%s %T@\\n' | head -n 2000`
    const result = await call<{ stdout: string }>("machine.exec", {
      on: host,
      argv: ["sh", "-c", script, "sh", root],
      timeout: 15,
    })
    for (const line of Buffer.from(result.stdout, "base64").toString().trim().split("\n")) {
      const [bytes, time] = line.split(" ")
      if (!time) continue
      size += Number(bytes)
      newest = Math.max(newest, Number(time) * 1000)
    }
  }
  return `${size}-${newest}`
}
