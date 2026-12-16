import { Schema as S } from "effect"
import { DOC_TOOLS } from "../../../mod/hooks/docs.ts"
import { action, ActionError, type LassoAction } from "./actions.ts"
import type { DocAccess, DocLevel } from "./doc-access.ts"
import { DocError, type DocMeta, type DocStore } from "./docs.ts"
import { gatewayContext } from "./gateway/http.ts"

const rank = { none: 0, view: 1, edit: 2, manage: 3 }
const optional = S.optionalKey
const one = S.Struct({ id: S.String })

function route(name: string) {
  const spec = DOC_TOOLS.find((tool) => tool.name === name)
  if (!spec) throw new Error(`missing Doc tool ${name}`)
  return { name, method: spec.method, path: spec.path, description: spec.description }
}

// The listener has admitted the owner. Terminal metadata is only for authorship,
// never a grant. Prefer the session identity when the caller supplied one.
function author(caller: string, terminal?: string) {
  const principal = gatewayContext.getStore()?.principal
  const address = principal?.startsWith("agent:") ? principal.slice(6) : terminal
  const agent = address && /^(?:[\w.-]+\/)?t[0-9a-z]{1,32}$/.test(address) ? address : null
  const source = principal?.startsWith("bot:") ? principal : agent && `agent:${agent}`
  return { agent, by: source ? `${caller}/${source}` : caller }
}

function snapshotNumber(raw: string | number) {
  const n = Number(raw)
  if (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(n) || n < 1)
    throw new ActionError("expected a positive snapshot number")
  return n
}

export function docActions({
  docs,
  access,
  caller = () => "owner",
}: {
  docs: DocStore
  access: DocAccess
  caller?: () => string
}): readonly LassoAction[] {
  function reach(id: string, least: DocLevel) {
    const level = access.levelOf(caller(), id)
    if (level === "none") throw new ActionError("no such doc", 404)
    if (rank[level] < rank[least]) throw new ActionError(`requires ${least} access`, 403)
    return level
  }
  function summary(meta: DocMeta, level: DocLevel) {
    return { ...meta, owner: access.ownerName(meta.id), level, url: `/docs/${meta.id}` }
  }
  function answer(doc: DocMeta & { text: string; revision: number }) {
    return { doc: summary(doc, reach(doc.id, "view")) }
  }
  const archive = (archived: boolean) =>
    action({
      ...route(archived ? "archive_doc" : "unarchive_doc"),
      input: one,
      run: async ({ id }) => {
        reach(id, "manage")
        await docs.setArchived(id, archived)
        return answer(await docs.read(id))
      },
    })
  return [
    action({
      ...route("list_docs"),
      input: S.Struct({
        query: optional(S.String),
        archived: optional(S.Union([S.Boolean, S.Literals(["true", "false", "1", "0"])])),
      }),
      aliases: { q: "query", search: "query" },
      run: async ({ query, archived }) => {
        const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean)
        const rows = await docs.list({
          archived: archived === true || archived === "true" || archived === "1",
        })
        return {
          docs: rows.flatMap(({ text, ...meta }) => {
            const level = access.levelOf(caller(), meta.id)
            if (level === "none") return []
            if (words.length) {
              const haystack = `${meta.title}\n${text}`.toLowerCase()
              if (!words.every((word) => haystack.includes(word))) return []
            }
            return [
              {
                ...summary(meta, level),
                excerpt: text.slice(0, 700).split("\n", 14).join("\n").trimEnd(),
              },
            ]
          }),
        }
      },
    }),
    action({
      ...route("create_doc"),
      status: 201,
      input: S.Struct({
        kind: optional(S.Literal("doc")),
        title: S.String,
        text: optional(S.String),
        terminal: optional(S.String),
      }),
      strict: true,
      run: async ({ terminal, kind: _kind, ...input }) =>
        answer(await docs.create({ ...input, ...author(caller(), terminal) })),
    }),
    action({
      ...route("read_doc"),
      input: S.Struct({ id: S.String, at: optional(S.Union([S.Number, S.String])) }),
      aliases: { snapshot: "at", version: "at" },
      run: async ({ id, at }) => {
        reach(id, "view")
        return answer(await docs.read(id, at === undefined ? undefined : snapshotNumber(at)))
      },
    }),
    action({
      ...route("update_doc"),
      input: S.Struct({
        id: S.String,
        title: optional(S.String),
        text: optional(S.String),
        revision: optional(S.Number),
        terminal: optional(S.String),
      }),
      strict: true,
      run: async ({ id, terminal, ...input }) => {
        reach(id, input.title === undefined ? "edit" : "manage")
        if (input.title === undefined && input.text === undefined)
          throw new ActionError("give title or text")
        try {
          return answer(await docs.update(id, { ...input, by: author(caller(), terminal).by }))
        } catch (error) {
          if (error instanceof DocError && error.current)
            throw new ActionError(error.message, error.status, undefined, error.current)
          throw error
        }
      },
    }),
    action({
      ...route("delete_doc"),
      input: one,
      run: async ({ id }) => {
        reach(id, "manage")
        await docs.remove(id, author(caller()).by)
        return { ok: true }
      },
    }),
    archive(true),
    archive(false),
    action({
      ...route("list_doc_history"),
      input: one,
      run: async ({ id }) => {
        reach(id, "view")
        return { kind: "doc", snapshots: await docs.snapshots(id) }
      },
    }),
    action({
      ...route("restore_doc"),
      input: S.Struct({ id: S.String, at: S.Number }),
      aliases: { n: "at", version: "at", snapshot: "at" },
      run: async ({ id, at }) => {
        reach(id, "manage")
        return answer(await docs.restore(id, snapshotNumber(at), author(caller()).by))
      },
    }),
  ]
}
