import { rename } from "node:fs/promises"
import db from "mime-db/db.json"

// Written aside and renamed into place: the journeys' build of throne runs
// this while the share's own tests and the server read the last one, and a
// file rewritten in place is read cut short.
async function put(path: string, content: string) {
  const aside = `${path}.${process.pid}`
  await Bun.write(aside, content)
  await rename(aside, path)
}
const types: Record<string, string> = {}
for (const { extensions } of Object.values(db) as { extensions?: string[] }[]) {
  for (const ext of extensions ?? [])
    types[ext] = Bun.file(`asset.${ext}`).type || "application/octet-stream"
}
async function bundle(entry: string, define: Record<string, string> = {}) {
  const result = await Bun.build({
    entrypoints: [entry],
    format: entry.startsWith("shell") ? "iife" : "esm",
    target: "browser",
    minify: entry === "shell/doc-entry.ts",
    external: ["cloudflare:workers"],
    define,
  })
  if (!result.success || result.outputs.length !== 1)
    throw new AggregateError(result.logs, "Bundle failed")
  return result.outputs[0]!.text()
}
const script = await bundle("shell/index.ts")
const html = await Bun.file("shell/index.html").text()
const editor = await bundle("shell/doc-entry.ts", { "process.env.NODE_ENV": '"production"' })
const paper = await Bun.file("../ui/src/docs/DocPage.css").text()
const worker = await bundle("worker/index.ts", {
  DOC_JS: JSON.stringify(editor.replace(/<\/script/gi, "<\\/script")),
  DOC_CSS: JSON.stringify(paper + "\n" + (await Bun.file("shell/doc.css").text())),
  DOC_HTML: JSON.stringify(await Bun.file("shell/doc.html").text()),
  SHELL_JS: JSON.stringify(script),
  SHELL_HTML: JSON.stringify(html),
  CONTENT_TYPES: JSON.stringify(types),
})
await put("dist/worker.mjs", worker)
await put(
  "dist/manifest.json",
  JSON.stringify(
    {
      name: "lasso-share",
      main_module: "worker.mjs",
      compatibility_date: "2026-07-30",
      bindings: [
        { type: "durable_object_namespace", name: "SHARES", class_name: "Share" },
        { type: "r2_bucket", name: "FILES", bucket_name: "lasso-share" },
        { type: "send_email", name: "MAIL" },
        { type: "secret_text", name: "ACCOUNT_KEY" },
        { type: "plain_text", name: "INSTALL_ID" },
        { type: "json", name: "HOSTS" },
      ],
      migrations: { new_tag: "v1", steps: [{ new_sqlite_classes: ["Share"] }] },
    },
    null,
    2,
  ),
)
