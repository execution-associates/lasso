// The mod and the standalone omp extension share this table. Throne embeds
// the data in the extension so it can run without the checkout or the mod.
const id = { type: "string", description: "Doc id from list_docs." }
const title = { type: "string" }
const text = { type: "string", description: "The whole Markdown document." }
const at = { type: "integer", description: "Snapshot number from list_doc_history." }
const markdown =
  "Markdown is limited to 512 KiB and encoded Yjs state to 4 MiB. Inline HTML stays literal text. Separate images from text with blank lines, including ![Title](page:<id>)."

function tool(
  name: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  description: string,
  properties: Record<string, object> = { id },
  required: string[] = ["id"],
) {
  return {
    name,
    method,
    path,
    description,
    inputSchema: {
      type: "object" as const,
      properties,
      required,
      ...(name === "update_doc" ? { dependentRequired: { text: ["revision"] } } : {}),
      additionalProperties: false,
    },
  }
}

export const DOC_TOOLS = [
  tool(
    "list_docs",
    "GET",
    "docs",
    "List collaborative Docs with excerpts. Match every query word in the title or text. Set archived to true to list only archived Docs.",
    { query: { type: "string" }, archived: { type: "boolean" } },
    [],
  ),
  tool(
    "create_doc",
    "POST",
    "docs",
    `Create a collaborative Doc from Markdown. Use kind doc. ${markdown}`,
    { kind: { type: "string", enum: ["doc"] }, title, text },
    ["title"],
  ),
  tool(
    "read_doc",
    "GET",
    "docs/:id",
    "Read canonical Markdown and revision. If projectionStale is true, retry before editing. With at, revision identifies a historical snapshot and currentRevision identifies the live Doc. Use restore_doc to restore a snapshot.",
    { id, at },
  ),
  tool(
    "update_doc",
    "PATCH",
    "docs/:id",
    `Rename a Doc or submit its whole Markdown. For text, read_doc first and supply its positive integer revision. A title alone needs no revision. Changes to separate blocks merge. On conflict, reapply your changes to the returned current text and retry with its revision. ${markdown}`,
    {
      id,
      title,
      text,
      revision: {
        type: "integer",
        minimum: 1,
        description: "Required with text. Read the live Doc first with read_doc.",
      },
    },
  ),
  tool(
    "delete_doc",
    "DELETE",
    "docs/:id",
    "Permanently delete a Doc and its history. Use archive_doc to keep it accessible by id.",
  ),
  tool(
    "archive_doc",
    "POST",
    "docs/:id/archive",
    "Move a Doc to the archive. It stays readable and editable by id.",
  ),
  tool("unarchive_doc", "POST", "docs/:id/unarchive", "Return an archived Doc to the active list."),
  tool(
    "list_doc_history",
    "GET",
    "docs/:id/history",
    "List Markdown snapshots oldest first. Use a snapshot number with read_doc or restore_doc.",
  ),
  tool(
    "restore_doc",
    "POST",
    "docs/:id/restore",
    "Restore a Markdown snapshot as an edit and retain the previous content in history.",
    { id, at },
    ["id", "at"],
  ),
]

/** Send only declared fields. In particular the terminal comes from the session. */
export function docRequest(
  spec: (typeof DOC_TOOLS)[number],
  args: Record<string, unknown>,
  terminal: string | null,
) {
  if (
    spec.name === "update_doc" &&
    (args.text !== undefined || args.revision !== undefined) &&
    (!Number.isSafeInteger(args.revision) || Number(args.revision) < 1)
  )
    throw new Error(
      "Read the Doc first with read_doc and pass its positive integer revision with text",
    )
  const fields: Record<string, unknown> = {}
  const query: string[] = []
  for (const key of Object.keys(spec.inputSchema.properties)) {
    if (key === "id" || args[key] === undefined) continue
    if (spec.method === "GET") query.push(`${key}=${encodeURIComponent(String(args[key]))}`)
    else fields[key] = args[key]
  }
  const docId = String(args.id ?? "").trim()
  if (spec.path.includes(":id") && !/^doc_[A-Za-z0-9_-]{1,64}$/.test(docId))
    throw new Error("Expected a Doc id from list_docs")
  if (terminal && (spec.name === "create_doc" || spec.name === "update_doc"))
    fields.terminal = terminal
  return {
    path: `/api/${spec.path.replace(":id", docId)}${query.length ? `?${query.join("&")}` : ""}`,
    method: spec.method,
    ...(spec.method === "GET" ? {} : { body: JSON.stringify(fields) }),
  }
}
