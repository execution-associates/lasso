import { parseMarkdown, toMarkdown } from "@throne/docs"
import * as Y from "yjs"
import { computeRevision, createReplica, type DocTask } from "./docs-merge.ts"

function replica(state: Uint8Array) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state)
  return doc
}
function run(task: DocTask) {
  switch (task.op) {
    case "revision":
      return computeRevision(task)
    case "create":
      return createReplica(task.markdown)
    case "parse":
      return parseMarkdown(task.markdown).toJSON()
    case "project":
      return toMarkdown(replica(task.state).getXmlFragment("rich"))
  }
}

globalThis.addEventListener("message", ({ data }: MessageEvent<DocTask>) => {
  try {
    postMessage({ result: run(data) })
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : "Invalid Doc" })
  }
})
