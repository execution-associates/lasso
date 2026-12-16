import { parseMarkdown } from "@lasso/docs"

globalThis.addEventListener("message", ({ data }: MessageEvent<string>) => {
  try {
    postMessage({ doc: parseMarkdown(data).toJSON() })
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : "Invalid Markdown" })
  }
})
