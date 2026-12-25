import type { IncomingMessage } from "node:http"
import tailwindcss from "@tailwindcss/vite"
import { writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { build, type Plugin, type ProxyOptions, type Rolldown } from "vite"
import { defineConfig } from "vitest/config"
import { isXtermModule, splitGlyphRuns } from "./src/terminal/xtermRuns.ts"

// `bun run dev` (scripts/dev.ts): Vite serves the UI with hot reload inside
// the dev sandbox and passes everything the UI asks of its own origin (/api,
// the terminal websockets under /ws) to a running throne, by default the one
// on this machine's local listener, reached through the sandbox's `backend`
// device. THRONE_BACKEND overrides it.
const backend = process.env.THRONE_BACKEND || "http://127.0.0.1:8390"

/**
 * throne's local guard wants a Host that names its machine and an Origin equal
 * to that Host. The browser is on the tailnet name, so the proxy speaks for
 * it as the backend's own page (changeOrigin sets Host) — but only for a
 * request that really came from this dev page: a foreign Origin is passed on
 * as it is, and throne refuses it as it would without the proxy.
 */
const sameOrigin = (request: IncomingMessage) => {
  const origin = request.headers.origin
  if (origin === undefined) return false
  try {
    return new URL(origin).host === request.headers.host
  } catch {
    return false
  }
}

const route = (ws: boolean): ProxyOptions => ({
  target: backend,
  changeOrigin: true,
  ws,
  configure: (proxy) => {
    const speakFor = (
      proxied: { setHeader: (k: string, v: string) => void },
      request: IncomingMessage,
    ) => {
      if (sameOrigin(request)) proxied.setHeader("origin", new URL(backend).origin)
    }
    proxy.on("proxyReq", speakFor)
    proxy.on("proxyReqWs", speakFor)
    // An interrupted stream closes without 'end', so pipe() leaves the browser
    // waiting forever. Finish the SSE response to trigger EventSource's retry.
    proxy.on("proxyRes", (upstream, _request, response) => {
      if (!upstream.headers["content-type"]?.startsWith("text/event-stream")) return
      upstream.once("close", () => {
        if (!upstream.complete && !response.destroyed) response.end()
      })
    })
  },
})

/**
 * Text after a border glyph gets the terminal's contrast rule (xtermRuns.ts).
 * A build that never met xterm's module fails, so the fix cannot drop out
 * unseen.
 */
const xtermGlyphRuns = (): Plugin => {
  let building = false
  let applied = false
  return {
    name: "throne:xterm-glyph-runs",
    enforce: "pre",
    configResolved(config) {
      building = config.command === "build"
    },
    transform(code, id) {
      if (!isXtermModule(id)) return null
      applied = true
      return { code: splitGlyphRuns(code), map: null }
    },
    buildEnd(error) {
      if (building && !error && !applied) {
        this.error("xterm's module was not built: splitGlyphRuns (xtermRuns.ts) did not run")
      }
    },
  }
}

/** A built page with its script and style in it. */
const oneFile = (files: ReadonlyArray<Rolldown.OutputAsset | Rolldown.OutputChunk>): string => {
  const page = files.find((one) => one.fileName.endsWith(".html"))
  if (page?.type !== "asset") throw new Error("claude.html was not built")
  let html = String(page.source)
  for (const one of files) {
    if (one === page) continue
    if (one.type === "chunk") {
      // Text that would end the script element early, or open a comment in it.
      const code = one.code.replaceAll(/<(\/script|!--)/gi, "\\x3c$1")
      html = html
        .replace(/<script type="module"[^>]*><\/script>/, "")
        .replace("</body>", () => `<script type="module">${code}</script></body>`)
    } else if (one.fileName.endsWith(".css")) {
      html = html.replace(
        /<link rel="stylesheet"[^>]*href="\/assets\/[^>]*>/,
        () => `<style>${String(one.source)}</style>`,
      )
    } else throw new Error(`claude.html cannot carry ${one.fileName}`)
  }
  if (/(?:src|href)="\/assets\//.test(html))
    throw new Error("claude.html still names a file of its own")
  return html
}

/**
 * Throne's page inside Claude (src/embed) is one file, claude.html, with all its
 * code in it: the sandbox it opens in loads nothing from throne. It is built
 * beside the UI by every build of it.
 */
const claudePage = (): Plugin => {
  let outDir = ""
  return {
    name: "throne:claude-page",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    async closeBundle(error) {
      if (error) return
      const built = await build({
        configFile: false,
        root: import.meta.dirname,
        logLevel: "error",
        publicDir: false,
        plugins: [tailwindcss(), xtermGlyphRuns()],
        build: {
          target: "es2023",
          write: false,
          assetsInlineLimit: () => true,
          cssCodeSplit: false,
          modulePreload: false,
          rolldownOptions: { input: "claude.html", output: { codeSplitting: false } },
        },
      })
      const [done] = Array.isArray(built) ? built : [built]
      if (!done || !("output" in done)) throw new Error("claude.html was not built")
      await writeFile(resolve(outDir, "claude.html"), oneFile(done.output))
    },
  }
}

export default defineConfig({
  plugins: [tailwindcss(), xtermGlyphRuns(), claudePage()],
  // The dev server pre-bundles dependencies without running plugins on them;
  // xterm is left out so xtermGlyphRuns reaches it there too.
  optimizeDeps: { exclude: ["@xterm/xterm"] },
  build: { target: "es2023", outDir: "dist", emptyOutDir: true },
  server: {
    // Reached only through `tailscale serve`'s HTTPS listener on the tailnet
    // name, which may change; Vite itself listens on the sandbox's loopback.
    allowedHosts: true,
    proxy: {
      "/api": route(false),
      "/ws": route(true),
    },
  },
  // Stories and scenes need a DOM, which `bun test` at the root has none of,
  // so only vitest picks them up; `*.test.ts` runs under both.
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts", "src/**/*.story.ts", "src/**/*.scene.ts"],
  },
})
