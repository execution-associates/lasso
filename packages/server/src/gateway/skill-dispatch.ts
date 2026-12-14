import type { Gateway } from "./catalog.ts"
import type { Caller } from "./registry.ts"
import { type Fields, object, RpcError } from "./protocol.ts"
import { complete, digest, invalid, maxBytes, page, skillExtension } from "./skills.ts"

export function declaration(info: Fields) {
  const caps = object(info.capabilities),
    settings = object(caps.extensions)[skillExtension]
  if (caps.resources && settings === object(settings)) return object(settings)
  return undefined
}
export const skillCaps = (directoryRead: boolean) => ({
  resources: {},
  extensions: { [skillExtension]: { directoryRead } },
})
// Keep ordinary skill URIs readable. Escape a native scheme into an extra
// segment so the mapping remains reversible for direct, unlisted lookups.
function prefix(id: string, uri: string) {
  const [scheme, ...rest] = uri.split("://"),
    path = rest.join("://")
  const marker = scheme === "skill" && !path.startsWith("~") ? "" : `~${scheme}/`
  return `skill://${id}/${marker}${path}`
}
function originalUri(suffix: string) {
  const marker = /^~([a-zA-Z][a-zA-Z0-9+.-]*)\/(.+)$/.exec(suffix)
  return check(marker ? `${marker[1]}://${marker[2]}` : `skill://${suffix}`)
}
function check(uri: unknown): string {
  if (typeof uri !== "string" || !/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.test(uri) || /[?#\\]/.test(uri))
    throw invalid()
  try {
    for (const segment of uri.slice(uri.indexOf("://") + 3).split("/")) {
      const decoded = decodeURIComponent(segment)
      if (!decoded || decoded === "." || decoded === ".." || /[/\\\0]/.test(decoded))
        throw invalid()
    }
  } catch {
    throw invalid()
  }
  return uri
}
type Method = "skills/get" | "skills/list" | "resources/read" | "resources/directory/read"
function upstream(gateway: Gateway, caller: Caller, id: string) {
  const signal = AbortSignal.timeout(15000)
  const call = (method: Method, params: Fields, limit?: number) =>
    gateway.invoke(caller, id, method, params, undefined, undefined, signal, limit)
  async function read(uri: string, remaining = maxBytes) {
    const result = await call("resources/read", { uri }, Math.ceil((remaining * 4) / 3) + 65536)
    if (!Array.isArray(result.contents) || result.contents.length !== 1) throw invalid()
    const item = object(result.contents[0])
    if (item.uri !== uri) throw invalid()
    if (
      (typeof item.text === "string" && Buffer.byteLength(item.text) > remaining) ||
      (typeof item.blob === "string" && item.blob.length > Math.ceil(remaining / 3) * 4)
    )
      throw invalid()
    const bytes =
      typeof item.text === "string"
        ? Buffer.from(item.text)
        : typeof item.blob === "string"
          ? Buffer.from(item.blob, "base64")
          : undefined
    if (!bytes || bytes.length > remaining) throw invalid()
    return { content: { ...item, uri: prefix(id, uri) }, bytes }
  }
  async function rewrite(skill: Fields) {
    const original = check(skill.uri),
      uri = prefix(id, original),
      base = original.slice(0, -8)
    if (
      !original.endsWith("/SKILL.md") ||
      base.split("/").at(-2) !== object(skill.frontmatter).name
    )
      throw invalid()
    if (skill.resources === "dynamic") return { ...skill, uri }
    if (!Array.isArray(skill.resources) || skill.resources.length > 512) throw invalid()
    const files = new Set<string>()
    for (const row of skill.resources) {
      const file = check(object(row).uri)
      if (!file.startsWith(base) || files.has(file)) throw invalid()
      files.add(file)
    }
    if (!files.has(original)) throw invalid()
    const resources = []
    let size = 0
    for (const file of files) {
      const { content, bytes } = await read(file, maxBytes - size)
      size += bytes.length
      if (size > maxBytes) throw invalid()
      resources.push(digest(content.uri, bytes))
    }
    return { ...skill, uri, resources }
  }
  return {
    async list() {
      const entries: Fields[] = [],
        seen = new Set<string>()
      let cursor: unknown
      do {
        const result = await call("skills/list", cursor ? { cursor } : {})
        if (!Array.isArray(result.skills)) throw invalid()
        for (const skill of result.skills) {
          try {
            entries.push(await rewrite(object(skill)))
          } catch (error) {
            if (!(error instanceof RpcError && error.code === -32602)) throw error
          }
        }
        cursor = result.nextCursor
        if (cursor) {
          if (typeof cursor !== "string" || seen.has(cursor)) throw invalid()
          seen.add(cursor)
        }
      } while (cursor)
      return entries
    },
    async get(method: Exclude<Method, "skills/list">, params: Fields, uri: string) {
      if (method === "resources/read") return { ...complete, contents: [(await read(uri)).content] }
      const result = await call(method, { ...params, uri })
      if (method === "skills/get") {
        const skill = object(result.skill)
        if (skill.uri !== uri) throw invalid()
        return { ...complete, skill: await rewrite(skill) }
      }
      if (!Array.isArray(result.resources)) throw invalid()
      return {
        ...result,
        ...complete,
        resources: result.resources.map((row) => ({
          ...object(row),
          uri: prefix(id, check(object(row).uri)),
        })),
      }
    },
  }
}
const manifests = new WeakMap<Fields, { until: number; entries: Promise<Fields[]> }>()
export async function skillDispatch(
  gateway: Gateway,
  caller: Caller,
  method: Method,
  params: Fields,
  localOnly: boolean,
  direct?: string,
): Promise<Fields> {
  if (direct) {
    const info = (await gateway.visible(caller, direct))[0]?.data.info
    const settings = info && declaration(info)
    if (!settings || (method === "resources/directory/read" && settings.directoryRead !== true))
      throw new RpcError(-32601, "Method not found")
    return gateway.invoke(caller, direct, method, params)
  }
  // An upstream id may equal a local skill name. Give the local tree a
  // distinct authority in that case so even nested supporting files cannot
  // intercept reads from an upstream with a matching path.
  const reserved = new Set(localOnly ? [] : gateway.registry.all().map((s) => s.id))
  await gateway.skills.list()
  const mapLocal = (item: Fields): Fields => ({
    ...item,
    uri: String(item.uri).replace("skill://", "skill://_local/"),
  })
  function localEntry(entry: Fields) {
    if (!reserved.has(String(object(entry.frontmatter).name))) return entry
    return { ...mapLocal(entry), resources: (entry.resources as Fields[]).map(mapLocal) }
  }
  if (method === "skills/list") {
    const entries: Fields[] = []
    if (!localOnly) {
      const rows = (await gateway.visible(caller)).filter((row) => declaration(row.data.info))
      const remote = await Promise.all(
        rows.map(async ({ server, data }) => {
          let cached = manifests.get(data.info)
          if (!cached || cached.until < Date.now()) {
            const entries = upstream(gateway, caller, server.id).list()
            cached = { until: Date.now() + 60000, entries }
            manifests.set(data.info, cached)
          }
          try {
            const entries = await cached.entries
            return entries
          } catch {
            if (manifests.get(data.info) === cached) manifests.delete(data.info)
            return []
          }
        }),
      )
      const allowed = gateway.registry.permissions(caller)
      const enabled = new Set(
        gateway.registry
          .all()
          .filter((s) => s.enabled && allowed(s.id))
          .map((s) => s.id),
      )
      for (const [i, items] of remote.entries())
        if (enabled.has(rows[i]!.server.id)) for (const entry of items) entries.push(entry)
    }
    const visible = gateway.skills.visible(caller.principal).map((row) => localEntry(row.entry!))
    return page("skills", visible.concat(entries), params.cursor)
  }
  const requested = check(params.uri)
  if (!requested.startsWith("skill://")) throw invalid()
  const escaped = requested.startsWith("skill://_local/")
  const uri = escaped ? requested.replace("skill://_local/", "skill://") : requested
  for (const row of gateway.skills.visible(caller.principal)) {
    if (escaped !== reserved.has(row.view.name)) continue
    if (method === "skills/get" && row.entry?.uri === uri)
      return { ...complete, skill: localEntry(row.entry) }
    if (method === "resources/read" && row.files.has(uri))
      return { ...complete, contents: [{ ...row.files.get(uri), uri: requested }] }
    const children = row.directories.get(uri)
    if (method === "resources/directory/read" && children)
      return page("resources", escaped ? children.map(mapLocal) : children, params.cursor)
  }
  const [, id, suffix] = /^skill:\/\/([a-z0-9-]+)\/(.+)$/.exec(uri) ?? []
  if (escaped || localOnly || !id || !suffix) throw invalid()
  const info = (await gateway.visible(caller, id))[0]?.data.info
  const settings = info && declaration(info)
  if (!settings || (method === "resources/directory/read" && settings.directoryRead !== true))
    throw invalid()
  return upstream(gateway, caller, id).get(method, params, originalUri(suffix))
}
